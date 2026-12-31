import { assert, test } from 'orca/testing'
import { activeWorkspace, knownWorkspaces, type WorkspaceHost } from './workspace.ts'

// Synthetic workspaces: invented ids, names, hosts and paths.
type Answer = unknown | (() => unknown)

function host(context: Answer, workspaces: Answer): WorkspaceHost & { calls: string[] } {
  const calls: string[] = []
  const answer = (value: Answer) => (typeof value === 'function' ? (value as () => unknown)() : value)
  return {
    calls,
    has: () => false,
    call: async (method) => {
      calls.push(method)
      return method === 'workspace.readContext' ? answer(context) : answer(workspaces)
    }
  }
}

const fail = (message: string) => () => {
  throw new Error(message)
}
const focused = { workspaceId: 'ws-sample', displayName: 'Sample project' }
const listOf = (path: string, hostId: string | null) => ({ workspaces: [{ id: 'ws-other', name: 'Other', path: 'C:\\work\\other', hostId: null }, { id: 'ws-sample', name: 'Sample project', path, hostId }], truncated: false })

test('a workspace on this computer gives its folder', async () => {
  for (const hostId of [null, 'local']) {
    const active = await activeWorkspace(host(focused, listOf('C:\\work\\sample-project', hostId)))
    assert.deepEqual(active, { info: { key: 'ws-sample', name: 'Sample project', location: 'local', note: null }, path: 'C:\\work\\sample-project' })
  }
  const posix = await activeWorkspace(host(focused, listOf('/work/sample-project', null)))
  assert.equal(posix.path, '/work/sample-project')
  assert.equal(posix.info.location, 'local')
})

test('a workspace on another host never yields a local folder', async () => {
  for (const hostId of ['ssh-sample-host', 'runtime-7', 'LOCAL', '']) {
    const active = await activeWorkspace(host(focused, listOf('/srv/sample-project', hostId)))
    assert.equal(active.path, null, hostId)
    assert.equal(active.info.location, 'remote')
    assert.equal(active.info.key, 'ws-sample')
    assert.equal(active.info.name, 'Sample project')
    assert.match(active.info.note!, /another host/)
  }
})

test('a WSL folder is not treated as a Windows folder', async () => {
  for (const path of [
    '\\\\wsl.localhost\\SampleDistro\\home\\sample\\project',
    '\\\\wsl$\\SampleDistro\\home\\sample\\project',
    '\\\\WSL.LOCALHOST\\SampleDistro\\home\\sample\\project',
    '//wsl.localhost/SampleDistro/home/sample/project',
    '//wsl$/SampleDistro/home/sample/project'
  ]) {
    const active = await activeWorkspace(host(focused, listOf(path, null)))
    assert.equal(active.path, null, path)
    assert.equal(active.info.location, 'remote')
    assert.match(active.info.note!, /WSL/)
  }
  // A local folder that merely mentions wsl in its name is still local.
  const named = await activeWorkspace(host(focused, listOf('C:\\work\\wsl-notes', null)))
  assert.equal(named.info.location, 'local')
})

test('a focused workspace that is not listed is not assumed to be local', async () => {
  const active = await activeWorkspace(host(focused, { workspaces: [{ id: 'ws-other', name: 'Other', path: 'C:\\work\\other', hostId: null }], truncated: true }))
  assert.equal(active.path, null)
  assert.equal(active.info.location, 'remote')
  assert.equal(active.info.key, 'ws-sample')
  assert.match(active.info.note!, /not listed/)
})

test('no focused workspace means no project, and the list is not read', async () => {
  for (const context of [null, undefined, {}, { displayName: 'Sample project' }, { workspaceId: '', displayName: 'Sample project' }]) {
    const stand = host(context, fail('must not be called'))
    const active = await activeWorkspace(stand)
    assert.deepEqual(active, { info: { key: 'none', name: null, location: 'none', note: 'No workspace is focused. Open one to manage its project Skill.' }, path: null })
    assert.deepEqual(stand.calls, ['workspace.readContext'])
  }
})

test('a host that refuses the context read leaves project actions unavailable', async () => {
  const active = await activeWorkspace(host(fail('synthetic: capability denied'), listOf('C:\\work\\sample-project', null)))
  assert.equal(active.path, null)
  assert.equal(active.info.key, 'none')
  assert.equal(active.info.location, 'none')
  assert.match(active.info.note!, /could not be read/)
  // The host's own error text is not shown.
  assert.equal(active.info.note!.includes('synthetic'), false)
})

test('a workspace list that fails or is malformed never yields a local folder', async () => {
  for (const workspaces of [fail('synthetic: list failed'), null, undefined, {}, { workspaces: 'none' }, 'text']) {
    const active = await activeWorkspace(host(focused, workspaces))
    assert.equal(active.path, null)
    assert.equal(active.info.location, 'remote')
    assert.equal(active.info.key, 'ws-sample')
    assert.match(active.info.note!, /could not be read/)
  }
})

test('a context without a readable name still identifies the workspace', async () => {
  const active = await activeWorkspace(host({ workspaceId: 'ws-sample', displayName: 42 }, listOf('C:\\work\\sample-project', null)))
  assert.equal(active.info.name, null)
  assert.equal(active.info.key, 'ws-sample')
  assert.equal(active.path, 'C:\\work\\sample-project')
})

test('an older host still supplies the workspace project without the project list', async () => {
  const stand = host(focused, { workspaces: [{ id: 'ws-sample', name: 'generated-worktree', project: 'Sample tools', path: '/work/topic', hostId: 'local' }] })
  const directory = await knownWorkspaces(stand)
  assert.deepEqual(directory.projects, [])
  assert.deepEqual(stand.calls, ['workspace.list'])
  assert.equal(directory.workspaces[0]!.project, 'Sample tools')
  assert.equal((await activeWorkspace(stand)).info.name, 'Sample tools')
})
