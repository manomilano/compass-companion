// The worker's handlers, wired to a synthetic machine and Orca's stand-in host. Workspaces,
// agents, versions and paths are invented; no real tool is started.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { createFakeSystem, exit, json, sampleRoute, sampleSetup, sampleStatus, skillText, untilAborted, type FakeSystem } from './fixtures/fake-system.ts'
import type { OperationState } from './shared/types.ts'
import { deactivate, PLUGIN_VERSION, wire } from './worker.ts'
import { ORCA_COMMANDS } from './worker/orca.ts'

const EXAMPLE = { id: 'example-agent', name: 'Example Agent' }
const INSTALL_EXAMPLE = 'install --skill-only --global --yes --agent example-agent'
const HANDLERS = [
  'compass.capabilities',
  'compass.overview',
  'history.detail',
  'history.read',
  'install.cancel',
  'install.check',
  'install.plan',
  'install.retry',
  'install.run',
  'install.state',
  'install.wait',
  'models.read',
  'route.preview',
  'settings.mark',
  'settings.preview',
  'settings.read',
  'settings.save'
]

interface Listed {
  id: string
  name: string
  path: string
  hostId: string | null
  project?: string
}

/** What Orca answers for the focused workspace, in the host API's own shape. */
function context(workspace: Listed) {
  return { workspaceId: workspace.id, branch: 'sample-branch', displayName: workspace.name, terminals: [] }
}

async function mounted(fake: FakeSystem, focused: Listed | null, listed: Listed[]): Promise<TestWorker> {
  const host = mockHost({
    results: {
      'workspace.readContext': focused ? context(focused) : null,
      'workspace.list': { workspaces: listed.map((workspace) => ({ ...workspace, kind: 'worktree', branch: 'sample-branch' })), truncated: false }
    }
  })
  return mountWorker({ default: (orca) => wire(orca, fake.sys), deactivate }, { host })
}

function focus(worker: TestWorker, workspace: Listed): void {
  worker.host.respond('workspace.readContext', context(workspace))
}

/** A project folder inside the synthetic home, so its path must come back redacted. */
function homeProject(fake: FakeSystem, name: string): string {
  const dir = join(fake.home, 'synthetic-projects', name)
  mkdirSync(dir, { recursive: true })
  return dir
}

function strings(value: unknown, into: string[] = []): string[] {
  if (typeof value === 'string') into.push(value)
  else if (Array.isArray(value)) for (const item of value) strings(item, into)
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      into.push(key)
      strings(item, into)
    }
  }
  return into
}

async function finish(worker: TestWorker, operationId: string): Promise<OperationState> {
  let revision = -1
  for (let turn = 0; turn < 500; turn++) {
    const answer = await worker.request('install.wait', { operationId, revision })
    assert.ok(answer.ok)
    if (answer.value.operation.status !== 'running') return answer.value.operation
    revision = answer.value.revision
  }
  return assert.fail('the operation did not finish')
}

test('the worker registers exactly the handlers the panel’s contract names', () => {
  const fake = createFakeSystem()
  const names: string[] = []
  const orca = { panels: { handle: (name: string) => names.push(name) }, host: { call: async () => null } }
  wire(orca as never, fake.sys)
  assert.deepEqual([...names].sort(), HANDLERS)
  assert.equal(names.length, 17)
  assert.match(PLUGIN_VERSION, /^\d+\.\d+\.\d+$/)
})

test('opening the panel starts no installer, no registry lookup and no route', async () => {
  const fake = createFakeSystem()
  fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const project = { id: 'ws-a', name: 'Sample project', path: homeProject(fake, 'sample-project'), hostId: null }
  const worker = await mounted(fake, project, [project])
  // What the panel asks for when it opens on the Install tab.
  const state = await worker.request('install.state', { inventory: false })
  const capabilities = await worker.request('compass.capabilities')
  assert.equal(state.pluginVersion, PLUGIN_VERSION)
  assert.equal(state.workspace.key, 'ws-a')
  assert.equal(capabilities.history, false)
  assert.deepEqual([...new Set(fake.lines())].sort(), ['cli --help', 'cli --version', 'cli update-mode --json', 'node --version', 'npm --version'])
  assert.deepEqual(fake.unscripted, [])
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(worker.host.calls.map((call) => call.method).filter((method) => !method.startsWith('workspace.')), [])
})

test('nothing the worker answers carries the home folder or an address', async () => {
  const fake = createFakeSystem()
  const home = fake.home
  const globalCopy = fake.writeSkill(home, '.agents', skillText('1.1.0'))
  const project = { id: 'ws-a', name: 'Sample project', path: homeProject(fake, 'sample-project'), hostId: null }
  fake.writeSkill(project.path, '.example-agent', fake.bundledSkill())
  fake.inventory.global = [{ path: globalCopy, agents: [EXAMPLE] }]
  const configPath = join(home, 'synthetic-config', 'config.json')
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, '{}\n')
  const leaky = `synthetic text naming ${join(home, 'private-notes.txt')} and person@example.com`
  fake.on('cli', 'status --json', json({ ...sampleStatus(), evidenceWarning: leaky, agents: [{ agent: 'example-agent', note: leaky, usage: { error: leaky, pools: [{ name: leaky }] } }] }))
  fake.on('cli', 'setup --json', json(sampleSetup(configPath)))
  fake.on('cli', 'no-quota --json', json({ configPath, allowNoQuotaAgents: false }))
  fake.on('cli', 'setup --preview --stdin --json', json({ tiers: {}, warnings: [leaky] }))
  fake.on('cli', 'update --check --json', exit(1, leaky))
  fake.when((call) => call.tool === 'cli' && call.args[0] === 'route', json(sampleRoute({ reasons: [leaky], warnings: [leaky], skipped: [{ agent: 'quiet-agent', reason: leaky }] })))
  fake.on('cli', INSTALL_EXAMPLE, exit(1, leaky))
  const worker = await mounted(fake, project, [project])

  const state = await worker.request('install.state', { inventory: true })
  const settings = await worker.request('settings.read')
  assert.ok(settings.ok)
  const plan = await worker.request('install.plan', { workspaceKey: 'ws-a', cli: false, copies: [{ key: state.skills.find((copy) => copy.scope === 'global')!.key, agentIds: [] }], install: null })
  assert.ok(plan.ok)
  const run = await worker.request('install.run', { planId: plan.value.id })
  assert.ok(run.ok)
  const operation = await finish(worker, run.value.id)
  assert.equal(operation.results[0]!.outcome, 'failed')
  const answers = [
    state,
    settings,
    plan,
    run,
    operation,
    await worker.request('install.retry', { operationId: operation.id }),
    await worker.request('install.cancel', { operationId: operation.id }),
    await worker.request('install.check', { confirmed: false }),
    await worker.request('compass.capabilities'),
    await worker.request('compass.overview'),
    await worker.request('settings.preview', { draft: { ...settings.value.values, preferRiskLimit: 80 } }),
    await worker.request('settings.save', { draft: settings.value.values, fingerprint: 'not-the-fingerprint' }),
    await worker.request('route.preview', { tier: 'daily' }),
    await worker.request('route.preview', { tier: 'nonsense' as never }),
    await worker.request('install.state', { inventory: false })
  ]

  const forms = [home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\')].map((form) => form.toLowerCase())
  const seen = strings(answers)
  assert.ok(seen.length > 100)
  for (const text of seen) {
    for (const form of forms) assert.ok(!text.toLowerCase().includes(form), text)
    assert.ok(!text.includes('person@example.com'), text)
    assert.ok(!/[\\/](?:Users|home)[\\/][^\\/~\s]/.test(text), text)
  }
  // The same places are still shown, relative to the home folder.
  assert.equal(state.cli.installs[0]!.location, join('~', 'synthetic-npm-global', 'node_modules', 'orcacompass'))
  assert.equal(state.skills.find((copy) => copy.scope === 'project')!.location, join('~', 'synthetic-projects', 'sample-project', '.example-agent', 'skills', 'orcacompass'))
  assert.equal(settings.value.configLocation, join('~', 'synthetic-config', 'config.json'))
  assert.ok(seen.some((text) => text.includes(`synthetic text naming ${join('~', 'private-notes.txt')} and <email>`)))
  assert.ok(operation.results[0]!.detail.includes('<email>'))
  assert.deepEqual(fake.unscripted, [])
})

test('the history joins the last status with Orca’s workers, and answers with the home folder as ~', async () => {
  const fake = createFakeSystem()
  const bin = join(fake.home, 'synthetic-orca-bin')
  fake.placeTool(bin, 'orca')
  fake.addPathDir(bin)
  const project = { id: 'ws-a', name: 'new-worktree', project: 'Sample project', path: homeProject(fake, 'sample-project'), hostId: null }
  const envelope = (result: unknown) => json({ ok: true, result })
  fake.on('cli', 'status --json', json(sampleStatus()))
  fake.on('cli', 'route --tier daily --dry-run --json', json(sampleRoute()))
  fake.on(
    'orca',
    ORCA_COMMANDS.workers,
    envelope({
      workers: [{ dispatchId: 'dsp_sample0001', taskId: 'task_sample0001', runId: 'run_sample0001', workerState: 'running', projection: { host: { kind: 'local', id: 'local' }, workspace: { id: project.id } } }],
      scope: { source: 'all' }
    })
  )
  fake.on('orca', ORCA_COMMANDS.tasks('run_sample0001'), envelope({ tasks: [{ id: 'task_sample0001', task_title: 'Ask person@example.com about the sample export', spec: `Synthetic text naming ${join(fake.home, 'private-notes.txt')}` }] }))
  const worker = await mounted(fake, project, [project])

  // Before any status read there is no route to join, and none is made up.
  const before = await worker.request('history.read')
  assert.equal(before.entries[0]!.route, null)
  assert.ok(!fake.lines().some((line) => line.startsWith('cli status')), 'the history itself never asks OrcaCompass')

  await worker.request('compass.overview')
  const after = await worker.request('history.read')
  const entry = after.entries[0]!
  assert.equal(entry.route?.id, 'sample-reservation-1')
  assert.equal(entry.route?.costTier, 'economy')
  assert.equal(entry.from, 'Sample project')
  assert.equal(entry.workspace, 'new-worktree')
  assert.equal(entry.request, 'Ask <email> about the sample export')
  assert.ok(entry.location?.startsWith('~'))
  assert.ok(!JSON.stringify(after).includes(fake.home))
  assert.ok(!JSON.stringify(after).includes('person@example.com'))

  const refused = await worker.request('history.detail', { dispatchId: 'dsp_sample0001 --stop' })
  assert.ok(!refused.ok)
  assert.equal(refused.error.code, 'invalid_input')

  // The whole task of an opened row leaves the worker redacted like everything else.
  fake.on('orca', ORCA_COMMANDS.worker('dsp_sample0001'), envelope({ dispatchId: 'dsp_sample0001', taskId: 'task_sample0001', runId: 'run_sample0001', settings: { configured: { model: 'sample-model-1' } } }))
  fake.on('orca', ORCA_COMMANDS.dispatch('task_sample0001'), envelope({ dispatch: { id: 'dsp_sample0001', creator_orca_session_id: 'sample-session-0001' } }))
  const opened = await worker.request('history.detail', { dispatchId: 'dsp_sample0001' })
  assert.ok(opened.ok)
  assert.match(opened.value.task!, /^Synthetic text naming ~[\\/]private-notes\.txt$/)
  assert.equal(opened.value.orchestrator, 'sample-session-0001')
  assert.ok(!JSON.stringify(opened).includes(fake.home))
  // Only listings were ever started on Orca's side.
  assert.ok(fake.lines('orca').every((line) => /^orca orchestration (worker-list|task-list|worker-show|dispatch-show) /.test(line)))
  assert.deepEqual(fake.unscripted, [])
  assert.deepEqual(worker.refusals, [])
})

test('while an operation runs, settings are not saved and the installer is not asked again', async () => {
  const fake = createFakeSystem()
  const copy = fake.writeSkill(fake.home, '.agents', skillText('1.1.0'))
  fake.inventory.global = [{ path: copy, agents: [EXAMPLE] }]
  const configPath = join(fake.home, 'synthetic-config', 'config.json')
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, '{}\n')
  fake.on('cli', 'setup --json', json(sampleSetup(configPath)))
  fake.on('cli', 'no-quota --json', json({ configPath, allowNoQuotaAgents: false }))
  fake.on('cli', INSTALL_EXAMPLE, untilAborted)
  const project = { id: 'ws-a', name: 'Sample project', path: fake.project('sample-project'), hostId: null }
  const worker = await mounted(fake, project, [project])

  const state = await worker.request('install.state', { inventory: true })
  assert.deepEqual(state.skills[0]!.agents, [EXAMPLE])
  const settings = await worker.request('settings.read')
  assert.ok(settings.ok)
  const plan = await worker.request('install.plan', { workspaceKey: 'ws-a', cli: false, copies: [{ key: state.skills[0]!.key, agentIds: ['example-agent'] }], install: null })
  assert.ok(plan.ok)
  const run = await worker.request('install.run', { planId: plan.value.id })
  assert.ok(run.ok)
  assert.equal(run.value.status, 'running')

  fake.clearCalls()
  const saved = await worker.request('settings.save', { draft: { ...settings.value.values, preferRiskLimit: 80 }, fingerprint: settings.value.fingerprint })
  assert.equal(saved.ok, false)
  if (!saved.ok) assert.equal(saved.error.code, 'busy')
  assert.deepEqual(fake.calls, [])

  // A read is still answered, from what was loaded before, without running the installer.
  const during = await worker.request('install.state', { inventory: true })
  assert.deepEqual(during.skills[0]!.agents, [EXAMPLE])
  assert.deepEqual(fake.lines('npx'), [])

  const second = await worker.request('install.run', { planId: plan.value.id })
  assert.equal(second.ok, false)
  if (!second.ok) assert.equal(second.error.code, 'busy')

  const cancelled = await worker.request('install.cancel', { operationId: run.value.id })
  assert.ok(cancelled.ok)
  const done = await finish(worker, run.value.id)
  assert.equal(done.status, 'cancelled')
  assert.deepEqual(done.results.map((result) => result.outcome), ['cancelled'])

  // Afterwards a save goes through the usual check again.
  const after = await worker.request('settings.save', { draft: settings.value.values, fingerprint: settings.value.fingerprint })
  assert.ok(after.ok)
})

test('each answer is for the workspace in front at that moment', async () => {
  const fake = createFakeSystem()
  const a = { id: 'ws-a', name: 'Sample project A', path: fake.project('sample-project-a'), hostId: null }
  const b = { id: 'ws-b', name: 'Sample project B', path: fake.project('sample-project-b'), hostId: 'local' }
  const remote = { id: 'ws-remote', name: 'Remote project', path: '/srv/synthetic/remote-project', hostId: 'synthetic-ssh-host' }
  const wsl = { id: 'ws-wsl', name: 'WSL project', path: '\\\\wsl.localhost\\SyntheticDistro\\srv\\project', hostId: null }
  fake.writeSkill(a.path, '.example-agent', fake.bundledSkill())
  fake.writeSkill(b.path, '.sample-coder', skillText('1.1.0'))
  const worker = await mounted(fake, a, [a, b, remote, wsl])

  const first = await worker.request('install.state', { inventory: false })
  assert.deepEqual([first.workspace.key, first.workspace.location], ['ws-a', 'local'])
  assert.deepEqual(first.skills.map((copy) => [copy.folders, copy.status]), [[['.example-agent'], 'current']])

  focus(worker, b)
  const second = await worker.request('install.state', { inventory: false })
  assert.deepEqual([second.workspace.key, second.workspace.name, second.workspace.location], ['ws-b', 'Sample project B', 'local'])
  assert.deepEqual(second.skills.map((copy) => [copy.folders, copy.status]), [[['.sample-coder'], 'stale']])

  // A plan asked for the workspace that was in front before is refused, not applied to this one.
  const stale = await worker.request('install.plan', { workspaceKey: 'ws-a', cli: false, copies: [], install: { scope: 'project', agentIds: ['example-agent'] } })
  assert.equal(stale.ok, false)
  if (!stale.ok) assert.equal(stale.error.code, 'stale_plan')

  for (const elsewhere of [remote, wsl]) {
    focus(worker, elsewhere)
    fake.clearCalls()
    const state = await worker.request('install.state', { inventory: true })
    assert.deepEqual([state.workspace.key, state.workspace.location], [elsewhere.id, 'remote'])
    assert.ok(state.workspace.note)
    assert.deepEqual(state.skills, [])
    // The installer is asked about the user folder only: never run for a project that is elsewhere.
    assert.deepEqual(fake.calls.filter((call) => call.tool === 'npx').map((call) => [call.line, call.cwd]), [['npx -y skills@1 list --global --json', fake.home]])
    const plan = await worker.request('install.plan', { workspaceKey: elsewhere.id, cli: false, copies: [], install: { scope: 'project', agentIds: ['example-agent'] } })
    assert.equal(plan.ok, false)
    if (plan.ok) continue
    assert.equal(plan.error.code, 'remote_workspace')
    assert.equal(plan.error.command, 'orcacompass install --skill-only --yes --agent example-agent')
    assert.ok(!fake.lines().some((line) => /^(npm install|cli install)/.test(line)))
  }

  worker.host.respond('workspace.readContext', null)
  const none = await worker.request('install.state', { inventory: false })
  assert.deepEqual([none.workspace.key, none.workspace.location], ['none', 'none'])
})

test('deactivating the worker stops a running operation', async () => {
  const fake = createFakeSystem()
  const copy = fake.writeSkill(fake.home, '.agents', skillText('1.1.0'))
  fake.inventory.global = [{ path: copy, agents: [EXAMPLE] }]
  let stopped = false
  fake.on(
    'cli',
    INSTALL_EXAMPLE,
    (_call, options) =>
      new Promise((resolve) => {
        options.signal?.addEventListener(
          'abort',
          () => {
            stopped = true
            resolve({ code: null, cancelled: true })
          },
          { once: true }
        )
      })
  )
  const project = { id: 'ws-a', name: 'Sample project', path: fake.project('sample-project'), hostId: null }
  const worker = await mounted(fake, project, [project])
  const state = await worker.request('install.state', { inventory: true })
  const plan = await worker.request('install.plan', { workspaceKey: 'ws-a', cli: false, copies: [{ key: state.skills[0]!.key, agentIds: [] }], install: null })
  assert.ok(plan.ok)
  const run = await worker.request('install.run', { planId: plan.value.id })
  assert.ok(run.ok)
  assert.equal(stopped, false)
  await worker.deactivate()
  for (let turn = 0; turn < 50 && !stopped; turn++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(stopped, true)
})

test('an external switch to off requires fresh confirmation before a lookup', async () => {
  const fake = createFakeSystem()
  const worker = await mounted(fake, null, [])
  const state = await worker.request('install.state', { inventory: false })
  assert.equal(state.update.configuredMode, 'notify')
  fake.on('cli', 'update-mode --json', json({ configured: 'off' }))
  fake.on('cli', 'update --check --json', json({ latest: '1.2.3' }))
  assert.deepEqual(await worker.request('install.check', { confirmed: false }), { confirm: true })
  assert.ok(!fake.lines().includes('cli update --check --json'))
  await worker.request('install.check', { confirmed: true })
  assert.equal(fake.lines().filter((line) => line === 'cli update --check --json').length, 1)
})
