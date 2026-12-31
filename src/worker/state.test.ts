// What "reading the installed state" does and does not do, on a synthetic machine.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { createFakeSystem, exit, json, ok, skillText, type FakeSystem } from '../fixtures/fake-system.ts'
import type { UpdateInfo } from '../shared/types.ts'
import { Compass } from './compass.ts'
import { createRedactor } from './redact.ts'
import { InstallReader, quietEnv, SKILLS_CLI } from './state.ts'

const EXAMPLE = { id: 'example-agent', name: 'Example Agent' }
const CODER = { id: 'sample-coder', name: 'Sample Coder' }

function setup(options: Parameters<typeof createFakeSystem>[0] = {}): { fake: FakeSystem; compass: Compass; reader: InstallReader } {
  const fake = createFakeSystem(options)
  const redact = createRedactor(fake.home)
  const compass = new Compass(fake.sys, redact)
  return { fake, compass, reader: new InstallReader(fake.sys, compass, redact, '9.9.9') }
}

function recorded(latest: string | null, source: UpdateInfo['source'] = 'last-recorded'): UpdateInfo {
  return { configuredMode: 'notify', automaticOn: false, latest, lastCheckAt: 1_799_999_000_000, lastError: null, source, available: false }
}

const NETWORK_OR_WRITE = /^(npx|npm (?!--version$)|cli (install|update( |$)|uninstall|setup --apply|route|update-mode (notify|off)|no-quota (on|off)))/

test('reading the state only asks local tools for versions and the saved update mode', async () => {
  const { fake, reader } = setup()
  fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const project = fake.project('sample-project')
  const { state } = await reader.read(fake.workspace('ws-a', 'Sample project', project))

  assert.deepEqual([...fake.lines()].sort(), ['cli --help', 'cli --version', 'cli update-mode --json', 'node --version', 'npm --version'])
  assert.ok(!fake.lines().some((line) => NETWORK_OR_WRITE.test(line)))
  assert.deepEqual(fake.unscripted, [])
  for (const call of fake.calls.filter((item) => item.line === 'cli --help' || item.line === 'cli update-mode --json')) assert.equal(call.env.ORCACOMPASS_UPDATE, 'off')

  assert.equal(state.generatedAt, fake.clock.now)
  assert.equal(state.pluginVersion, '9.9.9')
  assert.deepEqual(state.workspace, { key: 'ws-a', name: 'Sample project', location: 'local', note: null })
  assert.deepEqual(
    state.prerequisites.map((item) => [item.name, item.found, item.version, item.ok, item.note]),
    [
      ['node', true, '24.1.0', true, null],
      ['npm', true, '11.0.0', true, null]
    ]
  )
  assert.equal(state.cli.status, 'unknown')
  assert.match(state.cli.statusText, /Press Check for updates/)
  assert.equal(state.cli.installedVersion, '1.2.3')
  assert.equal(state.cli.reportedVersion, '1.2.3')
  assert.equal(state.cli.bundledSkillVersion, '1.2.3')
  assert.deepEqual(state.cli.installs, [{ location: join('~', 'synthetic-npm-global', 'node_modules', 'orcacompass'), version: '1.2.3', active: true, kind: 'global' }])
  assert.equal(state.skills.length, 1)
  assert.equal(state.skills[0]!.status, 'current')
  assert.equal(state.skills[0]!.version, '1.2.3')
  assert.equal(state.skills[0]!.scope, 'global')
  assert.equal(state.skills[0]!.location, join('~', '.agents', 'skills', 'orcacompass'))
  // Until the installer was asked, the agents are not known: null, never an empty list.
  assert.equal(state.skills[0]!.agents, null)
  assert.equal(state.knownAgents, null)
  assert.equal(state.inventoryNote, null)
  assert.deepEqual(state.update, { configuredMode: 'notify', automaticOn: null, latest: null, lastCheckAt: null, lastError: null, source: 'none', available: false })
  assert.deepEqual(state.warnings, [])
})

test('repeated reads stay local however often the panel rechecks', async () => {
  const { fake, reader } = setup()
  const workspace = fake.workspace('ws-a', 'Sample project', fake.project('sample-project'))
  for (let round = 0; round < 4; round++) await reader.read(workspace)
  assert.equal(fake.calls.length, 20)
  assert.ok(!fake.lines().some((line) => NETWORK_OR_WRITE.test(line)))
})

test('the installer is asked only on request, with telemetry off, in the right folders', async () => {
  const { fake, reader } = setup()
  const globalCopy = fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const project = fake.project('sample-project')
  const projectCopy = fake.writeSkill(project, '.example-agent', fake.bundledSkill())
  fake.inventory.global = [{ path: globalCopy, agents: [CODER, EXAMPLE] }]
  fake.inventory.project[project] = [{ path: projectCopy, agents: [EXAMPLE] }]
  const workspace = fake.workspace('ws-a', 'Sample project', project)

  await reader.read(workspace)
  assert.deepEqual(fake.lines('npx'), [])

  fake.clearCalls()
  await reader.loadInventory(workspace)
  const listed = fake.calls.filter((call) => call.tool === 'npx')
  assert.deepEqual(
    listed.map((call) => [call.line, call.cwd]),
    [
      [`npx -y ${SKILLS_CLI} list --global --json`, fake.home],
      [`npx -y ${SKILLS_CLI} list --json`, project]
    ]
  )
  for (const call of listed) {
    assert.equal(call.env.DISABLE_TELEMETRY, '1')
    assert.equal(call.env.DO_NOT_TRACK, '1')
  }
  assert.equal(fake.calls.length, 2)

  const { state } = await reader.read(workspace)
  assert.deepEqual(state.skills.find((copy) => copy.scope === 'global')!.agents, [CODER, EXAMPLE])
  assert.deepEqual(state.skills.find((copy) => copy.scope === 'project')!.agents, [EXAMPLE])
  assert.deepEqual(state.knownAgents, [EXAMPLE, CODER])
  assert.equal(state.inventoryNote, null)
})

test('installer processes get the worker’s environment plus the two opt-outs, nothing else', () => {
  const { fake } = setup()
  assert.deepEqual(quietEnv(fake.sys), { ...fake.sys.env, DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' })
  assert.equal(SKILLS_CLI, 'skills@1')
})

test('without a project folder only the user inventory is asked for', async () => {
  const { fake, reader } = setup()
  fake.inventory.global = []
  await reader.loadInventory(fake.workspace('ws-remote', 'Remote project', null, 'remote', 'On another host.'))
  assert.deepEqual(fake.lines(), ['npx -y skills@1 list --global --json'])
  await reader.loadInventory(fake.workspace('none', '', null, 'none'))
  assert.deepEqual(fake.lines(), ['npx -y skills@1 list --global --json', 'npx -y skills@1 list --global --json'])
})

test('a copy the loaded inventory does not list has no agents; an unanswered installer leaves them unknown', async () => {
  const { fake, reader } = setup()
  fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const workspace = fake.workspace('ws-a', 'Sample project', fake.project('sample-project'))

  fake.inventory.global = []
  await reader.loadInventory(workspace)
  const listed = (await reader.read(workspace)).state
  assert.deepEqual(listed.skills[0]!.agents, [])
  // Agents are known from every Skill the installer lists (the fixture adds an unrelated one),
  // so the install form can offer them; this copy is still linked to none.
  assert.deepEqual(listed.knownAgents, [EXAMPLE])

  fake.inventory.global = null
  await reader.loadInventory(workspace)
  const unanswered = (await reader.read(workspace)).state
  assert.equal(unanswered.skills[0]!.agents, null)
  assert.equal(unanswered.knownAgents, null)
  assert.match(unanswered.inventoryNote ?? '', /did not answer/)
})

test('output from the installer that is not its inventory is treated as no answer', async () => {
  const { fake, reader } = setup()
  fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const workspace = fake.workspace('none', '', null, 'none')
  for (const body of ['not json', '{"skills":[]}', '']) {
    fake.on('npx', '-y skills@1 list --global --json', ok(body))
    await reader.loadInventory(workspace)
    const { state } = await reader.read(workspace)
    assert.equal(state.skills[0]!.agents, null, body)
    assert.match(state.inventoryNote ?? '', /did not answer/)
  }
})

test('without npx the inventory is unavailable and nothing is started', async () => {
  const { fake, reader } = setup({ tools: ['node', 'npm'] })
  const workspace = fake.workspace('ws-a', 'Sample project', fake.project('sample-project'))
  await reader.loadInventory(workspace)
  assert.deepEqual(fake.calls, [])
  assert.equal((await reader.read(workspace)).state.inventoryNote, 'Agent details are unavailable: npx was not found.')
})

test('a project inventory read for one workspace never labels another workspace’s copies', async () => {
  const { fake, reader } = setup()
  const globalCopy = fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const projectA = fake.project('sample-project-a')
  const projectB = fake.project('sample-project-b')
  const copyA = fake.writeSkill(projectA, '.example-agent', fake.bundledSkill())
  const copyB = fake.writeSkill(projectB, '.example-agent', fake.bundledSkill())
  fake.inventory.global = [{ path: globalCopy, agents: [EXAMPLE] }]
  // Even an inventory for A that names B's folder must not be used for B.
  fake.inventory.project[projectA] = [
    { path: copyA, agents: [EXAMPLE] },
    { path: copyB, agents: [CODER] }
  ]
  const workspaceA = fake.workspace('ws-a', 'Sample project A', projectA)
  const workspaceB = fake.workspace('ws-b', 'Sample project B', projectB)

  await reader.loadInventory(workspaceA)
  const a = (await reader.read(workspaceA)).state
  assert.deepEqual(a.skills.find((copy) => copy.scope === 'project')!.agents, [EXAMPLE])

  const b = (await reader.read(workspaceB)).state
  assert.equal(b.workspace.key, 'ws-b')
  const projectCopy = b.skills.find((copy) => copy.scope === 'project')!
  assert.equal(projectCopy.agents, null)
  assert.ok(projectCopy.location.endsWith(join('sample-project-b', '.example-agent', 'skills', 'orcacompass')))
  // The user-wide inventory is the same for every workspace.
  assert.deepEqual(b.skills.find((copy) => copy.scope === 'global')!.agents, [EXAMPLE])
  assert.deepEqual(b.knownAgents, [EXAMPLE])

  // Back on A, its own inventory still applies.
  assert.deepEqual((await reader.read(workspaceA)).state.skills.find((copy) => copy.scope === 'project')!.agents, [EXAMPLE])
})

test('a stale project copy is told apart from a current global one', async () => {
  const { fake, reader } = setup()
  fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const project = fake.project('sample-project')
  fake.writeSkill(project, '.example-agent', skillText('1.1.0'))
  const { state, found, bundledVersion } = await reader.read(fake.workspace('ws-a', 'Sample project', project))
  const global = state.skills.find((copy) => copy.scope === 'global')!
  const local = state.skills.find((copy) => copy.scope === 'project')!
  assert.deepEqual([global.status, global.version, global.overlap], ['current', '1.2.3', false])
  assert.deepEqual([local.status, local.version, local.overlap], ['stale', '1.1.0', false])
  assert.match(local.statusText, /Older than the installed CLI \(1\.2\.3\)/)
  assert.notEqual(global.key, local.key)
  assert.equal(found.length, 2)
  assert.equal(bundledVersion, '1.2.3')
  assert.deepEqual(state.warnings, [])
})

test('each copy is judged against the Skill bundled with the CLI that runs', async () => {
  const { fake, reader } = setup()
  fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  fake.writeSkill(fake.home, '.sample-edited', skillText('1.2.3', 'A synthetic local edit.\n'))
  fake.writeSkill(fake.home, '.sample-unstamped', skillText(null))
  fake.writeSkill(fake.home, '.sample-newer', skillText('1.4.0'))
  const { state } = await reader.read(fake.workspace('none', '', null, 'none'))
  const byFolder = Object.fromEntries(state.skills.map((copy) => [copy.folders[0], [copy.status, copy.version]]))
  assert.deepEqual(byFolder, {
    '.agents': ['current', '1.2.3'],
    '.sample-edited': ['modified', '1.2.3'],
    '.sample-unstamped': ['unknown', null],
    '.sample-newer': ['incompatible', '1.4.0']
  })
  assert.ok(state.skills.every((copy) => copy.scope === 'global'))
})

test('the same agent folder in both scopes is flagged, not resolved by guessing', async () => {
  const { fake, reader } = setup()
  fake.writeSkill(fake.home, '.example-agent', fake.bundledSkill())
  const project = fake.project('sample-project')
  fake.writeSkill(project, '.example-agent', skillText('1.1.0'))
  const { state } = await reader.read(fake.workspace('ws-a', 'Sample project', project))
  assert.deepEqual(state.skills.map((copy) => copy.overlap), [true, true])
  assert.ok(state.warnings.some((warning) => /both the project and your user folder/.test(warning)))
})

test('two installations on the search path are a conflict, each listed', async () => {
  const { fake, reader } = setup()
  const other = fake.project('synthetic-second-prefix')
  fake.installCli('1.1.0', other)
  fake.addPathDir(other)
  const { state, candidates } = await reader.read(fake.workspace('none', '', null, 'none'))
  assert.equal(candidates.length, 2)
  assert.equal(state.cli.status, 'conflict')
  assert.match(state.cli.statusText, /^2 installations are on the search path/)
  assert.deepEqual(
    state.cli.installs.map((install) => [install.version, install.active]),
    [
      ['1.2.3', true],
      ['1.1.0', false]
    ]
  )
  assert.equal(state.cli.reportedVersion, '1.2.3')
  assert.ok(state.warnings.some((warning) => /More than one OrcaCompass installation/.test(warning)))
})

test('a package that says one version while the executable reports another is a conflict', async () => {
  const { fake, compass, reader } = setup()
  fake.on('cli', '--version', ok('1.2.4\n'))
  compass.lastUpdate = recorded('1.3.0')
  const { state } = await reader.read(fake.workspace('none', '', null, 'none'))
  assert.equal(state.cli.status, 'conflict')
  assert.match(state.cli.statusText, /package says 1\.2\.3 but the executable reports 1\.2\.4/)
})

test('a CLI that does not answer is unreadable, and its version is not guessed', async () => {
  const { fake, reader } = setup()
  fake.on('cli', '--version', exit(1, 'synthetic: broken'))
  const { state } = await reader.read(fake.workspace('none', '', null, 'none'))
  assert.equal(state.cli.status, 'unreadable')
  assert.equal(state.cli.reportedVersion, null)
  assert.equal(state.cli.installedVersion, '1.2.3')
})

test('a clean profile reads as not installed, with the prerequisites', async () => {
  const { fake, reader } = setup({ cliVersion: null })
  const { state, candidates, bundledVersion } = await reader.read(fake.workspace('ws-a', 'Sample project', fake.project('sample-project')))
  assert.deepEqual([...fake.lines()].sort(), ['node --version', 'npm --version'])
  assert.equal(candidates.length, 0)
  assert.equal(bundledVersion, null)
  assert.equal(state.cli.status, 'missing')
  assert.deepEqual(state.cli.installs, [])
  assert.equal(state.cli.reportedVersion, null)
  assert.equal(state.cli.installedVersion, null)
  assert.deepEqual(state.skills, [])
  assert.deepEqual(state.prerequisites.map((item) => item.ok), [true, true])
  assert.deepEqual(state.update, { configuredMode: null, automaticOn: null, latest: null, lastCheckAt: null, lastError: null, source: 'none', available: false })
  assert.deepEqual(state.warnings, [])
})

test('missing or old Node.js and npm are named, not assumed', async () => {
  const none = setup({ cliVersion: null, tools: [] })
  const bare = (await none.reader.read(none.fake.workspace('none', '', null, 'none'))).state
  assert.deepEqual(none.fake.calls, [])
  assert.deepEqual(
    bare.prerequisites.map((item) => [item.name, item.found, item.version, item.ok]),
    [
      ['node', false, null, false],
      ['npm', false, null, false]
    ]
  )
  assert.ok(bare.prerequisites.every((item) => item.note))

  const old = setup({ cliVersion: null, nodeVersion: '18.19.0' })
  const [oldNode] = (await old.reader.read(old.fake.workspace('none', '', null, 'none'))).state.prerequisites
  assert.equal(oldNode!.ok, false)
  assert.match(oldNode!.note ?? '', /Node\.js 20 or newer/)

  const works = setup({ cliVersion: null, nodeVersion: '20.11.0' })
  const [node] = (await works.reader.read(works.fake.workspace('none', '', null, 'none'))).state.prerequisites
  assert.equal(node!.ok, true)
  assert.match(node!.note ?? '', /22\.15/)
})

test('the release on record decides between current and update available, and says where it is from', async () => {
  const workspaceOf = (fake: FakeSystem) => fake.workspace('none', '', null, 'none')

  const ahead = setup()
  ahead.compass.lastUpdate = recorded('1.2.0')
  const newer = (await ahead.reader.read(workspaceOf(ahead.fake))).state.cli
  assert.equal(newer.status, 'current')
  assert.equal(newer.statusText, 'Installed 1.2.3 is newer than the latest release on record, 1.2.0 (from the last recorded check).')

  const behind = setup()
  behind.compass.lastUpdate = recorded('1.3.0')
  const stale = (await behind.reader.read(workspaceOf(behind.fake))).state
  assert.equal(stale.cli.status, 'stale')
  assert.equal(stale.cli.statusText, '1.3.0 is available (from the last recorded check).')
  assert.equal(stale.update.latest, '1.3.0')
  assert.equal(stale.update.source, 'last-recorded')

  const same = setup()
  same.compass.lastUpdate = recorded('1.2.3')
  const current = (await same.reader.read(workspaceOf(same.fake))).state.cli
  assert.equal(current.status, 'current')
  assert.equal(current.statusText, 'Up to date with the latest release, 1.2.3 (from the last recorded check).')

  const odd = setup()
  odd.compass.lastUpdate = recorded('next')
  assert.equal((await odd.reader.read(workspaceOf(odd.fake))).state.cli.status, 'unknown')
})

test('a lookup made now is labelled as such, and only an explicit check makes one', async () => {
  const { fake, compass, reader } = setup()
  const workspace = fake.workspace('none', '', null, 'none')
  fake.on('cli', 'update --check --json', json({ current: '1.2.3', latest: '1.3.0', available: true, checkedAt: fake.clock.now }))
  await reader.read(workspace)
  assert.ok(!fake.lines().includes('cli update --check --json'))
  assert.ok((await compass.checkForUpdates()).ok)
  const { state } = await reader.read(workspace)
  assert.equal(state.cli.status, 'stale')
  assert.equal(state.cli.statusText, '1.3.0 is available (checked just now).')
  assert.equal(state.update.source, 'checked-now')
  assert.equal(fake.lines().filter((line) => line === 'cli update --check --json').length, 1)

  // Offline afterwards: the failed check changes nothing, and the old answer is no longer "now".
  fake.on('cli', 'update --check --json', exit(1, 'synthetic: the registry could not be reached'))
  fake.clock.advance(60 * 60_000)
  assert.equal((await compass.checkForUpdates()).ok, false)
  const later = (await reader.read(workspace)).state
  assert.equal(later.update.latest, '1.3.0')
  assert.equal(later.update.source, 'last-recorded')
  assert.equal(later.cli.statusText, '1.3.0 is available (from the last recorded check).')
})

test('when the bundled Skill cannot be read, copies are not compared and the panel is told', async () => {
  const { fake, reader } = setup()
  fake.writeSkill(fake.home, '.agents', skillText('1.2.3'))
  rmSync(join(fake.packageDir, 'skills'), { recursive: true, force: true })
  const { state, bundledVersion } = await reader.read(fake.workspace('none', '', null, 'none'))
  assert.equal(bundledVersion, null)
  assert.equal(state.cli.bundledSkillVersion, null)
  assert.equal(state.skills[0]!.status, 'unknown')
  assert.ok(state.warnings.some((warning) => /bundled with the installed CLI could not be read/.test(warning)))
})

test('every read looks on the search path again, so a removed CLI is noticed', async () => {
  const { fake, reader } = setup()
  const workspace = fake.workspace('none', '', null, 'none')
  assert.equal((await reader.read(workspace)).state.cli.reportedVersion, '1.2.3')
  fake.installCli('1.3.0')
  const updated = (await reader.read(workspace)).state.cli
  assert.equal(updated.reportedVersion, '1.3.0')
  assert.equal(updated.bundledSkillVersion, '1.3.0')
  fake.removeCli()
  assert.equal((await reader.read(workspace)).state.cli.status, 'missing')
})
