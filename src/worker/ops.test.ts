// Install, update and repair on a synthetic machine: the scripted runner stands in for npm, npx
// and the CLI, and "installs" by writing synthetic files into a temporary home.
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { createFakeSystem, exit, ok, skillText, untilAborted, type FakeSystem } from '../fixtures/fake-system.ts'
import type { InstallState, OperationState, PlanRequest, UpdateInfo } from '../shared/types.ts'
import { Compass } from './compass.ts'
import { Operations, skillArgs, verifyStep } from './ops.ts'
import { createRedactor } from './redact.ts'
import { InstallReader, type Snapshot } from './state.ts'
import type { ActiveWorkspace } from './workspace.ts'

const EXAMPLE = { id: 'example-agent', name: 'Example Agent' }
const CODER = { id: 'sample-coder', name: 'Sample Coder' }
const INSTALL_EXAMPLE = 'cli install --skill-only --global --yes --agent example-agent'
const INSTALL_CODER = 'cli install --skill-only --global --yes --agent sample-coder'
const CHANGES = /^(npm install|cli install|cli update( |$)|cli uninstall|cli setup --apply|cli update-mode (notify|off)|cli no-quota (on|off))/

interface Bench {
  fake: FakeSystem
  compass: Compass
  reader: InstallReader
  ops: Operations
  project: string
  current: { workspace: ActiveWorkspace }
}

function setup(options: Parameters<typeof createFakeSystem>[0] = {}): Bench {
  const fake = createFakeSystem(options)
  const redact = createRedactor(fake.home)
  const compass = new Compass(fake.sys, redact)
  const reader = new InstallReader(fake.sys, compass, redact, '9.9.9')
  const project = fake.project('sample-project')
  const current = { workspace: fake.workspace('ws-a', 'Sample project', project) }
  const ops = new Operations(fake.sys, compass, reader, redact, async () => current.workspace)
  return { fake, compass, reader, ops, project, current }
}

function recorded(latest: string | null): UpdateInfo {
  return { configuredMode: 'notify', automaticOn: false, latest, lastCheckAt: 1_799_999_000_000, lastError: null, source: 'last-recorded', available: false }
}

/** Two agents, each with its own stale global copy, both known to the installer. */
async function twoStaleCopies(bench: Bench): Promise<{ state: InstallState; request: PlanRequest }> {
  const { fake, reader, current } = bench
  const a = fake.writeSkill(fake.home, '.example-agent', skillText('1.1.0'))
  const b = fake.writeSkill(fake.home, '.sample-coder', skillText('1.1.0'))
  fake.inventory.global = [
    { path: a, agents: [EXAMPLE] },
    { path: b, agents: [CODER] }
  ]
  await reader.loadInventory(current.workspace)
  const { state } = await reader.read(current.workspace)
  const keyOf = (id: string) => state.skills.find((copy) => copy.agents?.some((agent) => agent.id === id))!.key
  fake.clearCalls()
  return { state, request: { workspaceKey: 'ws-a', cli: false, copies: [{ key: keyOf('example-agent'), agentIds: ['example-agent'] }, { key: keyOf('sample-coder'), agentIds: ['sample-coder'] }], install: null } }
}

/** A scripted installer that really replaces the agent's synthetic copy with the bundled Skill. */
function installsFor(fake: FakeSystem, folder: string): () => ReturnType<typeof ok> {
  return () => {
    fake.writeSkill(fake.home, folder, fake.bundledSkill())
    return ok('synthetic: installed\n')
  }
}

async function finish(ops: Operations, id: string): Promise<OperationState> {
  let revision = -1
  for (let turn = 0; turn < 500; turn++) {
    const answer = await ops.wait(id, revision, 2000)
    assert.ok(answer.ok)
    if (answer.value.operation.status !== 'running') return answer.value.operation
    revision = answer.value.revision
  }
  return assert.fail('the operation did not finish')
}

async function planned(ops: Operations, request: PlanRequest) {
  const plan = await ops.createPlan(request)
  assert.ok(plan.ok, plan.ok ? '' : plan.error.message)
  return plan.value
}

function outcomes(operation: OperationState): Record<string, string> {
  return Object.fromEntries(operation.results.map((result) => [result.stepId, result.outcome]))
}

test('the Skill command is a fixed argument list for a validated agent', () => {
  assert.deepEqual(skillArgs('global', 'example-agent'), ['install', '--skill-only', '--global', '--yes', '--agent', 'example-agent'])
  assert.deepEqual(skillArgs('project', 'example-agent'), ['install', '--skill-only', '--yes', '--agent', 'example-agent'])
})

test('a plan names every step exactly and changes nothing', async () => {
  const bench = setup()
  const { fake, compass, ops } = bench
  const { request } = await twoStaleCopies(bench)
  compass.lastUpdate = recorded('1.3.0')
  const before = readFileSync(join(fake.home, '.example-agent', 'skills', 'orcacompass', 'SKILL.md'), 'utf8')

  const plan = await planned(ops, { ...request, cli: true })
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.kind, step.scope, step.agent, step.targetVersion, step.command]),
    [
      ['cli', 'cli', 'shared', null, '1.3.0', 'npm install -g orcacompass@1.3.0'],
      ['skill:global:example-agent', 'skill', 'global', EXAMPLE, '1.3.0', 'orcacompass install --skill-only --global --yes --agent example-agent'],
      ['skill:global:sample-coder', 'skill', 'global', CODER, '1.3.0', 'orcacompass install --skill-only --global --yes --agent sample-coder']
    ]
  )
  assert.deepEqual(plan.steps.map((step) => step.title), ['Update the OrcaCompass CLI from 1.2.3', 'Install the Skill for Example Agent', 'Install the Skill for Sample Coder'])
  assert.deepEqual(plan.steps.map((step) => step.runsIn), ['your user folder, as a global npm package', 'your user folder (every project)', 'your user folder (every project)'])
  assert.ok(plan.steps[0]!.warnings.some((warning) => /shared: every project and agent/.test(warning)))
  // Both copies are in the plan, so none is left behind the new CLI; a CLI-only plan says which are.
  assert.ok(!plan.steps[0]!.warnings.some((warning) => /older than the CLI/.test(warning)))
  const alone = await planned(ops, { ...request, cli: true, copies: [] })
  assert.ok(alone.steps[0]!.warnings.some((warning) => /Skill copies not listed here are not changed/.test(warning)))
  assert.ok(plan.notes.some((note) => /skills@1/.test(note) && /Installer telemetry is off/.test(note)))
  assert.ok(plan.notes.some((note) => /Skills that are not listed stay as they are/.test(note)))
  assert.equal(plan.workspaceKey, 'ws-a')
  assert.equal(plan.createdAt, fake.clock.now)
  // What the panel receives is the description only: nothing it could alter to run something else.
  assert.ok(!('stored' in plan))
  for (const step of plan.steps) assert.deepEqual(Object.keys(step).sort(), ['agent', 'command', 'id', 'kind', 'runsIn', 'scope', 'targetVersion', 'title', 'warnings'])

  // Planning is a read: no install, no update, and the files are as they were.
  assert.ok(!fake.lines().some((line) => CHANGES.test(line)), fake.lines().join(' | '))
  assert.equal(readFileSync(join(fake.home, '.example-agent', 'skills', 'orcacompass', 'SKILL.md'), 'utf8'), before)
  assert.equal(fake.cliVersion(), '1.2.3')
  assert.equal(ops.isBusy(), false)
  assert.deepEqual(fake.unscripted, [])
})

test('a plan warns about what a step would overwrite or also affect', async () => {
  const bench = setup()
  const { fake, reader, ops, current } = bench
  const shared = fake.writeSkill(fake.home, '.agents', skillText('1.2.3', 'A synthetic local edit.\n'))
  const unstamped = fake.writeSkill(fake.home, '.sample-unstamped', skillText(null))
  const newer = fake.writeSkill(fake.home, '.sample-newer', skillText('1.4.0'))
  fake.inventory.global = [
    { path: shared, agents: [EXAMPLE, CODER] },
    { path: unstamped, agents: [{ id: 'sample-unstamped', name: 'Sample Unstamped' }] },
    { path: newer, agents: [{ id: 'sample-newer', name: 'Sample Newer' }] }
  ]
  await reader.loadInventory(current.workspace)
  const { state } = await reader.read(current.workspace)
  const key = (folder: string) => state.skills.find((copy) => copy.folders.includes(folder))!.key
  const plan = await planned(ops, {
    workspaceKey: 'ws-a',
    cli: false,
    copies: [
      { key: key('.agents'), agentIds: ['example-agent'] },
      { key: key('.sample-unstamped'), agentIds: [] },
      { key: key('.sample-newer'), agentIds: [] }
    ],
    install: null
  })
  const warnings = Object.fromEntries(plan.steps.map((step) => [step.agent!.id, step.warnings.join(' ')]))
  assert.match(warnings['example-agent']!, /edited locally.*You will lose your edits/)
  assert.match(warnings['example-agent']!, /This folder is shared: Sample Coder read the same files/)
  assert.match(warnings['sample-unstamped']!, /no reliable version/)
  assert.match(warnings['sample-newer']!, /newer than the CLI/)
  assert.deepEqual(plan.steps.map((step) => step.targetVersion), ['1.2.3', '1.2.3', '1.2.3'])
})

test('a stale project Skill is the only thing its plan and its run touch', async () => {
  const bench = setup()
  const { fake, reader, ops, project, current } = bench
  const globalCopy = fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
  const projectCopy = fake.writeSkill(project, '.example-agent', skillText('1.1.0'))
  fake.inventory.global = [{ path: globalCopy, agents: [EXAMPLE, CODER] }]
  fake.inventory.project[project] = [{ path: projectCopy, agents: [EXAMPLE] }]
  await reader.loadInventory(current.workspace)
  const { state } = await reader.read(current.workspace)
  const stale = state.skills.find((copy) => copy.scope === 'project')!
  assert.equal(stale.status, 'stale')
  fake.on('cli', 'install --skill-only --yes --agent example-agent', () => {
    fake.writeSkill(project, '.example-agent', fake.bundledSkill())
    return ok()
  })
  const globalBefore = readFileSync(join(globalCopy, 'SKILL.md'), 'utf8')
  fake.clearCalls()

  // No agent named: every agent the installer lists for this copy, which is one.
  const plan = await planned(ops, { workspaceKey: 'ws-a', cli: false, copies: [{ key: stale.key, agentIds: [] }], install: null })
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.scope, step.agent, step.targetVersion, step.command, step.runsIn]),
    [['skill:project:example-agent', 'project', EXAMPLE, '1.2.3', 'orcacompass install --skill-only --yes --agent example-agent', 'the project “Sample project” only']]
  )
  assert.ok(!fake.lines().some((line) => CHANGES.test(line)))

  const started = await ops.start(plan.id)
  assert.ok(started.ok)
  const done = await finish(ops, started.value.id)
  assert.equal(done.status, 'done')
  assert.deepEqual(outcomes(done), { 'skill:project:example-agent': 'verified' })
  assert.match(done.results[0]!.detail, /matches the installed CLI \(1\.2\.3\)/)

  const changes = fake.calls.filter((call) => CHANGES.test(call.line))
  assert.deepEqual(changes.map((call) => call.line), ['cli install --skill-only --yes --agent example-agent'])
  assert.equal(changes[0]!.cwd, project)
  assert.equal(changes[0]!.env.DISABLE_TELEMETRY, '1')
  assert.equal(changes[0]!.env.DO_NOT_TRACK, '1')
  assert.ok(!fake.lines().some((line) => line.startsWith('npm install') || line.includes('--global --yes')))
  assert.equal(readFileSync(join(globalCopy, 'SKILL.md'), 'utf8'), globalBefore)
  assert.equal(fake.cliVersion(), '1.2.3')
  assert.equal((await reader.read(current.workspace)).state.skills.find((copy) => copy.scope === 'project')!.status, 'current')
})

test('a project on another host is never given local commands; a copyable command is offered instead', async () => {
  const bench = setup()
  const { fake, ops, current } = bench
  const note = 'This workspace is on another host. Commands for its project are not run on this computer.'
  current.workspace = fake.workspace('ws-remote', 'Remote project', null, 'remote', note)
  const refused = await ops.createPlan({ workspaceKey: 'ws-remote', cli: false, copies: [], install: { scope: 'project', agentIds: ['example-agent'] } })
  assert.equal(refused.ok, false)
  if (refused.ok) return
  assert.equal(refused.error.code, 'remote_workspace')
  assert.equal(refused.error.message, note)
  assert.equal(refused.error.command, 'orcacompass install --skill-only --yes --agent example-agent')
  assert.ok(!fake.lines().some((line) => CHANGES.test(line)))

  current.workspace = fake.workspace('none', '', null, 'none', 'No workspace is focused. Open one to manage its project Skill.')
  const none = await ops.createPlan({ workspaceKey: 'none', cli: false, copies: [], install: { scope: 'project', agentIds: ['example-agent'] } })
  assert.equal(none.ok, false)
  if (!none.ok) assert.equal(none.error.code, 'remote_workspace')
  assert.ok(!fake.lines().some((line) => CHANGES.test(line)))
})

test('two agents, one fails: each gets its own result, and the retry holds only the failed one', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), installsFor(fake, '.example-agent'))
  fake.on('cli', INSTALL_CODER.slice(4), exit(1, `synthetic: could not write ${join(fake.home, '.sample-coder')}\nmore detail`))

  const plan = await planned(ops, request)
  assert.deepEqual(plan.steps.map((step) => step.id), ['skill:global:example-agent', 'skill:global:sample-coder'])
  const started = await ops.start(plan.id)
  assert.ok(started.ok)
  assert.equal(started.value.status, 'running')
  assert.equal(started.value.planId, plan.id)
  const done = await finish(ops, started.value.id)

  assert.equal(done.status, 'done')
  assert.equal(done.finishedAt, fake.clock.now)
  assert.deepEqual(outcomes(done), { 'skill:global:example-agent': 'verified', 'skill:global:sample-coder': 'failed' })
  const failed = done.results.find((result) => result.stepId === 'skill:global:sample-coder')!
  assert.match(failed.detail, /^It exited with code 1\. synthetic: could not write ~/)
  assert.ok(!failed.detail.includes(fake.home))
  assert.equal(ops.isBusy(), false)

  // Both steps ran, in order, in the user folder, and the state was read again afterwards.
  const lines = fake.lines()
  const installs = fake.calls.filter((call) => CHANGES.test(call.line))
  assert.deepEqual(installs.map((call) => call.line), [INSTALL_EXAMPLE, INSTALL_CODER])
  for (const call of installs) {
    assert.equal(call.cwd, fake.home)
    assert.equal(call.env.DISABLE_TELEMETRY, '1')
    assert.equal(call.timeoutMs, 600_000)
  }
  assert.ok(lines.lastIndexOf('npx -y skills@1 list --global --json') > lines.lastIndexOf(INSTALL_CODER))
  assert.ok(lines.lastIndexOf('cli --version') > lines.lastIndexOf(INSTALL_CODER))

  fake.clearCalls()
  const retry = ops.retryPlan(done.id)
  assert.ok(retry.ok)
  assert.deepEqual(retry.value.steps.map((step) => [step.id, step.agent, step.command]), [['skill:global:sample-coder', CODER, 'orcacompass install --skill-only --global --yes --agent sample-coder']])
  assert.deepEqual(retry.value.notes, ['Only steps that were not verified will run again.'])
  assert.deepEqual(fake.calls, [])

  fake.on('cli', INSTALL_CODER.slice(4), installsFor(fake, '.sample-coder'))
  const again = await ops.start(retry.value.id)
  assert.ok(again.ok)
  const second = await finish(ops, again.value.id)
  assert.deepEqual(outcomes(second), { 'skill:global:sample-coder': 'verified' })
  assert.deepEqual(fake.lines().filter((line) => CHANGES.test(line)), [INSTALL_CODER])

  const nothingLeft = ops.retryPlan(second.id)
  assert.equal(nothingLeft.ok, false)
  if (!nothingLeft.ok) assert.equal(nothingLeft.error.code, 'invalid_input')
  const gone = ops.retryPlan(done.id)
  assert.equal(gone.ok, false)
  if (!gone.ok) assert.equal(gone.error.code, 'stale_plan')
})

test('a clean exit is not success until the state read afterwards agrees', async () => {
  const unchanged = setup()
  const first = await twoStaleCopies(unchanged)
  // Exits 0 without changing anything.
  unchanged.fake.on('cli', INSTALL_EXAMPLE.slice(4), ok('synthetic: done\n'))
  unchanged.fake.on('cli', INSTALL_CODER.slice(4), installsFor(unchanged.fake, '.sample-coder'))
  const started = await unchanged.ops.start((await planned(unchanged.ops, first.request)).id)
  assert.ok(started.ok)
  const done = await finish(unchanged.ops, started.value.id)
  assert.deepEqual(outcomes(done), { 'skill:global:example-agent': 'failed', 'skill:global:sample-coder': 'verified' })
  assert.equal(done.results[0]!.detail, 'It exited normally, but the copy this agent uses is still stale (1.1.0).')

  // Exits 0 and changes the files, but the installer cannot be asked afterwards.
  const blind = setup()
  const second = await twoStaleCopies(blind)
  for (const [line, folder] of [[INSTALL_EXAMPLE, '.example-agent'], [INSTALL_CODER, '.sample-coder']] as const) {
    blind.fake.on('cli', line.slice(4), () => {
      blind.fake.writeSkill(blind.fake.home, folder, blind.fake.bundledSkill())
      blind.fake.inventory.global = null
      return ok()
    })
  }
  const blindStart = await blind.ops.start((await planned(blind.ops, second.request)).id)
  assert.ok(blindStart.ok)
  const unconfirmed = await finish(blind.ops, blindStart.value.id)
  assert.deepEqual(outcomes(unconfirmed), { 'skill:global:example-agent': 'unverified', 'skill:global:sample-coder': 'unverified' })
  assert.match(unconfirmed.results[0]!.detail, /inventory could not be read to confirm the agent/)
  // Unverified steps are offered again, like failed ones.
  const retry = blind.ops.retryPlan(unconfirmed.id)
  assert.ok(retry.ok)
  assert.equal(retry.value.steps.length, 2)
})

test('a timeout, a tool that will not start and a tool that vanished each fail their own step', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), { code: null, timedOut: true })
  fake.on('cli', INSTALL_CODER.slice(4), { code: null, error: 'spawn EPERM' })
  const started = await ops.start((await planned(ops, request)).id)
  assert.ok(started.ok)
  const done = await finish(ops, started.value.id)
  assert.deepEqual(outcomes(done), { 'skill:global:example-agent': 'failed', 'skill:global:sample-coder': 'failed' })
  assert.equal(done.results[0]!.detail, 'It did not finish in time and was stopped.')
  assert.equal(done.results[1]!.detail, 'It could not be started: spawn EPERM')

  // npm is there when the plan is made and gone when it runs.
  const vanishing = setup({ tools: ['node', 'npx'] })
  const extra = vanishing.fake.project('synthetic-tools')
  const npm = vanishing.fake.placeTool(extra, 'npm')
  vanishing.fake.addPathDir(extra)
  vanishing.compass.lastUpdate = recorded('1.3.0')
  const plan = await planned(vanishing.ops, { workspaceKey: 'ws-a', cli: true, copies: [], install: null })
  rmSync(npm)
  const run = await vanishing.ops.start(plan.id)
  assert.ok(run.ok)
  const ended = await finish(vanishing.ops, run.value.id)
  assert.deepEqual(outcomes(ended), { cli: 'failed' })
  assert.equal(ended.results[0]!.detail, 'npm was not found.')
  assert.ok(!vanishing.fake.lines().some((line) => CHANGES.test(line)))
})

test('a CLI update is verified by the version the executable reports afterwards', async () => {
  const bench = setup()
  const { fake, compass, ops } = bench
  compass.lastUpdate = recorded('1.3.0')
  fake.on('npm', 'install -g orcacompass@1.3.0', () => {
    fake.installCli('1.3.0')
    return ok()
  })
  const plan = await planned(ops, { workspaceKey: 'ws-a', cli: true, copies: [], install: null })
  assert.deepEqual(plan.steps.map((step) => step.command), ['npm install -g orcacompass@1.3.0'])
  assert.equal(fake.cliVersion(), '1.2.3')
  const started = await ops.start(plan.id)
  assert.ok(started.ok)
  const done = await finish(ops, started.value.id)
  assert.deepEqual(outcomes(done), { cli: 'verified' })
  assert.equal(done.results[0]!.detail, 'The CLI that runs now reports 1.3.0.')
  const install = fake.calls.find((call) => call.line === 'npm install -g orcacompass@1.3.0')!
  assert.equal(install.cwd, fake.home)
  assert.equal(install.env.DISABLE_TELEMETRY, '1')

  // npm says it worked, but the CLI that runs is still the old one.
  const stuck = setup()
  stuck.compass.lastUpdate = recorded('1.3.0')
  stuck.fake.on('npm', 'install -g orcacompass@1.3.0', ok('synthetic: added 1 package\n'))
  const again = await stuck.ops.start((await planned(stuck.ops, { workspaceKey: 'ws-a', cli: true, copies: [], install: null })).id)
  assert.ok(again.ok)
  const same = await finish(stuck.ops, again.value.id)
  assert.deepEqual(outcomes(same), { cli: 'failed' })
  assert.equal(same.results[0]!.detail, 'It exited normally, but the CLI that runs reports 1.2.3, not 1.3.0.')
})

test('a clean profile installs the CLI, then the Skill with the CLI it just installed', async () => {
  const bench = setup({ cliVersion: null })
  const { fake, ops } = bench
  const withoutCli = await ops.createPlan({ workspaceKey: 'ws-a', cli: false, copies: [], install: { scope: 'global', agentIds: ['example-agent'] } })
  assert.equal(withoutCli.ok, false)
  if (!withoutCli.ok) assert.equal(withoutCli.error.code, 'not_installed')

  const plan = await planned(ops, { workspaceKey: 'ws-a', cli: true, copies: [], install: { scope: 'global', agentIds: ['example-agent'] } })
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.title, step.targetVersion, step.command]),
    [
      ['cli', 'Install the OrcaCompass CLI', null, 'npm install -g orcacompass@latest'],
      ['skill:global:example-agent', 'Install the Skill for example-agent', null, 'orcacompass install --skill-only --global --yes --agent example-agent']
    ]
  )
  assert.deepEqual([...new Set(fake.lines())].sort(), ['node --version', 'npm --version'])

  fake.on('npm', 'install -g orcacompass@latest', () => {
    fake.installCli('1.3.0')
    return ok()
  })
  fake.on('cli', INSTALL_EXAMPLE.slice(4), () => {
    const copy = fake.writeSkill(fake.home, '.agents', fake.bundledSkill())
    fake.inventory.global = [{ path: copy, agents: [EXAMPLE] }]
    return ok()
  })
  const started = await ops.start(plan.id)
  assert.ok(started.ok)
  const done = await finish(ops, started.value.id)
  assert.deepEqual(outcomes(done), { cli: 'verified', 'skill:global:example-agent': 'verified' })
  assert.deepEqual(fake.lines().filter((line) => CHANGES.test(line)), ['npm install -g orcacompass@latest', INSTALL_EXAMPLE])
})

test('a plan is refused, with nothing run, when it cannot name a safe and current operation', async () => {
  const bench = setup()
  const { fake, compass, reader, ops, current } = bench
  const copy = fake.writeSkill(fake.home, '.agents', skillText('1.1.0'))
  const base: PlanRequest = { workspaceKey: 'ws-a', cli: false, copies: [], install: null }
  const key = (await reader.read(current.workspace)).state.skills[0]!.key
  const refusal = async (request: PlanRequest, code: string, message: RegExp) => {
    const answer = await ops.createPlan(request)
    assert.equal(answer.ok, false, JSON.stringify(request))
    if (answer.ok) return
    assert.equal(answer.error.code, code)
    assert.match(answer.error.message, message)
  }

  await refusal(base, 'invalid_input', /Nothing was selected/)
  await refusal({ ...base, workspaceKey: 'ws-other' }, 'stale_plan', /focused workspace changed/)
  await refusal({ ...base, cli: true }, 'invalid_input', /Press Check for updates first/)
  await refusal({ ...base, copies: [{ key, agentIds: ['example-agent'] }] }, 'invalid_input', /Press “Show agents by copy” first/)
  await refusal({ ...base, copies: [{ key: 'global:0000000000000000', agentIds: [] }] }, 'stale_plan', /no longer there/)
  await refusal({ ...base, install: { scope: 'global', agentIds: [] } }, 'invalid_input', /at least one agent/)

  compass.lastUpdate = recorded('1.2.3')
  await refusal({ ...base, cli: true }, 'invalid_input', /already the latest known release/)
  compass.lastUpdate = recorded('1.2.0')
  await refusal({ ...base, cli: true }, 'invalid_input', /already the latest known release/)
  compass.lastUpdate = recorded('latest')
  await refusal({ ...base, cli: true }, 'invalid_input', /Press Check for updates first/)

  fake.inventory.global = [{ path: copy, agents: [EXAMPLE] }]
  await reader.loadInventory(current.workspace)
  await refusal({ ...base, copies: [{ key, agentIds: ['sample-coder'] }] }, 'invalid_input', /does not use this copy/)
  fake.inventory.global = []
  await reader.loadInventory(current.workspace)
  await refusal({ ...base, copies: [{ key, agentIds: [] }] }, 'invalid_input', /lists no agent for this copy/)

  assert.ok(!fake.lines().some((line) => CHANGES.test(line)))

  const noNpm = setup({ tools: ['node', 'npx'] })
  noNpm.compass.lastUpdate = recorded('1.3.0')
  const answer = await noNpm.ops.createPlan({ ...base, cli: true })
  assert.equal(answer.ok, false)
  if (!answer.ok) assert.match(answer.error.message, /npm was not found/)
})

test('an agent id that is not the installer’s own spelling never reaches a command line', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const bad = ['example-agent; echo x', 'example agent', '--global', '-x', 'Example-Agent', '../example', 'a"b', '%PATH%', '$(id)', '', 'a'.repeat(65), 'example-agent\n--force']
  for (const id of bad) {
    for (const agentIds of [[id], ['example-agent', id]]) {
      const answer = await ops.createPlan({ workspaceKey: 'ws-a', cli: false, copies: [], install: { scope: 'global', agentIds } })
      assert.equal(answer.ok, false, JSON.stringify(id))
      if (!answer.ok) assert.equal(answer.error.code, 'invalid_input')
    }
  }
  assert.ok(!fake.lines().some((line) => CHANGES.test(line)))
  // The same id asked for twice is one step.
  const plan = await planned(ops, { workspaceKey: 'ws-a', cli: false, copies: [], install: { scope: 'global', agentIds: ['example-agent', 'example-agent'] } })
  assert.equal(plan.steps.length, 1)
})

test('a confirmation is single-use, expires, and is void after a workspace switch', async () => {
  const bench = setup()
  const { fake, ops, project, current } = bench
  const request: PlanRequest = { workspaceKey: 'ws-a', cli: false, copies: [], install: { scope: 'project', agentIds: ['example-agent'] } }
  const stale = async (planId: string) => {
    const answer = await ops.start(planId)
    assert.equal(answer.ok, false)
    if (!answer.ok) assert.equal(answer.error.code, 'stale_plan')
  }
  await stale('plan-that-never-existed')

  const expired = await planned(ops, request)
  fake.clock.advance(10 * 60_000 + 1)
  await stale(expired.id)

  // Only the newest plan can be confirmed.
  const older = await planned(ops, request)
  const newer = await planned(ops, request)
  await stale(older.id)

  // Confirmed for one project, then another project came to the front.
  current.workspace = fake.workspace('ws-b', 'Other project', fake.project('other-project'))
  await stale(newer.id)
  current.workspace = fake.workspace('ws-a', 'Sample project', null, 'remote', 'On another host.')
  await stale(newer.id)
  assert.ok(!fake.lines().some((line) => CHANGES.test(line)))
  assert.equal(ops.isBusy(), false)

  // Back on the project: it runs once, and the same confirmation cannot run again.
  current.workspace = fake.workspace('ws-a', 'Sample project', project)
  fake.on('cli', 'install --skill-only --yes --agent example-agent', () => {
    const copy = fake.writeSkill(project, '.example-agent', fake.bundledSkill())
    fake.inventory.global = []
    fake.inventory.project[project] = [{ path: copy, agents: [EXAMPLE] }]
    return ok()
  })
  const started = await ops.start(newer.id)
  assert.ok(started.ok)
  assert.deepEqual(outcomes(await finish(ops, started.value.id)), { 'skill:project:example-agent': 'verified' })
  await stale(newer.id)
  assert.equal(fake.lines().filter((line) => CHANGES.test(line)).length, 1)
})

test('a user-wide step still runs after a workspace switch, in the user folder', async () => {
  const bench = setup()
  const { fake, ops, current } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), installsFor(fake, '.example-agent'))
  const plan = await planned(ops, { ...request, copies: request.copies.slice(0, 1) })
  current.workspace = fake.workspace('ws-b', 'Other project', fake.project('other-project'))
  const started = await ops.start(plan.id)
  assert.ok(started.ok)
  const done = await finish(ops, started.value.id)
  assert.deepEqual(outcomes(done), { 'skill:global:example-agent': 'verified' })
  assert.equal(fake.calls.find((call) => call.line === INSTALL_EXAMPLE)!.cwd, fake.home)
})

test('cancelling stops the running step, starts no later one, and reads the state again', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), untilAborted)
  fake.on('cli', INSTALL_CODER.slice(4), installsFor(fake, '.sample-coder'))
  const started = await ops.start((await planned(ops, request)).id)
  assert.ok(started.ok)
  assert.equal(ops.isBusy(), true)
  assert.deepEqual(outcomes(started.value), { 'skill:global:example-agent': 'running', 'skill:global:sample-coder': 'pending' })

  const cancelled = ops.cancel(started.value.id)
  assert.ok(cancelled.ok)
  const done = await finish(ops, started.value.id)
  assert.equal(done.status, 'cancelled')
  assert.deepEqual(outcomes(done), { 'skill:global:example-agent': 'cancelled', 'skill:global:sample-coder': 'skipped' })
  assert.match(done.results[0]!.detail, /Cancelled while running/)
  assert.match(done.results[1]!.detail, /Not started/)
  assert.deepEqual(fake.lines().filter((line) => CHANGES.test(line)), [INSTALL_EXAMPLE])
  assert.ok(fake.lines().lastIndexOf('npx -y skills@1 list --global --json') > fake.lines().indexOf(INSTALL_EXAMPLE))
  assert.equal(ops.isBusy(), false)

  // Cancelling again, or something unknown, changes nothing.
  assert.ok(ops.cancel(started.value.id).ok)
  const unknown = ops.cancel('op-that-never-existed')
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.error.code, 'stale_plan')
  // What was cancelled or never started can be reviewed again.
  const retry = ops.retryPlan(done.id)
  assert.ok(retry.ok)
  assert.equal(retry.value.steps.length, 2)
})

test('only one operation runs at a time', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), untilAborted)
  const first = await ops.start((await planned(ops, { ...request, copies: request.copies.slice(0, 1) })).id)
  assert.ok(first.ok)

  const second = await planned(ops, { ...request, copies: request.copies.slice(1) })
  const refused = await ops.start(second.id)
  assert.equal(refused.ok, false)
  if (!refused.ok) assert.equal(refused.error.code, 'busy')
  const notYet = ops.retryPlan(first.value.id)
  assert.equal(notYet.ok, false)
  assert.deepEqual(fake.lines().filter((line) => CHANGES.test(line)), [INSTALL_EXAMPLE])

  ops.cancel(first.value.id)
  await finish(ops, first.value.id)
  assert.equal(ops.isBusy(), false)
})

test('waiting returns as soon as the operation changes, and otherwise after the limit', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), untilAborted)
  const started = await ops.start((await planned(ops, { ...request, copies: request.copies.slice(0, 1) })).id)
  assert.ok(started.ok)
  const id = started.value.id

  const now = await ops.wait(id, -1, 60_000)
  assert.ok(now.ok)
  assert.equal(now.value.operation.status, 'running')
  const revision = now.value.revision

  const idle = await ops.wait(id, revision, 30)
  assert.ok(idle.ok)
  assert.equal(idle.value.revision, revision)
  assert.equal(idle.value.operation.status, 'running')

  const abort = new AbortController()
  const abandoned = ops.wait(id, revision, 60_000, abort.signal)
  abort.abort()
  const left = await abandoned
  assert.ok(left.ok)
  assert.equal(left.value.revision, revision)

  const began = Date.now()
  const pending = ops.wait(id, revision, 60_000)
  ops.cancel(id)
  const changed = await pending
  assert.ok(changed.ok)
  assert.ok(changed.value.revision > revision)
  assert.ok(Date.now() - began < 10_000)

  const done = await finish(ops, id)
  assert.equal(done.status, 'cancelled')
  const after = await ops.wait(id, 1_000_000, 60_000)
  assert.ok(after.ok)
  assert.equal(after.value.operation.status, 'cancelled')
  const unknown = await ops.wait('op-that-never-existed', -1, 60_000)
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.error.code, 'stale_plan')
})

test('shutting the worker down stops what is running', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), untilAborted)
  const started = await ops.start((await planned(ops, request)).id)
  assert.ok(started.ok)
  ops.shutdown()
  const done = await finish(ops, started.value.id)
  assert.equal(done.status, 'cancelled')
  assert.deepEqual(outcomes(done), { 'skill:global:example-agent': 'cancelled', 'skill:global:sample-coder': 'skipped' })
  ops.shutdown()
})

test('an internal fault ends the operation instead of leaving it running', async () => {
  const bench = setup()
  const { fake, ops } = bench
  const { request } = await twoStaleCopies(bench)
  fake.on('cli', INSTALL_EXAMPLE.slice(4), () => {
    throw new Error(`synthetic fault in ${fake.home}`)
  })
  const started = await ops.start((await planned(ops, request)).id)
  assert.ok(started.ok)
  const done = await finish(ops, started.value.id)
  assert.equal(done.status, 'done')
  assert.deepEqual(outcomes(done), { 'skill:global:example-agent': 'failed', 'skill:global:sample-coder': 'failed' })
  assert.match(done.results[0]!.detail, /^Stopped by an internal error: synthetic fault in ~/)
  assert.equal(ops.isBusy(), false)
  assert.ok(!fake.lines().includes(INSTALL_CODER))
})

test('a step is verified only by the state that was read back', () => {
  const snapshot = (cliVersion: string | null, skills: Partial<InstallState['skills'][number]>[]): Snapshot =>
    ({ state: { cli: { reportedVersion: cliVersion }, skills }, candidates: [], found: [], bundledVersion: null }) as unknown as Snapshot
  const cli = { kind: 'cli' as const, scope: 'shared' as const, agent: null }
  assert.equal(verifyStep({ ...cli, expectVersion: '1.3.0' }, snapshot(null, [])).outcome, 'failed')
  assert.equal(verifyStep({ ...cli, expectVersion: '1.3.0' }, snapshot('1.2.3', [])).outcome, 'failed')
  assert.equal(verifyStep({ ...cli, expectVersion: '1.3.0' }, snapshot('1.3.0', [])).outcome, 'verified')
  assert.equal(verifyStep({ ...cli, expectVersion: null }, snapshot('1.3.0', [])).outcome, 'verified')

  const skill = { kind: 'skill' as const, scope: 'global' as const, agent: EXAMPLE, expectVersion: null }
  assert.equal(verifyStep(skill, snapshot('1.2.3', [])).outcome, 'failed')
  assert.equal(verifyStep(skill, snapshot('1.2.3', [{ scope: 'project', agents: [EXAMPLE], status: 'current' }])).outcome, 'failed')
  assert.equal(verifyStep(skill, snapshot('1.2.3', [{ scope: 'global', agents: null, status: 'current' }])).outcome, 'unverified')
  assert.equal(verifyStep(skill, snapshot('1.2.3', [{ scope: 'global', agents: [CODER], status: 'current' }])).outcome, 'failed')
  assert.equal(verifyStep(skill, snapshot('1.2.3', [{ scope: 'global', agents: [EXAMPLE], status: 'stale', version: '1.1.0' }])).outcome, 'failed')
  assert.equal(verifyStep(skill, snapshot('1.2.3', [{ scope: 'global', agents: [EXAMPLE], status: 'modified', version: '1.2.3' }])).outcome, 'failed')
  assert.equal(verifyStep(skill, snapshot('1.2.3', [{ scope: 'global', agents: [EXAMPLE], status: 'current', version: '1.2.3' }])).outcome, 'verified')
})
