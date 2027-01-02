// Panel tests: the real state, actions and views on a stand-in bridge whose worker answers are
// synthetic fixtures. They check what the panel asks the worker for, what it draws, and that
// nothing changes without a confirmation.
import { assert, test } from 'orca/testing'
import { deferred, open, workspaceContext } from './fixtures/panel-harness.ts'
import {
  capabilities,
  checksOffInstall,
  cleanInstall,
  cliStep,
  conflictInstall,
  GLOBAL_COPY_KEY,
  globalCopy,
  healthyInstall,
  history,
  noNodeInstall,
  overview,
  partlyFailedOperation,
  plan,
  PROJECT_COPY_KEY,
  remoteInstall,
  routePreview,
  settingsPreview,
  settingsSnapshot,
  skillStep,
  staleCliInstall,
  staleProjectInstall,
  TWO_STEPS,
  unknownVersionInstall,
  updateInfo,
  workerDetail,
  workerEntry,
  WORKSPACE_A,
  WORKSPACE_B
} from './fixtures/views.ts'
import { STATUS_INTERVAL, WORKERS_INTERVAL } from './frame/app.ts'
import { patch } from './frame/dom.ts'
import { poolGroup, timeLeft, windowLabel, workerStatus } from './frame/format.ts'
import { orderedPools, usageGroups } from './frame/views/agents.ts'
import { namesProject, statusCounts } from './frame/views/history.ts'
import { fixRequest, installVerdict } from './frame/views/install.ts'
import { podium } from './frame/views/simulate.ts'
import { textOf, walk, type VNode } from './frame/vnode.ts'
import type { InstallState } from './shared/types.ts'

const WORKERS = 'Worker history'
const MODELS = 'Models'
const SIMULATOR = 'Simulate a route request'

/** The result written under a worker's task in the history, and the shape drawn beside it. */
function resultOf(tree: VNode, key: string): { word: string; mark: string; tone: string } {
  const row = walk(tree).find((node) => node.tag === 'tr' && node.props['data-row'] === key)!
  const line = walk(row).find((node) => /\brow-status\b/.test(String(node.props.class)))!
  const shape = walk(line).find((node) => /\bmark\b/.test(String(node.props.class)))!
  assert.equal(shape.props['aria-hidden'], 'true')
  return {
    word: textOf(walk(line).find((node) => node.props.class === 'status-word')!),
    mark: /mark-(\w+)/.exec(String(shape.props.class))![1]!,
    tone: /tone-(\w+)/.exec(String(line.props.class))![1]!
  }
}
const ok = <T>(value: T) => ({ ok: true as const, value })
const MUTATING = ['install.check', 'install.plan', 'install.run', 'install.retry', 'install.cancel', 'settings.save']

test('opening the panel only reads: no check, plan, run or save', async () => {
  const panel = await open()
  // Workers opens first: its list, and the status whose routes the list joins.
  assert.deepEqual(panel.names().sort(), ['compass.capabilities', 'compass.overview', 'history.read', 'install.state'])
  assert.deepEqual(panel.inputs('install.state'), [{ inventory: false }])
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
  assert.equal(panel.app.state.tab, 'history')
})

test('the masthead names OrcaCompass, its version and one status in words', async () => {
  const panel = await open()
  assert.ok(panel.button('Check for updates'))
  assert.ok(panel.sees('OrcaCompass'))
  assert.ok(panel.sees('1.2.0'))
  assert.ok(panel.sees('Installed') || panel.sees('Up to date'))
  // The project's one-colour mark: one drawing per theme, and the stylesheet shows the right one.
  const marks = walk(panel.tree()).filter((node) => node.tag === 'img')
  assert.deepEqual(marks.map((node) => node.props.src), ['mark-on-dark.svg', 'mark-on-light.svg'])
})

test('clean profile: install is a plan first, and Cancel runs nothing', async () => {
  const panel = await open({ requests: { 'install.state': cleanInstall(), 'install.plan': ok(plan([cliStep()])) } })
  assert.equal(panel.app.state.tab, 'setup')
  assert.ok(panel.sees(/Not installed/))
  await panel.press('Install CLI')
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: true, copies: [], install: null }])
  assert.ok(panel.sees('npm install -g orcacompass@latest'), 'the exact command is shown')
  assert.ok(panel.sees(/Shared by every project/), 'the scope is shown')
  assert.ok(panel.sees(/Nothing has changed yet/))
  await panel.press('Cancel')
  assert.ok(!panel.names().includes('install.run'))
  assert.ok(!panel.sees('npm install -g orcacompass@latest'))
})

test('clean profile without Node.js: explains the prerequisite and offers no install', async () => {
  const panel = await open({ requests: { 'install.state': noNodeInstall() } })
  assert.ok(panel.sees(/Node\.js was not found/))
  assert.equal(panel.button('Install CLI')?.props.disabled, true)
  await assert.rejects(panel.press('Install CLI'))
  assert.ok(!panel.names().includes('install.plan'))
})

test('a confirmed plan runs, is followed to its end, and the state is read again', async () => {
  const panel = await open({
    requests: {
      'install.state': staleProjectInstall(),
      'install.plan': ok(plan([skillStep()])),
      'install.run': ok({ ...partlyFailedOperation(), status: 'running' as const }),
      'install.wait': ok({ operation: partlyFailedOperation(), revision: 3 }),
      'install.retry': ok(plan([TWO_STEPS[1]!]))
    }
  })
  // Update all covers what is plainly outdated: here only the project copy.
  await panel.press('Update')
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: false, copies: [{ key: PROJECT_COPY_KEY, agentIds: [] }], install: null }])
  assert.ok(panel.sees('orcacompass install --skill-only --yes --agent sample-coder'))
  assert.ok(panel.sees(/This project only · target 1\.2\.0/))
  assert.ok(!panel.names().includes('install.run'), 'nothing runs before the confirmation')

  await panel.press('Run')
  assert.deepEqual(panel.inputs('install.run'), [{ planId: 'plan-1' }])
  assert.equal(panel.inputs('install.wait').length, 1)
  assert.equal(panel.inputs('install.state').length, 2, 'the installed state is read again after the operation')
  // One outcome per step, in words.
  assert.ok(panel.sees('Done and verified'))
  assert.ok(panel.sees('Failed'))
  assert.ok(panel.sees(/synthetic failure/))

  await panel.press('Retry unfinished…')
  assert.deepEqual(panel.inputs('install.retry'), [{ operationId: 'operation-1' }])
  assert.ok(panel.sees(/Confirm this step/), 'the retry is a new plan with only the failed step')
  assert.equal(panel.inputs('install.run').length, 1, 'the retry is not run before it is confirmed')
})

test('selecting only the stale project copy plans only that copy', async () => {
  const panel = await open({ requests: { 'install.state': staleProjectInstall(), 'install.plan': ok(plan()) } })
  await panel.press('Setup')
  await panel.press(/^Is OrcaCompass installed correctly\?/)
  // Each copy has its own button, named for what it does to which folder.
  await panel.press(/^Update the Skill in /)
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: false, copies: [{ key: PROJECT_COPY_KEY, agentIds: [] }], install: null }])
})

test('a CLI that is not outdated cannot be ticked for an update', async () => {
  const panel = await open()
  await panel.press('Setup')
  await panel.press(/^Is OrcaCompass installed correctly\?/)
  assert.equal(panel.button('Update the CLI'), null)
})

test('a newer release updates the CLI and the Skill that follows it in one plan', async () => {
  const steps = [cliStep({ command: 'npm install -g orcacompass@1.3.0', targetVersion: '1.3.0' }), skillStep({ targetVersion: '1.3.0' })]
  const panel = await open({ requests: { 'install.state': staleCliInstall(), 'install.plan': ok(plan(steps)) } })
  const header = walk(panel.tree()).find((node) => node.tag === 'header')!
  assert.match(textOf(header), /CLI and Skill 1\.2\.0 → 1\.3\.0/)
  await panel.press('Update')
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: true, copies: [{ key: GLOBAL_COPY_KEY, agentIds: [] }], install: null }])
  assert.ok(panel.sees(/Confirm these 2 steps/))
  assert.deepEqual(panel.inputs('install.run'), [])
  const setup = await open({ tab: 'setup', requests: { 'install.state': staleCliInstall() } })
  assert.ok(setup.sees(/newer release of the CLI and its Skill/))

  // With nothing newer on record the check says so for both, and offers no update.
  const current = await open({ requests: { 'install.state': { ...staleProjectInstall(), skills: [globalCopy()] }, 'install.check': ok(updateInfo({ latest: '1.2.0' })) } })
  await current.press('Check for updates')
  assert.ok(current.button('No updates'))
  assert.ok(!current.button('Update'))
})

test('an edited or unversioned copy is never part of Update all', async () => {
  const state: InstallState = { ...staleCliInstall(), skills: [globalCopy({ agents: [], status: 'modified' }), globalCopy({ key: 'copy-2', agents: [], status: 'unknown', version: null })] }
  const panel = await open({ requests: { 'install.state': state, 'install.plan': ok(plan([cliStep()])) } })
  await panel.press('Update')
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: true, copies: [], install: null }])
})

test('agent names are read from the installer before a Skill plan is built', async () => {
  let reads = 0
  const panel = await open({
    requests: { 'install.state': () => (reads++ === 0 ? healthyInstall() : staleProjectInstall()), 'install.plan': ok(plan()) }
  })
  await panel.press('Setup')
  await panel.press(/^Is OrcaCompass installed correctly\?/)
  await panel.press(/^Reinstall the Skill in /)
  const order = panel.sent.filter((item) => item.name === 'install.plan' || (item.name === 'install.state' && (item.input as { inventory: boolean }).inventory)).map((item) => item.name)
  assert.deepEqual(order, ['install.state', 'install.plan'])
})

test('with update checks off, checking asks first and Cancel contacts nothing', async () => {
  const panel = await open({ requests: { 'install.state': checksOffInstall(), 'install.check': ok(updateInfo({ latest: '1.2.0', source: 'checked-now' })) } })
  await panel.press('Check for updates')
  assert.ok(panel.titled('Update checks are off'))
  assert.ok(!panel.names().includes('install.check'))
  await panel.press('Cancel')
  assert.ok(!panel.names().includes('install.check'))
  await panel.press('Check for updates')
  await panel.press('Check once')
  assert.equal(panel.inputs('install.check').length, 1)
})

test('a failed check says so and stays on screen after the state is read again', async () => {
  const panel = await open({
    requests: { 'install.check': { ok: false as const, error: { code: 'exit_nonzero' as const, message: 'The registry could not be reached (synthetic).' } } }
  })
  await panel.press('Check for updates')
  assert.equal(panel.inputs('install.state').length, 2)
  assert.ok(panel.sees(/The check did not complete: The registry could not be reached/))
  assert.ok(panel.sees(/from the last recorded check/))
})

test('conflicting CLI paths are shown, not resolved', async () => {
  const panel = await open({ requests: { 'install.state': conflictInstall() } })
  await panel.press('Setup')
  assert.ok(panel.sees('Conflict'))
  assert.ok(panel.sees(/More than one OrcaCompass installation/))
})

test('a remote workspace shows why project actions are unavailable', async () => {
  const panel = await open({ requests: { 'install.state': remoteInstall() } })
  await panel.press('Setup')
  assert.ok(panel.sees('Remote project'))
  assert.ok(panel.sees(/never run on this computer/))
})

test('a workspace switch during a refresh drops the old project’s answer', async () => {
  const late = deferred<InstallState>()
  const safety = setTimeout(() => late.resolve(healthyInstall(WORKSPACE_A)), 2_000)
  let reads = 0
  const panel = await open({
    requests: {
      'install.state': () => {
        reads += 1
        if (reads === 1) return healthyInstall(WORKSPACE_A)
        if (reads === 2) return late.promise
        return staleProjectInstall(WORKSPACE_B)
      }
    }
  })
  const refresh = panel.app.loadInstall(false) // workspace A, answer held back
  panel.focusWorkspace(workspaceContext(WORKSPACE_B))
  late.resolve({ ...healthyInstall(WORKSPACE_A), warnings: ['Answer for the old workspace (synthetic).'] })
  await refresh
  clearTimeout(safety)
  await panel.settle()
  assert.equal(panel.app.state.installState?.workspace.key, WORKSPACE_B)
  assert.ok(!panel.sees(/Answer for the old workspace/))
  assert.ok(panel.sees('Skill outdated'))
})

test('a workspace Orca names without an id is still told apart from the next one', async () => {
  let reads = 0
  const panel = await open({ requests: { 'install.state': () => (reads++ === 0 ? healthyInstall(WORKSPACE_A) : staleProjectInstall(WORKSPACE_B)) } })
  // The same workspace reported again (a terminal opened) reads nothing.
  panel.focusWorkspace(workspaceContext(WORKSPACE_A))
  await panel.settle()
  assert.equal(panel.inputs('install.state').length, 1)
  panel.focusWorkspace({ displayName: 'sample-library', branch: 'main' })
  await panel.settle()
  assert.equal(panel.inputs('install.state').length, 2)
  assert.equal(panel.app.state.installState?.workspace.key, WORKSPACE_B)
})

test('Agents: unknown usage is never shown as zero', async () => {
  const panel = await open({ tab: 'overview', requests: { 'compass.overview': ok(overview()) } })
  const AGENTS = 'Agents and usage'
  const usedOf = (id: string) => panel.cells(AGENTS, id)[2]
  assert.equal(usedOf('example-agent'), '40%')
  assert.equal(usedOf('sample-coder'), '0%', 'a genuine zero stays a zero')
  assert.equal(usedOf('sample-reviewer'), 'Unknown', 'a window without a number is unknown')
  assert.equal(usedOf('sample-planner'), 'Unknown', 'no usage object is unknown')
  assert.ok(panel.sees(/4 of 4 agents routing/))
  // A bar is only drawn for a number; an unknown reading has none to mistake for empty.
  const bars = (id: string) => walk(panel.tree()).filter((node) => node.tag === 'progress' && node.props['aria-label'] === `${id} used`).length
  assert.equal(bars('example-agent'), 1)
  assert.equal(bars('sample-reviewer'), 0)
  await panel.selectRows(AGENTS, ['sample-reviewer'])
  assert.ok(panel.sees('Unknown'), 'the opened window says Unknown')
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Agents: separate limits for separate models each show their own figure', async () => {
  // A window's name says which models it counts; a plain window counts them all.
  assert.equal(poolGroup('bucket:Sample and Other models 5h'), 'Sample/Other')
  assert.equal(poolGroup('bucket:Example Models'), 'Example')
  assert.equal(poolGroup('exampleWeekly'), 'Example')
  for (const name of ['weekly', 'session', 'daily', 'quota', 'real-zero']) assert.equal(poolGroup(name), null, name)
  assert.equal(windowLabel({ name: 'bucket:Sample and Other models 5h', windowMinutes: 300 }), 'Sample/Other · 5h')
  assert.equal(windowLabel({ name: 'bucket:Example Models', windowMinutes: 10_080 }), 'Example · Weekly')
  assert.equal(windowLabel({ name: 'bucket:Example Models 5h', windowMinutes: null }), 'Example · 5h')
  assert.equal(windowLabel({ name: 'bucket:Example Models', windowMinutes: null }), 'Example')
  assert.equal(windowLabel({ name: 'exampleWeekly', windowMinutes: 10_080 }), 'Example · Weekly')
  assert.equal(windowLabel({ name: 'weekly', windowMinutes: 10_080 }), 'Weekly')
  assert.equal(windowLabel({ name: 'session', windowMinutes: null }), 'Session')
  // Alone, "Other" or the agent's own name would say nothing: those keep the word "models".
  assert.equal(poolGroup('bucket:Other Models'), 'Other models')
  assert.equal(poolGroup('bucket:Sample Models', 'sample'), 'Sample models')
  assert.equal(poolGroup('bucket:Sample Models', 'example-agent'), 'Sample')
  assert.equal(windowLabel({ name: 'bucket:Other Models', windowMinutes: 43_200 }, 'sample'), 'Other models · Monthly')

  const data = overview()
  const base = data.agents[0]!.usage!.pools[0]!
  const win = (name: string, windowMinutes: number, used: number | null, resetsAt = base.resetsAt) => ({ ...base, name, windowMinutes, reported: used, effective: used, remaining: used === null ? null : 100 - used, resetsAt })
  const withPools = (index: number, pools: ReturnType<typeof win>[]) => {
    data.agents[index] = { ...data.agents[index]!, usage: { ...data.agents[0]!.usage!, pools } }
  }
  // Two families of models, each with a short and a long window.
  withPools(0, [win('bucket:Sample and Other models 5h', 300, 0, null), win('bucket:Example Models 5h', 300, 0), win('bucket:Example Models', 10_080, 6), win('bucket:Sample and Other models', 10_080, 50)])
  // Windows for every model, one more for a single model, and one that reports no number.
  withPools(1, [win('weekly', 10_080, 30), win('session', 300, 45), win('exampleWeekly', 10_080, 59), win('bucket:Silent Models', 10_080, null)])
  assert.deepEqual(usageGroups(data.agents[0]!).map((group) => [group.name, group.top.name]), [['Example', 'bucket:Example Models'], ['Sample/Other', 'bucket:Sample and Other models']])
  // The agent's own models come before the others, whatever order the windows arrive in.
  const named = (id: string, names: string[]) => ({ ...data.agents[0]!, id, usage: { ...data.agents[0]!.usage!, pools: names.map((name, index) => win(name, name.endsWith('5h') ? 300 : 10_080, index)) } })
  for (const names of [['bucket:Other Models', 'bucket:Sample Models'], ['bucket:Sample Models', 'bucket:Other Models']]) {
    assert.deepEqual(usageGroups(named('sample', names)).map((group) => group.name), ['Sample models', 'Other models'])
  }
  const mixed = named('antigravity', ['bucket:Claude and GPT models 5h', 'bucket:Gemini Models 5h', 'bucket:Gemini Models', 'bucket:Claude and GPT models'])
  assert.deepEqual(usageGroups(mixed).map((group) => group.name), ['Gemini', 'Claude/GPT'])
  // An opened agent lists its windows the same way, the shorter window of each group first.
  assert.deepEqual(orderedPools(mixed).map((pool) => windowLabel(pool, mixed.id)), ['Gemini · 5h', 'Gemini · Weekly', 'Claude/GPT · 5h', 'Claude/GPT · Weekly'])
  assert.deepEqual(orderedPools(data.agents[1]!).map((pool) => pool.name), ['session', 'weekly', 'exampleWeekly', 'bucket:Silent Models'])
  assert.deepEqual(usageGroups(data.agents[1]!).map((group) => [group.name, group.top.reported]), [[null, 45], ['Example', 59]])

  const panel = await open({ tab: 'overview', requests: { 'compass.overview': ok(data) } })
  const AGENTS = 'Agents and usage'
  const bars = () => Object.fromEntries(walk(panel.tree()).filter((node) => node.tag === 'progress').map((node) => [node.props['aria-label'], node.props.value]))
  // The fuller family no longer stands for the agent: each has its own line and bar.
  assert.equal(bars()['example-agent Sample/Other used'], '50')
  assert.equal(bars()['example-agent Example used'], '6')
  assert.equal(bars()['example-agent used'], undefined)
  assert.equal(bars()['sample-coder All models used'], '45')
  assert.equal(bars()['sample-coder Example used'], '59')
  const lines = (id: string) => {
    const row = walk(panel.tree()).find((node) => node.tag === 'tr' && node.props['data-row'] === id)!
    return walk(row).filter((node) => node.props.class === 'use-line').map((node) => walk(node).filter((part) => part.tag === 'span').map((part) => textOf(part)).join(' '))
  }
  assert.deepEqual(lines('example-agent'), ['Example 6%', 'Sample/Other 50%'])
  assert.deepEqual(lines('sample-coder'), ['All models 45%', 'Example 59%'])
  // An agent with one limit keeps its single figure.
  assert.deepEqual(lines('sample-reviewer'), [])
  assert.ok(panel.sees(/Used shows the fullest window for each model group with its own limit\./))

  // Opened, every window is named by its models and its length.
  await panel.selectRows(AGENTS, ['example-agent'])
  for (const label of ['Sample/Other · 5h', 'Example · 5h', 'Example · Weekly', 'Sample/Other · Weekly']) assert.ok(panel.sees(label), label)
  assert.ok(!panel.sees(/Bucket:/i))
})

test('Agents: a reset is counted down in days and hours, under a column that says "Resets in"', async () => {
  const MIN = 60_000
  const HOUR = 60 * MIN
  const left = (ms: number, short = false) => timeLeft(1_000_000 + ms, 1_000_000, short)
  // Two units: "43 h" would hide that it is nearly two days, "1 h" that it is nearly two hours.
  assert.equal(left(43 * HOUR), '1 d 19 h')
  assert.equal(left(43 * HOUR, true), '1d 19h')
  assert.equal(left(48 * HOUR), '2 d')
  assert.equal(left(11 * 24 * HOUR + 20 * MIN), '11 d')
  assert.equal(left(23 * HOUR + 40 * MIN), '23 h 40 min')
  assert.equal(left(23 * HOUR + 40 * MIN, true), '23h 40m')
  assert.equal(left(89 * MIN), '1 h 29 min')
  assert.equal(left(3 * HOUR), '3 h')
  assert.equal(left(25 * MIN, true), '25m')
  // Days and hours never read "1 d 24 h".
  assert.equal(left(47 * HOUR + 50 * MIN), '2 d')
  for (const past of [0, 20_000, -5 * MIN]) assert.equal(left(past), null, String(past))

  const data = overview()
  const base = data.agents[0]!.usage!.pools[0]!
  data.agents[0] = { ...data.agents[0]!, usage: { ...data.agents[0]!.usage!, pools: [{ ...base, name: 'weekly', resetsAt: data.fetchedAt + 43 * HOUR }, { ...base, name: 'session', resetsAt: data.fetchedAt - 5 * MIN }] } }
  const panel = await open({ tab: 'overview', requests: { 'compass.overview': ok(data) } })
  const table = walk(panel.tree()).find((node) => node.tag === 'table' && node.props['aria-label'] === 'Agents and usage')!
  assert.deepEqual(walk(table).filter((node) => node.tag === 'th').map((node) => textOf(node)), ['Agent', 'State', 'Used', 'Resets in'])
  const row = walk(table).find((node) => node.tag === 'tr' && node.props['data-row'] === 'example-agent')!
  // The column holds the time alone: its title already says "in".
  assert.deepEqual(walk(row).filter((node) => node.tag === 'time').map((node) => textOf(node)), ['1d 19h'])
  await panel.selectRows('Agents and usage', ['example-agent'])
  assert.ok(panel.sees('Resets in 1 d 19 h'))
  // A reset time already behind the reading is not a countdown.
  assert.ok(panel.sees('Reset was due 5 min ago'))
})

test('Models: the simulator sends the rating an orchestrator would, as a dry run, and shows the answer', async () => {
  const panel = await open({ tab: 'models', requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok')) } })
  await panel.press(SIMULATOR)
  // Opening it asks nothing: no status read, no route, and no table of tiers.
  assert.deepEqual(panel.inputs('compass.overview'), [])
  assert.deepEqual(panel.inputs('route.preview'), [])
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'table' && node.props['aria-label'] === 'Route per tier'))
  assert.equal(panel.button('Try your own needs'), null)
  assert.ok(panel.sees(/the orchestrating agent rates the job and sends that rating to OrcaCompass/))
  assert.ok(panel.sees(/launches no worker and reserves no quota/i))

  // Each rating is a row of levels to press, not a list to open.
  const groups = walk(panel.tree()).filter((node) => node.props.role === 'radiogroup' && ['Coding', 'Agentic', 'Reasoning', 'Effort'].includes(String(node.props['aria-label'])))
  assert.deepEqual(groups.map((group) => [group.props['aria-label'], walk(group).filter((node) => node.props.role === 'radio').map((node) => textOf(node)).join(' ')]), [
    ['Coding', 'Min Low Mid High Top'], ['Agentic', 'Min Low Mid High Top'], ['Reasoning', 'Min Low Mid High Top'], ['Effort', 'Auto Low Mid High Top']
  ])
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'select'))

  await panel.press('Coding: High')
  await panel.press('Run simulation')
  // Auto effort sends none, which leaves the effort to OrcaCompass.
  assert.deepEqual(panel.inputs('route.preview'), [{ needs: { coding: 'high', agentic: 'low', reasoning: 'low' } }])
  assert.ok(panel.sees('Simulated answer'), 'the answer is labeled as a simulation')
  // A route is its own label: no badge repeats what the list of routes shows.
  assert.ok(!panel.sees('Would route') && !panel.sees('Dry run'))
  assert.ok(panel.sees('example-agent · sample-model-1 · low'), 'the route is written as agent, model and effort')
  assert.ok(panel.sees(/For coding high · agentic low · reasoning low · effort auto\./))
  // The answer is the top routes in order, and nothing more: no table, and no effort or note on the runner-up.
  const top = () => walk(panel.tree()).filter((node) => node.tag === 'li' && /\bplace\b/.test(String(node.props.class))).map((node) => [String(node.props.class), textOf(walk(node).find((part) => part.props.class === 'place-name')!)])
  assert.deepEqual(top(), [['place place-1', 'example-agent · sample-model-1 · low'], ['place place-2', 'sample-coder · sample-model-2']])
  // The winner carries a prize cup and the runner-up a medal: drawn shapes, with no digit beside the name.
  const prizes = walk(panel.tree()).filter((node) => node.tag === 'svg' && /\bmedal\b/.test(String(node.props.class))).map((node) => [node.props.class, node.props['aria-hidden']])
  assert.deepEqual(prizes, [['medal medal-cup', 'true'], ['medal medal-disc', 'true']])
  assert.deepEqual(walk(panel.tree()).filter((node) => node.tag === 'li' && /\bplace\b/.test(String(node.props.class))).map((node) => textOf(node)), ['example-agent · sample-model-1 · low', 'sample-coder · sample-model-2'])
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'table' && node.props['aria-label'] === 'Next in line'))
  assert.ok(panel.button('Why this route'))
  assert.ok(panel.button('Left out 1'))

  // Why: the facts that decided it as rows, not OrcaCompass's sentences.
  await panel.press('Why this route')
  const reasons = () => {
    const rows = walk(panel.tree()).find((node) => node.tag === 'dl' && node.props['aria-label'] === 'Why this route')
    const parts = rows ? walk(rows).filter((node) => node.tag === 'dt' || node.tag === 'dd').map((node) => textOf(node).trim()) : []
    return parts.filter((_, index) => index % 2 === 0).map((label, index) => `${label}: ${parts[index * 2 + 1]}`)
  }
  assert.deepEqual(reasons(), [
    // Each score with what the request needs and how firm it is.
    'Coding: 63.6 · needs 55 · measured',
    'Agentic: 58.2 · needs 50 · partial',
    'Reasoning: 71 · needs 60',
    // Every limit the route draws on: the total, what it is made of, and where the limit stands.
    'Session: 11.5% with this worker10% reported + 1.5% for this workerPace score +90 · resets in 3 h',
    'Weekly: 41.5% with this worker38% reported + 2% held by 1 worker + 1.5% for this workerPace score +20.3 · 60.3% of the window elapsed · resets in 1 d 19 h · ranked by this limit',
    'Cost: Economy$0.80 per million tokens, blended · maker price',
    'Effort: Lowfrom low demand · balanced policy · set with the effort flag',
    // What OrcaCompass only says in a sentence, in its words.
    'Request: coding=low agentic=low reasoning=low; eligible routes: 4 across all cost tiers',
    'Selection: Synthetic selection: the sample window has the best pace score.',
    'Next best: sample-coder sample-model-2 (synthetic runner-up)'
  ])
  assert.ok(panel.sees('OrcaCompass takes the limit with the most room left, then the cheapest model on it that is strong enough.'))
  assert.ok(!panel.sees(/Synthetic reason: the sample model meets every need/), 'a reason with a row of its own is not quoted')

  // The documentation opens from a press, at the part that explains this section.
  assert.deepEqual(panel.opened, [])
  await panel.press('How routes are ranked ↗')
  await panel.press('Pace score ↗')
  assert.deepEqual(panel.opened, ['https://manomilano.github.io/orca-compass/tiers-and-routing.html#ranking-covering-routes', 'https://manomilano.github.io/orca-compass/tiers-and-routing.html#pace-score'])

  // Both are small labels in one row, and both can be open at once.
  const chips = () => walk(panel.tree()).filter((node) => node.tag === 'button' && /\bchip-more\b/.test(String(node.props.class))).map((node) => [textOf(node), node.props['aria-expanded']])
  assert.deepEqual(chips(), [['Why this route', 'true'], ['Left out1', 'false']])
  assert.ok(!walk(panel.tree()).some((node) => node.props.class === 'disclosure-toggle' && /^(Why this route|Left out)/.test(textOf(node))), 'neither is a full-width section')
  await panel.press('Left out 1')
  assert.deepEqual(chips(), [['Why this route', 'true'], ['Left out1', 'true']])
  assert.ok(walk(panel.tree()).some((node) => node.tag === 'table' && node.props['aria-label'] === 'Left out and why'))
  await panel.press('Left out 1')
  await panel.press('Why this route')
  assert.deepEqual(chips(), [['Why this route', 'false'], ['Left out1', 'false']])

  // A changed request marks the answer as out of date until it is asked again.
  assert.ok(!panel.sees(/request has changed/))
  await panel.press('Effort: Top')
  assert.ok(panel.sees(/The request has changed/))
  await panel.press('Run again')
  assert.deepEqual(panel.inputs('route.preview')[1], { needs: { coding: 'high', agentic: 'low', reasoning: 'low' }, demand: 'top' })
  assert.ok(panel.sees(/For coding high · agentic low · reasoning low · effort top\./))
  assert.ok(!panel.sees(/request has changed/))

  assert.deepEqual([...new Set(panel.names())].sort(), ['compass.capabilities', 'install.state', 'models.read', 'route.preview'])
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Models: why a route won says a preference, a score that falls short, and any reason without a row', async () => {
  const asked = async (patch: Parameters<typeof routePreview>[1]) => {
    const panel = await open({ tab: 'models', requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok', patch)) } })
    await panel.press(SIMULATOR)
    await panel.press('Run simulation')
    await panel.press('Why this route')
    return panel
  }
  const preferred = await asked({ how: 'preferred', scores: [{ axis: 'coding', score: 48, band: 'daily', cut: 55, evidence: 'estimated' }, { axis: 'agentic', score: null, band: null, cut: 50, evidence: null }], limits: [], price: null, effort: null, effortFrom: null, said: { needs: null, selection: null, next: null }, notes: ['Synthetic note: a reason this panel has no row for.'] })
  assert.ok(preferred.sees('You set this route as your preference for this kind of job.'))
  assert.ok(!preferred.sees(/most room left/))
  assert.ok(preferred.sees('48 · below the 55 needed · estimated'))
  assert.ok(preferred.sees('No score · needs 50'))
  // Without the windows it draws on, the usage is still the route's own figure.
  assert.ok(preferred.sees('41.5% with this worker'))
  assert.ok(!preferred.sees(/Pace score|per million|Request|Selection|Next best/))
  assert.ok(preferred.sees('Synthetic note: a reason this panel has no row for.'))
  // A preference is explained by the part of the documentation about preferences.
  await preferred.press('Preferences ↗')
  assert.deepEqual(preferred.opened, ['https://manomilano.github.io/orca-compass/tiers-and-routing.html#preferences-pins'])

  // How it was chosen is not reported: the rule is not claimed.
  const silent = await asked({ how: null, previewedAt: overview().fetchedAt + 20_000 })
  assert.ok(!silent.sees(/most room left|your preference/))
  assert.ok(silent.sees('63.6 · needs 55 · measured'))
  // An answer read after the page's last clock tick was not given in the future.
  assert.ok(silent.sees(/Answered just now/))
  assert.ok(!silent.sees(/in a moment/))

  // Where Orca has no browser to open, or the page did not open, the address is there to copy.
  const withBrowser = async (browser: 'failed' | 'cancelled' | null) => {
    const panel = await open({ tab: 'models', browser, requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok')) } })
    await panel.press(SIMULATOR)
    await panel.press('Run simulation')
    await panel.press('Why this route')
    return panel
  }
  const address = 'manomilano.github.io/orca-compass/tiers-and-routing.html#ranking-covering-routes'
  const none = await withBrowser(null)
  assert.equal(none.button('How routes are ranked ↗'), null)
  assert.ok(none.sees(address))
  const failed = await withBrowser('failed')
  assert.ok(!failed.sees(address))
  await failed.press('How routes are ranked ↗')
  assert.ok(failed.sees(address))
  // Saying no to Orca's question is not a failure: the link stays a link.
  const refused = await withBrowser('cancelled')
  await refused.press('How routes are ranked ↗')
  assert.ok(refused.button('How routes are ranked ↗'))
  assert.ok(!refused.sees(address))
})

test('Models: a simulated answer without a route says which kind it is', async () => {
  for (const [kind, label] of [['decide', 'Would ask you'], ['none', 'No route']] as const) {
    const panel = await open({ tab: 'models', requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview(kind)) } })
    await panel.press(SIMULATOR)
    await panel.press('Run simulation')
    assert.ok(panel.sees('Simulated answer'), kind)
    assert.ok(panel.sees(label), kind)
    assert.equal(panel.button('Why this route'), null, kind)
  }
})

test('Models: a simulated answer names at most three routes, and none that cannot take the job', () => {
  const option = (model: string, blocked = false) => ({ ...routePreview('ok').pick!, model, blocked })
  const view = routePreview('ok', { alternatives: [option('second'), option('used-up', true), option('third'), option('fourth')] })
  assert.deepEqual(podium(view).map((item) => item.model), ['sample-model-1', 'second', 'third'])
  // Without a pick nobody came first, so nobody is ranked behind it either.
  assert.deepEqual(podium(routePreview('decide')), [])
  assert.deepEqual(podium(routePreview('none')), [])
})

test('Workers: each worker says which project it came from and what it was asked', async () => {
  const panel = await open({ tab: 'history', requests: { 'compass.overview': ok(overview()), 'history.read': history(), 'history.detail': ok(workerDetail()) } })
  assert.deepEqual(panel.rows(WORKERS), ['dsp_sample0001', 'dsp_sample0002', 'dsp_sample0003'])
  assert.ok(panel.cells(WORKERS, 'dsp_sample0001')[0]!.startsWith('Add a sample export button'))
  assert.equal(panel.cells(WORKERS, 'dsp_sample0001')[1], 'sample-project')
  assert.ok(panel.cells(WORKERS, 'dsp_sample0002')[0]!.startsWith('Review the sample parser'))
  assert.equal(panel.cells(WORKERS, 'dsp_sample0002')[1], 'sample-library')
  // What Orca did not return stays Unknown: no request or origin is made up.
  assert.ok(panel.cells(WORKERS, 'dsp_sample0003')[0]!.startsWith('Unknown'))
  assert.equal(panel.cells(WORKERS, 'dsp_sample0003')[1], 'Unknown')
  // Every row says how its worker stands, as a word with its own shape and colour.
  assert.deepEqual(resultOf(panel.tree(), 'dsp_sample0001'), { word: 'In progress', mark: 'live', tone: 'accent' })
  assert.deepEqual(resultOf(panel.tree(), 'dsp_sample0002'), { word: 'Done', mark: 'done', tone: 'success' })
  assert.deepEqual(resultOf(panel.tree(), 'dsp_sample0003'), { word: 'Failed', mark: 'failed', tone: 'danger' })
  assert.ok(panel.sees('Latest 3 workers'))
  // The status is read before the history, which joins the routes it reported.
  assert.ok(panel.names().indexOf('compass.overview') < panel.names().indexOf('history.read'))
  assert.ok(!panel.sees('export-button'))

  // Opening a row asks Orca once, by the worker's id only, for its whole task and who started it.
  await panel.selectRows(WORKERS, ['dsp_sample0001'])
  assert.deepEqual(panel.inputs('history.detail'), [{ dispatchId: 'dsp_sample0001' }])
  // Every row of the card is named for what it holds, and each name carries a sentence that explains it.
  const facts = (): Record<string, string> => {
    const list = walk(panel.tree()).find((node) => node.tag === 'dl' && node.props['aria-label'] === 'Worker facts')!
    const parts = list.children.filter((child): child is VNode => typeof child !== 'string')
    const terms = parts.filter((part) => part.tag === 'dt')
    assert.ok(terms.every((term) => typeof term.props.title === 'string' && term.props.title.length > 10))
    return Object.fromEntries(terms.map((term, index) => [textOf(term), textOf(parts.filter((part) => part.tag === 'dd')[index]!)]))
  }
  // The route on record names the model; the folder already ends in the project's name, so it is said once.
  assert.deepEqual(facts(), {
    Agent: 'example-agent', Model: 'sample-model-1', Effort: 'low', 'Project path': '~/sample-code/sample-project',
    Workspace: 'export-button', 'Asked by': 'sample-planner', 'Orchestrator ID': 'sample-session-0001', Started: facts().Started!
  })
  // Nothing about cost, the Run or who routed it: those rows said nothing a person could use.
  assert.ok(!walk(panel.tree()).some((node) => node.props.role === 'img' && /cost/.test(String(node.props['aria-label']))))
  assert.ok(!panel.sees(/No record/))
  // The card repeats the result and says in a sentence what it means.
  assert.ok(panel.sees('Orca started this worker and it has not reported a result yet.'))
  // The whole task is there as it was written, in a box that scrolls and can be reached by keyboard.
  const taskBox = () => walk(panel.tree()).find((node) => node.tag === 'pre' && /\btask-text\b/.test(String(node.props.class)))
  assert.ok(panel.sees('What the worker was asked'))
  assert.deepEqual(taskBox()!.children, [workerDetail().task])
  assert.ok(workerDetail().task!.includes('\n## Report\n'))
  assert.equal(taskBox()!.props.tabindex, '0')
  assert.equal(taskBox()!.props['aria-label'], 'What the worker was asked')

  // A row without a route shows what Orca launched; what Orca did not say is left out, not listed as Unknown.
  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  assert.deepEqual(panel.inputs('history.detail'), [{ dispatchId: 'dsp_sample0001' }, { dispatchId: 'dsp_sample0002' }])
  assert.deepEqual(Object.keys(facts()), ['Model', 'Effort', 'Project path', 'Workspace', 'Orchestrator ID', 'Started'])
  assert.equal(facts().Model, 'sample-model-2')
  assert.equal(facts().Effort, 'mid')
  await panel.selectRows(WORKERS, ['dsp_sample0001'])
  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  assert.equal(panel.inputs('history.detail').length, 2)
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Workers: the task text stands in from the list until Orca answers, and a missing or cut text is said', async () => {
  const late = deferred<ReturnType<typeof workerDetail>>()
  const cut = workerDetail({ task: 'Synthetic task text that goes on.', taskCut: true, orchestrator: null })
  const panel = await open({
    tab: 'history',
    requests: {
      'compass.overview': ok(overview()),
      'history.read': history(),
      'history.detail': async (input: unknown) => {
        const id = (input as { dispatchId: string }).dispatchId
        return ok(id === 'dsp_sample0001' ? await late.promise : id === 'dsp_sample0002' ? cut : workerDetail({ task: null, orchestrator: null }))
      }
    }
  })
  const taskBox = () => walk(panel.tree()).find((node) => node.tag === 'pre' && /\btask-text\b/.test(String(node.props.class)))
  const terms = () => walk(panel.tree()).filter((node) => node.tag === 'dt').map((node) => textOf(node))
  panel.app.focusWorker('dsp_sample0001')
  assert.deepEqual(taskBox()!.children, ['Synthetic task text: add an export button to the sample toolbar and cover it with a test.'])
  assert.ok(!terms().includes('Orchestrator ID'))
  late.resolve(workerDetail())
  await panel.settle()
  assert.deepEqual(taskBox()!.children, [workerDetail().task])
  assert.ok(terms().includes('Orchestrator ID'))

  // A text longer than the panel reads says so; a starter Orca did not name gets no row.
  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  assert.deepEqual(taskBox()!.children, ['Synthetic task text that goes on.'])
  assert.ok(panel.sees('Only the start of the task is shown.'))
  assert.ok(!terms().includes('Orchestrator ID'))

  // No task from the list and none from the detail: there is no box, and the card says why.
  await panel.selectRows(WORKERS, ['dsp_sample0003'])
  assert.equal(taskBox(), undefined)
  assert.ok(panel.sees(/Orca did not return this worker’s task/))
  assert.deepEqual(terms(), ['Model', 'Effort', 'Project'])
})

test('Workers: the project is named only when its folder does not already say it', async () => {
  assert.equal(namesProject({ from: 'sample-project', location: '~/sample-code/sample-project' }), false)
  assert.equal(namesProject({ from: 'Sample-Project', location: 'C:\\synthetic\\sample-project\\' }), false)
  assert.equal(namesProject({ from: 'sample-project', location: '~/sample-worktrees/export-button' }), true)
  assert.equal(namesProject({ from: null, location: '~/sample-code/sample-project' }), false)
  assert.equal(namesProject({ from: null, location: null }), true)

  const data = history()
  data.entries[1] = { ...data.entries[1]!, location: '~/sample-worktrees/parser-review', workspace: null }
  const panel = await open({ tab: 'history', requests: { 'compass.overview': ok(overview()), 'history.read': data, 'history.detail': ok(workerDetail()) } })
  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  const terms = walk(panel.tree()).filter((node) => node.tag === 'dt').map((node) => textOf(node))
  assert.deepEqual(terms, ['Model', 'Effort', 'Project', 'Project path', 'Orchestrator ID', 'Started'])
  const card = walk(panel.tree()).find((node) => typeof node.props.class === 'string' && node.props.class.includes('worker-detail'))!
  assert.ok(!/Unknown/.test(textOf(card)))
})

test('Workers: without Orca’s list the routes are shown alone, with the reason', async () => {
  const lone = workerEntry({ key: 'route:reservation-1', request: null, requestDetail: null, from: null, location: null, outcome: null, taskCreatedAt: null })
  const panel = await open({
    tab: 'history',
    requests: { 'compass.overview': ok(overview()), 'history.read': history({ entries: [lone], more: false, note: 'Orca did not list its workers, so where each one came from is not shown. Synthetic reason.' }) }
  })
  assert.ok(panel.sees(/Orca did not list its workers/))
  assert.equal(panel.cells(WORKERS, 'route:reservation-1')[1], 'Unknown')
  assert.equal(resultOf(panel.tree(), 'route:reservation-1').word, 'In progress')
})

test('Workers: the sixteen reported states read as five results', () => {
  const orca = (outcome: string | null) => workerStatus({ outcome, route: null })
  const route = (state: string | null) => workerStatus({ outcome: null, route: { ...workerEntry().route!, state } })
  // Orca's worker states, as its own list names them.
  const words = Object.fromEntries(['starting', 'ready', 'stopping', 'failed', 'succeeded', 'stopped', 'abandoned', 'start_unknown', 'stop_unknown', 'unsupervised'].map((state) => [state, orca(state).label]))
  assert.deepEqual(words, {
    starting: 'In progress', ready: 'In progress', stopping: 'In progress', failed: 'Failed', succeeded: 'Done',
    stopped: 'Stopped', abandoned: 'Stopped', start_unknown: 'Unknown', stop_unknown: 'Unknown', unsupervised: 'Unknown'
  })
  // OrcaCompass's route states, read only when Orca gave none.
  const routed = Object.fromEntries(['pending', 'running', 'cancelled_after_consumption', 'failed_before_launch', 'completed', 'released'].map((state) => [state, route(state).label]))
  assert.deepEqual(routed, { pending: 'In progress', running: 'In progress', cancelled_after_consumption: 'Stopped', failed_before_launch: 'Stopped', completed: 'Unknown', released: 'Unknown' })

  // Five results at most, whatever is reported, each with one colour and one shape of its own.
  const every = [...Object.keys(words).map(orca), ...Object.keys(routed).map(route), orca(null), route(null), orca('brand_new_state')]
  const looks = new Map(every.map((status) => [status.label, `${status.tone} ${status.mark}`]))
  assert.deepEqual([...looks.keys()].sort(), ['Done', 'Failed', 'In progress', 'Stopped', 'Unknown'])
  for (const status of every) assert.equal(`${status.tone} ${status.mark}`, looks.get(status.label))
  assert.equal(new Set([...looks.values()].map((look) => look.split(' ')[1])).size, 5)
  assert.deepEqual([looks.get('Done'), looks.get('Failed'), looks.get('In progress')], ['success done', 'danger failed', 'accent live'])

  // The sentence keeps what the word leaves out: no two states share one.
  for (const status of every) assert.match(status.meaning, /^[A-Z].{20,}\.$/)
  assert.equal(new Set(['starting', 'ready', 'stopping', 'failed', 'succeeded', 'stopped', 'abandoned', 'start_unknown', 'stop_unknown', 'unsupervised'].map((state) => orca(state).meaning)).size, 10)
  assert.equal(new Set(Object.keys(routed).map((state) => route(state).meaning)).size, 6)
  assert.match(orca('abandoned').meaning, /may still be running/)
  assert.match(orca('stop_unknown').meaning, /may still be running/)
  // Only a worker that reported success is Done; a route that was merely closed is not.
  assert.match(route('completed').meaning, /the worker’s success is unknown/)

  // Orca's state wins over the route's, and a state without words is quoted as reported.
  assert.equal(workerStatus({ outcome: 'failed', route: { ...workerEntry().route!, state: 'running' } }).label, 'Failed')
  assert.match(orca('brand_new_state').meaning, /Orca reports this worker as “brand new state”/)
  assert.match(route('brand_new_state').meaning, /OrcaCompass reports this worker as “brand new state”/)
  assert.equal(workerStatus({ outcome: 'brand_new_state', route: { ...workerEntry().route!, state: 'running' } }).label, 'Unknown')
})

test('Workers: the list can be narrowed to one result', async () => {
  const panel = await open({ tab: 'history', requests: { 'compass.overview': ok(overview()), 'history.read': history(), 'history.detail': ok(workerDetail()) } })
  // Work in flight comes first, then what went wrong, then what finished.
  const five = ['released', 'stopped', 'succeeded', 'failed', 'starting', 'ready', 'abandoned', 'start_unknown'].map((outcome, index) => workerEntry({ key: `k${index}`, outcome, route: null }))
  assert.deepEqual(statusCounts(five).map((item) => [item.status.label, item.count]), [['In progress', 2], ['Failed', 1], ['Done', 1], ['Stopped', 2], ['Unknown', 2]])
  assert.deepEqual(statusCounts(history().entries).map((item) => [item.status.label, item.count]), [['In progress', 1], ['Failed', 1], ['Done', 1]])
  const pressed = () => walk(panel.tree()).filter((node) => node.tag === 'button' && node.props.class === 'chip' && node.props['aria-pressed'] === 'true').map((node) => node.props['aria-label'])
  assert.deepEqual(pressed(), ['All, 3 workers'])

  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  await panel.press('Failed, 1 worker')
  assert.deepEqual(panel.rows(WORKERS), ['dsp_sample0003'])
  assert.deepEqual(pressed(), ['Failed, 1 worker'])
  assert.ok(panel.sees('1 of the latest 3 workers'))
  // The card of a row that is no longer listed closes with it.
  assert.ok(!panel.sees('The worker reported that it finished the task.'))

  // An open row that is still listed stays open.
  await panel.selectRows(WORKERS, ['dsp_sample0003'])
  await panel.press('Failed, 1 worker')
  assert.deepEqual(panel.rows(WORKERS), ['dsp_sample0001', 'dsp_sample0002', 'dsp_sample0003'])
  assert.ok(panel.sees(/could not finish the task/))
  await panel.press('Done, 1 worker')
  await panel.press('All, 3 workers')
  assert.deepEqual(pressed(), ['All, 3 workers'])
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Workers: one kind of result needs no filter, and a filter nothing matches shows everything', async () => {
  const done = history().entries.map((entry) => ({ ...entry, outcome: 'succeeded', route: null }))
  const panel = await open({ tab: 'history', requests: { 'compass.overview': ok(overview()), 'history.read': history({ entries: done }) } })
  assert.equal(panel.button(/^All, /), null)
  assert.equal(resultOf(panel.tree(), 'dsp_sample0003').word, 'Done')

  const mixed = await open({ tab: 'history', requests: { 'compass.overview': ok(overview()), 'history.read': history() } })
  mixed.app.filterWorkers('Stopped')
  await mixed.settle()
  assert.deepEqual(mixed.rows(WORKERS), ['dsp_sample0001', 'dsp_sample0002', 'dsp_sample0003'])
})

test('Workers: an empty history says so', async () => {
  const panel = await open({ tab: 'history', requests: { 'compass.overview': ok(overview()), 'history.read': history({ entries: [], more: false }) } })
  assert.deepEqual(panel.rows(WORKERS), [])
  assert.ok(panel.sees('Orca has not launched a worker yet.'))
})

test('Models: a dry run that reports a reservation is flagged', async () => {
  const panel = await open({ tab: 'models', requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok', { unexpectedReservation: true })) } })
  await panel.press(SIMULATOR)
  await panel.press('Run simulation')
  assert.ok(panel.titled('This dry run reported a reservation'))
})

test('Models: the ranking is OrcaCompass’s order for the chosen axis, with a search over it', async () => {
  const panel = await open({ tab: 'models' })
  assert.deepEqual(panel.inputs('models.read'), [{ axis: 'coding' }])
  assert.deepEqual(panel.rows(MODELS), ['sample-model-9', 'sample-model-7', 'sample-model-4', 'sample-model-1', 'sample-model-x'])
  assert.deepEqual(panel.cells(MODELS, 'sample-model-9'), ['sample-model-9sample-coder', 'Frontier', '91.5', ''])
  // Cost is drawn as bars: the count is the level and the name is its label, so colour is not the only cue.
  const costOf = (key: string): { label: unknown; lit: number } | string => {
    const cell = walk(panel.tree()).find((node) => node.tag === 'tr' && node.props['data-row'] === key)!.children.at(-1) as VNode
    const bars = walk(cell).find((node) => node.props.role === 'img')
    return bars ? { label: bars.props['aria-label'], lit: walk(bars).filter((node) => node.props.class === 'on').length } : textOf(cell)
  }
  assert.deepEqual(costOf('sample-model-9'), { label: 'Extra premium cost, 4 of 4', lit: 4 })
  assert.deepEqual(costOf('sample-model-7'), { label: 'Premium cost, 3 of 4', lit: 3 })
  assert.deepEqual(costOf('sample-model-4'), { label: 'Standard cost, 2 of 4', lit: 2 })
  assert.deepEqual(costOf('sample-model-1'), { label: 'Economy cost, 1 of 4', lit: 1 })
  assert.equal(costOf('sample-model-x'), '—')
  // A model without scores is listed where OrcaCompass put it, and never as a zero.
  assert.deepEqual(panel.cells(MODELS, 'sample-model-x'), ['sample-model-xsample-coder', 'Unranked', '—', '—'])
  assert.ok(panel.sees(/5 models, highest coding score first/))
  // The footer names the data in a few words; its source and licence are credited on an opened model.
  assert.ok(panel.sees(/Scored by OrcaCompass using public benchmarks from /))
  assert.ok(!panel.sees(/Benchmark data: /))
  await panel.selectRows(MODELS, ['sample-model-7'])
  assert.ok(panel.sees('Benchmark data: Sample Benchmarks (CC BY 4.0)'))
  await panel.selectRows(MODELS, [])

  // Another axis is another question to OrcaCompass, asked once; its order is shown as given.
  await panel.press('Agentic')
  assert.deepEqual(panel.inputs('models.read'), [{ axis: 'coding' }, { axis: 'agentic' }])
  assert.deepEqual(panel.rows(MODELS).slice(0, 2), ['sample-model-7', 'sample-model-9'])
  assert.deepEqual(panel.cells(MODELS, 'sample-model-7').slice(1, 3), ['Frontierpartial', '88.2'])
  await panel.press('Coding')
  await panel.press('Agentic')
  assert.equal(panel.inputs('models.read').length, 2)

  // Searching narrows the list in place: by model, by agent or by tier, and asks nothing.
  const type = (text: string) => panel.app.set({ modelQuery: text })
  type('example-agent')
  assert.deepEqual(panel.rows(MODELS), ['sample-model-7', 'sample-model-4', 'sample-model-1'])
  type('frontier sample-coder')
  assert.deepEqual(panel.rows(MODELS), ['sample-model-7', 'sample-model-9'])
  assert.ok(panel.sees(/2 of 5 models/))
  type('no-such-model')
  assert.deepEqual(panel.rows(MODELS), [])
  assert.ok(panel.sees('No model matches your search.'))
  assert.equal(panel.inputs('models.read').length, 2)
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Models: the score and cost headings reorder the list, and unknown values stay last', async () => {
  const panel = await open({ tab: 'models' })
  const asked = panel.names().length
  const sorted = (): Record<string, unknown> => Object.fromEntries(walk(panel.tree()).filter((node) => node.tag === 'th' && node.props['aria-sort'] !== undefined).map((node) => [textOf(node), node.props['aria-sort']]))
  // It opens in OrcaCompass's own order, and says which column that is.
  assert.deepEqual(panel.rows(MODELS), ['sample-model-9', 'sample-model-7', 'sample-model-4', 'sample-model-1', 'sample-model-x'])
  assert.deepEqual(sorted(), { Score: 'descending', Cost: 'none' })
  assert.ok(!panel.button('Sort by tier'), 'the tier follows from the score, so it has no order of its own')
  assert.ok(panel.sees(/5 models, highest coding score first\./))

  // Cost starts with the cheapest; pressed again it turns round. The model with no cost stays last both ways.
  await panel.press('Sort by cost')
  assert.deepEqual(panel.rows(MODELS), ['sample-model-1', 'sample-model-4', 'sample-model-7', 'sample-model-9', 'sample-model-x'])
  assert.deepEqual(sorted(), { Score: 'none', Cost: 'ascending' })
  assert.ok(panel.sees(/5 models, cheapest first\./))
  await panel.press('Sort by cost')
  assert.deepEqual(panel.rows(MODELS), ['sample-model-9', 'sample-model-7', 'sample-model-4', 'sample-model-1', 'sample-model-x'])
  assert.ok(panel.sees(/most expensive first\./))

  // The score heading goes back to strongest first, then weakest first.
  await panel.press('Sort by score')
  assert.deepEqual(panel.rows(MODELS), ['sample-model-9', 'sample-model-7', 'sample-model-4', 'sample-model-1', 'sample-model-x'])
  await panel.press('Sort by score')
  assert.deepEqual(panel.rows(MODELS), ['sample-model-1', 'sample-model-4', 'sample-model-7', 'sample-model-9', 'sample-model-x'])
  assert.ok(panel.sees(/lowest coding score first\./))

  // The order holds across a search and another axis, whose own scores it then uses.
  await panel.press('Sort by cost')
  panel.app.set({ modelQuery: 'sample-coder' })
  assert.deepEqual(panel.rows(MODELS), ['sample-model-7', 'sample-model-9', 'sample-model-x'])
  panel.app.set({ modelQuery: '' })
  await panel.press('Agentic')
  assert.deepEqual(sorted(), { Score: 'none', Cost: 'ascending' })
  await panel.press('Sort by score')
  // The agentic axis has its own scores: there sample-model-7 leads sample-model-9.
  assert.deepEqual(panel.rows(MODELS).slice(0, 4), ['sample-model-7', 'sample-model-9', 'sample-model-4', 'sample-model-1'])

  // Reordering is done on the page: it asks OrcaCompass nothing beyond the second axis.
  assert.deepEqual(panel.names().slice(asked), ['models.read'])
})

test('Models: an opened model shows all three axes, and unknown scores stay unknown', async () => {
  const panel = await open({ tab: 'models' })
  await panel.selectRows(MODELS, ['sample-model-4'])
  assert.ok(panel.sees(/Runs on example-agent · Advanced overall · standard cost/))
  assert.ok(panel.sees('74.3 · Advanced'))
  assert.ok(panel.sees('66 · Daily · estimated'))
  await panel.selectRows(MODELS, ['sample-model-x'])
  assert.ok(panel.sees(/Unranked/))
  assert.ok(panel.sees('No score reported'))
})

test('Models: a release without a ranking says so and asks for nothing', async () => {
  const panel = await open({ requests: { 'compass.capabilities': capabilities({ ranking: false }) } })
  await panel.press('Models')
  assert.ok(panel.sees(/has no model rankings/))
  assert.equal(panel.button('Coding'), null)
  assert.deepEqual(panel.inputs('models.read'), [])
  const failed = await open({ tab: 'models', requests: { 'models.read': { ok: false, error: { code: 'timeout', message: 'orcacompass ranking did not finish in time.' } } } })
  assert.ok(failed.sees(/did not finish in time/))
  assert.ok(failed.button('Try again'))
})

test('a Skill copy no update reaches is raised, with a request to hand to an agent', async () => {
  const older = globalCopy({ key: 'copy-old', version: null, status: 'unknown', statusText: 'Unknown version: this copy carries no reliable version stamp.', location: '~/.sample-agent/skills/orcacompass', folders: ['.sample-agent'], agents: [] })
  const state: InstallState = { ...staleProjectInstall(), skills: [globalCopy({ agents: [{ id: 'example-agent', name: 'Example Agent' }] }), older] }
  const panel = await open({ requests: { 'install.state': state } })

  // Raised on every tab: in the header, which leads to Setup, and on the Setup tab itself.
  const header = (): VNode => walk(panel.tree()).find((node) => node.tag === 'header')!
  assert.match(textOf(header()), /Skill copy out of sync/)
  assert.ok(!panel.sees(/Up to date|Everything is up to date/))
  assert.equal(walk(panel.tree()).find((node) => node.props['data-tab'] === 'setup')!.props['aria-label'], 'Setup, needs attention')
  const link = walk(header()).find((node) => node.tag === 'button' && /Skill copy out of sync/.test(textOf(node)))!
  ;(link.props.onclick as () => void)()
  await panel.settle()
  assert.equal(panel.app.state.tab, 'setup')

  // Setup says which folder, why it matters and what to ask for. It never claims the copy is unused.
  const note = panel.titled('A Skill copy is out of sync')!
  assert.match(textOf(note), /~\/\.sample-agent\/skills\/orcacompass/)
  assert.match(textOf(note), /An agent that reads this folder follows a different Skill than CLI 1\.2\.0 expects/)
  assert.match(textOf(note), /Ask your coding agent to fix it/)
  assert.ok(!panel.sees(/left over|Delete the folder yourself/))
  assert.ok(!panel.button('Update'))

  await panel.press('Copy request')
  assert.equal(panel.copied.length, 1)
  assert.equal(panel.copied[0], fixRequest(state, [older], true))
  assert.match(panel.copied[0]!, /^The OrcaCompass Skill copy at ~\/\.sample-agent\/skills\/orcacompass does not match the Skill bundled with the installed OrcaCompass CLI 1\.2\.0\./)
  assert.match(panel.copied[0]!, /reinstall the Skill for it:\norcacompass install --skill-only --global --yes --agent <agent id>\n/)
  assert.match(panel.copied[0]!, /Do not delete the folder without replacing it\.$/)
  assert.ok(panel.sees(/Copied\. Paste it into your coding agent’s chat\./))
  // Nothing was run or changed by asking.
  assert.ok(!panel.names().some((name) => name === 'install.plan' || name === 'install.run'))

  // The by-hand way: the same installer, for the agent the person picks.
  await panel.press('Reinstall for an agent here')
  assert.ok(panel.app.isOpen('install.details') && panel.app.isOpen('install.add'))
  assert.ok(panel.sees(/The Skill installer does not list this folder on its own/))
  // Only the copy the installer can reach gets a button; the stray one is explained instead.
  const fixes = walk(panel.tree()).filter((node) => node.tag === 'button' && /^(Reinstall|Update) the Skill in /.test(String(node.props['aria-label'])))
  assert.equal(fixes.length, 1)
  assert.equal(textOf(fixes[0]!), 'Reinstall')

  // A page refused the clipboard says so; the request stays on the page to select.
  const refused = await open({ tab: 'setup', clipboard: false, requests: { 'install.state': state } })
  await refused.press('Copy request')
  assert.ok(refused.sees(/Could not copy from here\. Select the text above and copy it\./))
  assert.ok(refused.sees('orcacompass install --skill-only --global --yes --agent <agent id>'))
  assert.equal(textOf(walk(refused.tree()).find((node) => typeof node.props.class === 'string' && node.props.class.includes('request'))!).replace(/\s+/g, ''), fixRequest(state, [older], true).replace(/\s+/g, ''))

  // Before the installer has been asked, the details say so instead of guessing who reads it.
  const unasked = await open({ tab: 'setup', requests: { 'install.state': { ...state, skills: [state.skills[0]!, { ...older, agents: null }] } } })
  await unasked.press('Reinstall for an agent here')
  assert.ok(unasked.sees(/Not checked yet\. Press “Show agents by copy”/))
  assert.ok(!unasked.sees(/does not list this folder/))

  // A healthy installation shows none of it.
  const healthy = await open({ tab: 'setup' })
  assert.ok(!healthy.titled(/Skill cop/) && !healthy.button('Copy request'))
  assert.equal(walk(healthy.tree()).find((node) => node.props['data-tab'] === 'setup')!.props['aria-label'], undefined)
})

test('the request names the right command per scope and does not overstate what is known', () => {
  const state = staleProjectInstall()
  const home = globalCopy({ key: 'a', status: 'modified', location: '~/.sample-agent/skills/orcacompass' })
  const inProject = { ...globalCopy({ key: 'b', status: 'unknown', location: 'sample-project/.sample-agent/skills/orcacompass' }), scope: 'project' as const }
  assert.match(fixRequest(state, [inProject], true), /from inside the project:\norcacompass install --skill-only --yes --agent <agent id>\n/)
  const both = fixRequest(state, [home, inProject], true)
  assert.match(both, /^The OrcaCompass Skill copies at .+ and .+ do not match/)
  assert.match(both, /For a copy in my home folder:\norcacompass install --skill-only --global --yes --agent <agent id>\nFor a copy inside a project, run from that project:\norcacompass install --skill-only --yes --agent <agent id>\n/)
  // An older CLI has no Skill-only install to name.
  assert.match(fixRequest(state, [home], false), /reinstall the Skill for it with the OrcaCompass installer\./)
  assert.ok(!/--skill-only/.test(fixRequest(state, [home], false)))
  // With nothing to compare against, it does not say the copy differs.
  const blind = unknownVersionInstall()
  assert.match(fixRequest(blind, blind.skills, true), /cannot be confirmed to match the Skill bundled with the installed OrcaCompass CLI\./)
})

test('a copy that cannot be compared is raised as needing a look, not as out of sync', async () => {
  const panel = await open({ tab: 'setup', requests: { 'install.state': unknownVersionInstall() } })
  assert.match(textOf(walk(panel.tree()).find((node) => node.tag === 'header')!), /Skill unverified/)
  const note = panel.titled('A Skill copy cannot be checked')!
  assert.match(textOf(note), /The panel cannot tell whether this copy matches the installed CLI/)
  assert.ok(panel.button('Copy request'))
})

test('every agent keeps its switch, with the reason it cannot take work beside it', async () => {
  const snapshot = settingsSnapshot()
  snapshot.agentRows.unshift(
    { id: 'absent', installed: false, enabledInOrca: 'yes', verdict: 'not used: not installed', models: null },
    { id: 'signed-out', installed: false, enabledInOrca: 'yes', verdict: 'not used: not signed in or unavailable: a synthetic reason', models: null },
    { id: 'skipped', installed: true, enabledInOrca: 'yes', verdict: 'not used: excluded by config', models: 1 }
  )
  snapshot.values.agents = { ...snapshot.values.agents, absent: true, 'signed-out': true, skipped: false }
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(snapshot) } })
  await panel.press(/^Which agents can take work\?/)
  const switches = (): VNode[] => walk(panel.tree()).filter((node) => node.tag === 'label' && typeof node.props.class === 'string' && node.props.class.includes('switch'))
  // Working agents first, then the Agents tab's order for the rest.
  assert.deepEqual(switches().map((node) => walk(node).filter((part) => part.tag === 'span' || part.tag === 'small').map((part) => textOf(part)).join(' | ')), ['skipped', 'example-agent', 'sample-coder', 'signed-out | Not signed in', 'absent | Not installed'])
  assert.ok(!panel.sees(/Not available:/))
  assert.ok(panel.sees(/an agent must be installed and signed in to take work/))
  assert.equal(panel.checked('signed-out'), true)
  assert.equal(panel.checked('skipped'), false)

  // An agent that is switched on but cannot run can still be switched off, and that is a change to save.
  await panel.toggle('signed-out')
  await panel.toggle('absent')
  assert.equal(panel.checked('signed-out'), false)
  assert.equal(panel.app.state.draft!.agents['signed-out'], false)
  assert.equal(panel.app.state.draft!.agents.absent, false)
  assert.ok(panel.app.settingsDirty())
  assert.ok(!panel.sees(/an agent must be installed and signed in to take work/))
})

test('Setup: one page holds what is installed and the settings, and a missing CLI shows no settings', async () => {
  const panel = await open({ tab: 'setup' })
  assert.ok(panel.sees(/Shared by all projects/))
  // Every settings section starts closed, with its answer on the row.
  assert.ok(panel.button('Which agents can take work? 2 of 2'))
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'label' && /\bswitch\b/.test(String(node.props.class))))
  assert.ok(panel.button(/^Is OrcaCompass installed correctly\?/))
  assert.equal(panel.inputs('settings.read').length, 1)
  const clean = await open({ requests: { 'install.state': cleanInstall() } })
  assert.equal(clean.app.state.tab, 'setup')
  assert.ok(clean.button('Install CLI'))
  assert.equal(clean.button(/^Which agents can take work\?/), null)
  assert.deepEqual(clean.inputs('settings.read'), [])
})

test('an answer read after the page’s last clock tick is shown as just read, not as due', async () => {
  const later = { ...overview(), fetchedAt: overview().fetchedAt + 20_000 }
  const panel = await open({ requests: { 'compass.overview': ok(later) } })
  assert.equal(panel.app.state.now, later.fetchedAt)
  assert.ok(panel.sees(/Read just now/))
  assert.ok(!panel.sees(/in a moment/))
})

test('the one Refresh reads the open tab again, and leaves unsaved settings alone', async () => {
  const panel = await open({ tab: 'overview', requests: { 'compass.overview': ok(overview()), 'settings.read': ok(settingsSnapshot()) } })
  const asked = (name: string) => panel.names().filter((item) => item === name).length
  assert.equal(asked('compass.overview'), 1)
  await panel.press('Refresh')
  assert.equal(asked('compass.overview'), 2)
  assert.equal(asked('settings.read'), 0)

  await panel.press('Setup')
  assert.equal(asked('settings.read'), 1)
  const installs = asked('install.state')
  await panel.press('Refresh')
  assert.equal(asked('settings.read'), 2)
  assert.equal(asked('install.state'), installs + 1)
  // With an unsaved draft a reload would drop it, so Refresh then reads only what is installed.
  await panel.press(/^Which agents can take work\?/)
  await panel.toggle('sample-coder')
  await panel.press('Refresh')
  assert.equal(asked('settings.read'), 2)
  assert.equal(asked('install.state'), installs + 2)
  assert.ok(panel.sees('1 change not applied yet'))
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('tabs load their data once, and remember which one is selected', async () => {
  const panel = await open({ requests: { 'compass.overview': ok(overview()), 'settings.read': ok(settingsSnapshot()) } })
  const asked = (name: string) => panel.names().filter((item) => item === name).length
  const selected = () => walk(panel.tree()).filter((node) => node.props.role === 'tab' && node.props['aria-selected'] === 'true').map((node) => textOf(node))
  assert.deepEqual(selected(), ['Workers'])
  assert.deepEqual(walk(panel.tree()).filter((node) => node.props.role === 'tab').map((node) => textOf(node)), ['Workers', 'Models', 'Agents', 'Setup'])
  await panel.press('Agents')
  await panel.press('Workers')
  await panel.press('Models')
  await panel.press('Workers')
  await panel.press('Models')
  await panel.press('Agents')
  assert.deepEqual(selected(), ['Agents'])
  assert.equal(asked('compass.overview'), 1, 'Agents and Workers share one status read')
  assert.equal(asked('history.read'), 1)
  assert.deepEqual(panel.inputs('models.read'), [{ axis: 'coding' }])
})

test('Settings: an edit is a draft; Discard drops it and Save sends it with the fingerprint', async () => {
  const saved = settingsSnapshot({ fingerprint: 'sample-fingerprint-2', values: { ...settingsSnapshot().values, agents: { 'example-agent': true, 'sample-coder': false } } })
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(settingsSnapshot()), 'settings.save': ok({ snapshot: saved, notes: ['Routing preferences saved.'] }) } })
  assert.ok(!panel.sees(/not applied yet/))
  await panel.press(/^Which agents can take work\?/)
  await panel.toggle('sample-coder')
  assert.ok(panel.sees('1 change not applied yet'))
  assert.ok(!panel.names().includes('settings.save'), 'editing saves nothing')
  await panel.press('Discard')
  assert.ok(!panel.sees(/not applied yet/))
  assert.equal(panel.checked('sample-coder'), true)

  await panel.toggle('sample-coder')
  await panel.press('Save')
  const [request] = panel.inputs('settings.save') as { draft: { agents: Record<string, boolean> }; fingerprint: string }[]
  assert.equal(request?.fingerprint, 'sample-fingerprint-1')
  assert.equal(request?.draft.agents['sample-coder'], false)
  assert.ok(panel.sees(/Saved and applied/))
  await panel.press('OK')
  assert.ok(!panel.sees(/Saved and applied/))
  assert.ok(!panel.sees(/not applied yet/))
})

test('Settings: a change made outside the panel shows up with no button pressed', async () => {
  // The settings file as an agent or a terminal command leaves it: sample-coder switched off.
  const outside = settingsSnapshot({ fingerprint: 'sample-fingerprint-2', values: { ...settingsSnapshot().values, agents: { 'example-agent': true, 'sample-coder': false } } })
  let onDisk = settingsSnapshot()
  const requests = { 'settings.read': () => ok(onDisk), 'settings.mark': () => ({ mark: onDisk.fingerprint }) }
  const panel = await open({ tab: 'setup', requests })
  const look = async (visible = true): Promise<void> => {
    await panel.app.watchSettings(visible)
    await panel.settle()
  }
  const reads = (): number => panel.inputs('settings.read').length

  // Nothing changed: the look costs one small request and reads nothing again.
  await look()
  assert.equal(reads(), 1)
  await panel.press(/^Which agents can take work\?/)
  assert.equal(panel.checked('sample-coder'), true)

  // A panel out of view does not look at all.
  onDisk = outside
  await look(false)
  assert.equal(panel.inputs('settings.mark').length, 1)

  // In view, the change is picked up on the next look, and the panel says why it moved.
  await look()
  assert.equal(reads(), 2)
  assert.equal(panel.checked('sample-coder'), false)
  assert.ok(panel.sees(/Updated to match a change made outside this panel/))
  assert.ok(!panel.sees(/not applied yet/))
  await look()
  assert.equal(reads(), 2, 'the same change is read once')
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Settings: an edit in progress is not thrown away by a change made outside', async () => {
  const outside = settingsSnapshot({ fingerprint: 'sample-fingerprint-2', values: { ...settingsSnapshot().values, preferRiskLimit: 70 } })
  let onDisk = settingsSnapshot()
  const panel = await open({ tab: 'setup', requests: { 'settings.read': () => ok(onDisk), 'settings.mark': () => ({ mark: onDisk.fingerprint }) } })
  await panel.press(/^Which agents can take work\?/)
  await panel.toggle('sample-coder')
  onDisk = outside
  await panel.app.watchSettings(true)
  await panel.settle()

  // The edit stays, nothing is read over it, and it cannot be saved on top of the newer file.
  assert.equal(panel.inputs('settings.read').length, 1)
  assert.equal(panel.checked('sample-coder'), false)
  assert.ok(panel.titled('The settings changed outside this panel'))
  assert.equal(panel.button('Save')!.props.disabled, true)
  await panel.app.watchSettings(true)
  assert.equal(panel.inputs('settings.read').length, 1)

  // The person chooses: the new settings are loaded and the edit is dropped.
  await panel.press('Load new settings')
  assert.equal(panel.inputs('settings.read').length, 2)
  assert.equal(panel.app.state.snapshot!.fingerprint, 'sample-fingerprint-2')
  assert.equal(panel.checked('sample-coder'), true)
  assert.ok(!panel.sees(/not applied yet/) && !panel.titled('The settings changed outside this panel'))
  assert.ok(!panel.names().includes('settings.save'))
})

test('Settings: the Agents tab follows a change made outside, and the panel’s own save is not one', async () => {
  let mark = 'sample-fingerprint-1'
  const saved = settingsSnapshot({ fingerprint: 'sample-fingerprint-2', values: { ...settingsSnapshot().values, agents: { 'example-agent': true, 'sample-coder': false } } })
  const panel = await open({ tab: 'overview', requests: { 'settings.mark': () => ({ mark }), 'settings.save': () => { mark = 'sample-fingerprint-2'; return ok({ snapshot: saved, notes: [] }) } } })
  const asked = (name: string): number => panel.names().filter((item) => item === name).length
  // Setup was never opened: the first look only remembers what the file was.
  await panel.app.watchSettings(true)
  await panel.settle()
  assert.equal(asked('compass.overview'), 1)
  mark = 'sample-fingerprint-outside'
  await panel.app.watchSettings(true)
  await panel.settle()
  assert.equal(asked('compass.overview'), 2, 'the status is read again where it shows')
  assert.equal(asked('settings.read'), 0, 'settings nobody opened are not read')

  // Saving from the panel changes the file too; that is not treated as someone else’s change.
  mark = 'sample-fingerprint-1'
  await panel.press('Setup')
  await panel.press(/^Which agents can take work\?/)
  await panel.toggle('sample-coder')
  await panel.press('Save')
  const reads = asked('settings.read')
  await panel.app.watchSettings(true)
  await panel.settle()
  assert.equal(asked('settings.read'), reads)
  assert.ok(!panel.sees(/Updated to match a change made outside/))
  assert.ok(!panel.titled('The settings changed outside this panel'))
})

test('Settings: an unsaved edit stays in view on every tab until it is saved or discarded', async () => {
  const panel = await open({ tab: 'setup' })
  const setupTab = () => walk(panel.tree()).find((node) => node.props.role === 'tab' && node.props['data-tab'] === 'setup')!
  const bar = () => walk(panel.tree()).find((node) => node.tag === 'footer')
  assert.equal(bar(), undefined)
  assert.equal(setupTab().props['aria-label'], undefined)

  await panel.press(/^Which agents can take work\?/)

  await panel.toggle('sample-coder')
  assert.match(textOf(bar()!), /1 change not applied yet/)
  assert.equal(setupTab().props['aria-label'], 'Setup, changes not applied yet')
  // Folded by default: one line with the only Save and Discard. It opens to show what changed.
  assert.ok(!panel.sees(/used → not used/))
  await panel.press(/1 change not applied yet/)
  assert.ok(panel.sees(/used → not used/))

  // Leaving Setup does not hide it, and it can be saved or dropped from anywhere.
  for (const tab of ['Agents', 'Models', 'Workers']) {
    await panel.press(tab)
    assert.match(textOf(bar()!), /1 change not applied yet/, tab)
    assert.ok(panel.button('Save') && panel.button('Discard'), tab)
  }
  assert.deepEqual(panel.inputs('settings.save'), [])
  await panel.press('Discard')
  assert.equal(bar(), undefined)
  assert.equal(setupTab().props['aria-label'], undefined)
  assert.deepEqual(panel.inputs('settings.save'), [])
})

test('Settings: Preview effect asks OrcaCompass and changes nothing', async () => {
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(settingsSnapshot()), 'settings.preview': ok(settingsPreview()) } })
  await panel.press(/^Which agents can take work\?/)
  await panel.toggle('sample-coder')
  // What changed, and its preview, open from the bar that holds Save.
  await panel.press(/change not applied yet/)
  await panel.press('Preview effect')
  assert.equal(panel.inputs('settings.preview').length, 1)
  assert.ok(!panel.names().includes('settings.save'))
  assert.ok(panel.sees('1 change not applied yet'))
})

test('Setup: the installation row answers whether OrcaCompass is installed correctly', async () => {
  const verdict = (state: InstallState) => [installVerdict(state).text, installVerdict(state).tone]
  assert.deepEqual(verdict(healthyInstall()), ['Yes', 'good'])
  assert.deepEqual(verdict(cleanInstall()), ['Not installed', 'quiet'])
  assert.deepEqual(verdict(conflictInstall()), ['Problem', 'caution'])
  assert.deepEqual(verdict(staleCliInstall()), ['Outdated', 'caution'])
  assert.deepEqual(verdict(staleProjectInstall()), ['Outdated', 'caution'])
  assert.deepEqual(verdict({ ...healthyInstall(), skills: [] }), ['No Skill', 'caution'])
  // A copy no update reaches is not a clean bill of health, even when the rest is current.
  const stray = globalCopy({ key: 'copy-old', version: null, status: 'unknown', location: '~/.sample-agent/skills/orcacompass', folders: ['.sample-agent'], agents: [] })
  assert.deepEqual(verdict({ ...healthyInstall(), skills: [globalCopy(), stray] }), ['Needs review', 'caution'])

  // The row is a question, and its answer is on it before it is opened.
  const panel = await open({ tab: 'setup' })
  assert.ok(panel.button('Is OrcaCompass installed correctly? Yes'))
  assert.equal(panel.button(/^What is installed/), null)
})

test('Settings: checking for releases is a switch, and unattended updates are never turned on here', async () => {
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(settingsSnapshot()) } })
  // The title asks the question and already gives the answer.
  assert.equal(panel.button('Advanced settings'), null)
  await panel.press('Check for new releases? Daily')
  // Two choices are a switch, not a list to open.
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'select' && walk(node).some((option) => /once a day|Never/.test(textOf(option)))))
  assert.equal(panel.checked('Check about once a day'), true)
  assert.ok(panel.sees(/It installs nothing by itself/))
  assert.ok(panel.sees('orcacompass auto-update enable'))
  // The switch comes straight after the question; what it does is written under it, not before it.
  const body = walk(panel.tree()).find((node) => node.tag === 'div' && /disclosure-body/.test(String(node.props?.class ?? '')) && /Check about once a day/.test(textOf(node)))
  assert.ok(body)
  const first = walk(body).find((node) => node.tag === 'label' || node.tag === 'p')
  assert.equal(first?.tag, 'label')
  const toggle = walk(body).find((node) => node.tag === 'input')
  const detail = walk(body).find((node) => node.tag === 'p' && /installs nothing/.test(textOf(node)))
  assert.ok(detail?.props?.id)
  assert.equal(toggle?.props?.['aria-describedby'], detail.props.id)
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'label' && /unattended/.test(textOf(node))))

  await panel.toggle('Check about once a day')
  assert.equal(panel.app.state.draft?.updateMode, 'off')
  assert.ok(panel.button('Check for new releases? Off'))
  assert.ok(panel.sees('The CLI does not look for new releases.'))
  assert.ok(panel.sees('1 change not applied yet'))
  await panel.toggle('Check about once a day')
  assert.equal(panel.app.state.draft?.updateMode, 'notify')
  assert.ok(!panel.sees(/not applied yet$/))
})

test('Settings: unattended updates that are on can be switched off, and back before saving', async () => {
  const saved = settingsSnapshot()
  saved.values.updateMode = 'auto'
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(saved) } })
  await panel.press('Check for new releases? Auto-install')
  assert.equal(panel.checked('Check about once a day'), true)
  assert.equal(panel.checked('Install new releases unattended'), true)
  assert.ok(panel.sees(/A new release installs by itself/))
  // The terminal command turns them on; there is nothing to turn on while they already are.
  assert.ok(!panel.sees('orcacompass auto-update enable'))

  await panel.toggle('Install new releases unattended')
  assert.equal(panel.app.state.draft?.updateMode, 'notify')
  assert.equal(panel.checked('Check about once a day'), true)
  // Before saving, the saved state can be put back.
  await panel.toggle('Install new releases unattended')
  assert.equal(panel.app.state.draft?.updateMode, 'auto')

  // No checks means nothing to install: the second switch goes off with the first and cannot be pressed.
  await panel.toggle('Check about once a day')
  assert.equal(panel.app.state.draft?.updateMode, 'off')
  assert.equal(panel.checked('Install new releases unattended'), false)
  await assert.rejects(panel.toggle('Install new releases unattended'))
  await panel.toggle('Check about once a day')
  assert.equal(panel.app.state.draft?.updateMode, 'auto')
  assert.ok(!panel.names().includes('settings.save'))
})

test('Settings: a billed route cannot be saved before it is acknowledged', async () => {
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(settingsSnapshot()), 'settings.save': ok({ snapshot: settingsSnapshot(), notes: [] }) } })
  await panel.press('Use accounts with unknown usage? No')
  // The explanation names the kind of account it means.
  assert.ok(panel.sees(/for example a pay-as-you-go account/))
  await panel.toggle('Allow accounts without quota data')
  assert.ok(panel.button('Use accounts with unknown usage? Yes'))
  // The answer is a pill at the end of the title, not text in brackets, and Yes is flagged as costly.
  const pill = (title: string) => {
    const toggle = walk(panel.tree()).find((node) => node.tag === 'button' && /disclosure-toggle/.test(String(node.props.class)) && walk(node).some((part) => part.props.class === 'disclosure-title' && textOf(part) === title))!
    const value = walk(toggle).find((part) => /disclosure-value/.test(String(part.props.class)))!
    return [textOf(value), /value-(\w+)/.exec(String(value.props.class))![1]]
  }
  assert.deepEqual(pill('Use accounts with unknown usage?'), ['Yes', 'caution'])
  assert.deepEqual(pill('Check for new releases?'), ['Daily', 'set'])
  assert.deepEqual(pill('Which models are blocked?'), [String(settingsSnapshot().values.banModels.length), 'set'])
  assert.ok(!walk(panel.tree()).some((node) => /disclosure-title/.test(String(node.props.class)) && /\(/.test(textOf(node))))
  assert.ok(panel.titled('This can lead to billed usage'))
  await assert.rejects(panel.press('Save'))
  assert.ok(!panel.names().includes('settings.save'), 'Save is not available before the acknowledgement')
  await panel.toggle(/may be charged per use/)
  await panel.press('Save')
  assert.ok(panel.names().includes('settings.save'))
})

test('Settings: a change made outside the panel is reported and the draft is kept', async () => {
  const panel = await open({
    tab: 'setup',
    requests: {
      'settings.read': ok(settingsSnapshot()),
      'settings.save': { ok: false as const, error: { code: 'changed_externally' as const, message: 'The settings changed outside this panel since you started editing. Nothing was saved.' } }
    }
  })
  await panel.press(/^Which agents can take work\?/)
  await panel.toggle('sample-coder')
  await panel.press('Save')
  assert.ok(panel.sees(/changed outside this panel/))
  assert.ok(panel.sees('1 change not applied yet'), 'the draft is still there')
  assert.ok(panel.button('Reload'))
})

test('Settings: Reset asks first and only proposes a draft', async () => {
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(settingsSnapshot()) } })
  await panel.press('Reset routing preferences…')
  assert.ok(panel.titled('Reset routing preferences?'))
  assert.ok(!panel.sees(/not applied yet/))
  await panel.press('Reset')
  assert.ok(panel.sees(/changes not applied yet/))
  assert.ok(!panel.names().includes('settings.save'))
})

test('a worker that does not answer leaves a readable error and a way to retry', async () => {
  const panel = await open({
    requests: {
      'install.state': () => {
        throw Object.assign(new Error('worker unavailable (synthetic)'), { code: 'unavailable' })
      }
    }
  })
  assert.ok(panel.titled('Could not read what is installed'))
  assert.ok(panel.button('Try again'))
})

test('Install summarizes each scope without a table and hides locations until its details are opened', async () => {
  const current = { ...staleProjectInstall(), skills: [globalCopy()] }
  const panel = await open({ tab: 'setup', requests: { 'install.state': current } })
  assert.ok(panel.sees('Everything is up to date.'))
  assert.ok(panel.sees('sample-project'))
  // A name and its value are two cells of one list now, with no space between them in the text.
  assert.ok(panel.sees(/Skill\s*All projects/))
  assert.ok(!panel.sees(/node_modules/))
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'table'))
  await panel.press(/^Is OrcaCompass installed correctly\?/)
  assert.ok(panel.sees(/node_modules/))
  // The two parts are named and explained before their facts.
  assert.ok(panel.sees(/OrcaCompass has two parts/))
  assert.ok(panel.sees('Command-line tool (CLI)'))
  assert.ok(panel.sees('Skill for every project'))
  assert.ok(panel.sees('Also on this computer'))
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'label' && /^Skill · /.test(textOf(node))))
  assert.ok(panel.button(/^(Show agents by copy|Refresh agent names)$/))
  assert.ok(panel.button('Install the Skill for another agent'))
  // Two places to install to are two buttons, not a list.
  await panel.press('Install the Skill for another agent')
  const places = walk(panel.tree()).filter((node) => node.props.role === 'radio' && /segment/.test(String(node.props.class)) && /project/.test(textOf(node))).map((node) => [textOf(node), node.props['aria-checked']])
  assert.deepEqual(places, [['Every project', 'true'], ['Only sample-project', 'false']])
  await panel.press('Only sample-project')
  assert.equal(panel.app.state.newScope, 'project')
  const computer = await open({ tab: 'setup', requests: { 'install.state': { ...current, skills: [], knownAgents: null, workspace: { key: 'none', name: null, location: 'none', note: null } } } })
  assert.ok(computer.sees('This computer only'))
  assert.ok(computer.sees(/Skill\s*Not installed/))
  assert.ok(computer.button('List my agents'))
  const project = await open({ tab: 'setup', requests: { 'install.state': staleProjectInstall() } })
  assert.ok(project.sees(/project’s Skill is outdated/))
  assert.ok(project.button('Update'))
})

test('the header offers one confirmed update for both CLI and project Skill, from any tab', async () => {
  const state = { ...staleCliInstall(), skills: staleProjectInstall().skills }
  const steps = [cliStep({ command: 'npm install -g orcacompass@1.3.0', targetVersion: '1.3.0' }), skillStep({ targetVersion: '1.3.0' })]
  const panel = await open({ tab: 'history', requests: { 'install.state': state, 'install.plan': ok(plan(steps)) } })
  const header = walk(panel.tree()).find((node) => node.tag === 'header')!
  assert.match(textOf(header), /CLI and Skill 1\.2\.0 → 1\.3\.0/)
  assert.ok(!panel.button('Check for updates'))
  await panel.press('Update')
  assert.equal(panel.app.state.tab, 'setup')
  // The copy that matches today's CLI is updated with it, not left one release behind.
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: true, copies: [{ key: GLOBAL_COPY_KEY, agentIds: [] }, { key: PROJECT_COPY_KEY, agentIds: [] }], install: null }])
  assert.ok(panel.sees(/Confirm these 2 steps/))
  assert.ok(panel.sees('npm install -g orcacompass@1.3.0'))
  assert.ok(panel.sees(/This project only · target 1\.3\.0/))
  await panel.press('Cancel')
  assert.deepEqual(panel.inputs('install.run'), [])
})

test('a cached newer CLI from status is compared with disk and shown in the header', async () => {
  let reads = 0
  const panel = await open({ requests: {
    'install.state': () => reads++ === 0 ? healthyInstall() : staleCliInstall(),
    'compass.overview': ok({ ...overview(), update: staleCliInstall().update })
  } })
  assert.ok(panel.sees('CLI and Skill 1.2.0 → 1.3.0'))
  assert.ok(panel.button('Update'))
  assert.deepEqual(panel.inputs('install.check'), [])
})

test('routing agents follow bucket order, then the unavailable ones from nearest to working to not installed', async () => {
  const data = overview()
  const first = data.agents[0]!
  data.agents.unshift(
    { ...first, id: 'disabled', skipped: 'excluded by config' },
    { ...first, id: 'absent', installed: false },
    { ...first, id: 'off', enabledInOrca: 'no' },
    { ...first, id: 'signed-out', skipped: 'not signed in or unavailable' },
    { ...first, id: 'other', skipped: 'not used: a synthetic reason' }
  )
  data.priority.unshift('off')
  const panel = await open({ tab: 'overview', requests: { 'compass.overview': ok(data) } })
  assert.deepEqual(panel.rows('Agents and usage'), ['sample-coder', 'example-agent', 'sample-reviewer', 'sample-planner', 'signed-out', 'disabled', 'off', 'other', 'absent'])
  assert.deepEqual(['signed-out', 'disabled', 'off', 'absent'].map((key) => panel.cells('Agents and usage', key)[1]), ['Not signed in', 'Off in settings', 'Off in Orca', 'Not installed'])
  assert.equal(walk(panel.tree()).filter((node) => node.props.class === 'row-off').length, 5)
  const fallback = await open({ tab: 'overview', requests: { 'compass.overview': ok({ ...data, priority: [] }) } })
  assert.ok(fallback.sees(/Priority unavailable/))
  assert.equal(fallback.rows('Agents and usage')[0], 'example-agent')
})

test('automatic status reads wait five minutes, require a visible status tab and never overlap', async () => {
  const late = deferred<ReturnType<typeof overview>>()
  let reads = 0
  const panel = await open({ tab: 'overview', requests: {
    'compass.overview': async () => ok(++reads === 2 ? await late.promise : overview()),
    'settings.read': ok(settingsSnapshot())
  } })
  const due = panel.app.state.now + STATUS_INTERVAL
  assert.equal(STATUS_INTERVAL, 300_000)
  panel.app.tick(due - 1, true)
  panel.app.tick(due, false)
  await panel.press('Setup')
  panel.app.tick(due, true)
  // Nothing on the Models tab moves with usage: the simulator asks only when it is told to.
  await panel.press('Models')
  panel.app.tick(due, true)
  await panel.press(SIMULATOR)
  panel.app.tick(due, true)
  assert.equal(reads, 1)
  await panel.press('Agents')
  panel.app.tick(due, true)
  panel.app.tick(due + STATUS_INTERVAL, true)
  assert.equal(reads, 2)
  late.resolve(overview())
  await panel.settle()
  // The worker list belongs to its own tab, which was never opened here.
  assert.equal(panel.inputs('history.read').length, 0)
  await panel.press('Agents')
  panel.app.tick(due + 2 * STATUS_INTERVAL, true)
  await panel.settle()
  assert.equal(reads, 3)
  assert.ok(panel.sees(/Read /))
  assert.ok(!panel.names().some((name) => MUTATING.includes(name)))
})

test('automatic refresh also waits for a worker detail request', async () => {
  const late = deferred<ReturnType<typeof workerDetail>>()
  const panel = await open({ tab: 'history', requests: { 'history.detail': async () => ok(await late.promise) } })
  panel.app.focusWorker('dsp_sample0002')
  panel.app.tick(panel.app.state.now + STATUS_INTERVAL, true)
  assert.equal(panel.inputs('compass.overview').length, 1)
  assert.equal(panel.inputs('history.read').length, 1)
  late.resolve(workerDetail())
  await panel.settle()
})

test('Workers: the list reads itself again while a worker is in progress, and patiently once all have ended', async () => {
  let at = 0
  let reads = 0
  // The third read finds the running worker ended: only Done and Failed are left.
  const answer = () => {
    const data = ++reads < 3 ? history() : history({ entries: history().entries.slice(1) })
    return at ? { ...data, fetchedAt: at } : data
  }
  const panel = await open({ tab: 'history', requests: { 'compass.overview': ok(overview()), 'history.read': answer, 'history.detail': ok(workerDetail()) } })
  const start = panel.app.state.now
  const tick = async (now: number, visible = true) => {
    at = now
    panel.app.tick(now, visible)
    await panel.settle()
  }
  assert.equal(resultOf(panel.tree(), 'dsp_sample0001').word, 'In progress')
  assert.ok(WORKERS_INTERVAL <= 30_000, 'a 30-second clock tick finds the list due')

  // Not before it is due, and never for a panel that is not in view.
  await tick(start + WORKERS_INTERVAL - 1)
  await tick(start + 30_000, false)
  assert.equal(reads, 1)
  // An open card stays open across the read, and its detail is not asked again.
  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  await tick(start + 30_000)
  assert.equal(reads, 2)
  assert.ok(panel.sees('The worker reported that it finished the task.'))
  assert.equal(panel.inputs('history.detail').length, 1)
  // The status is not read with it until its own five minutes are up.
  assert.equal(panel.inputs('compass.overview').length, 1)

  await tick(start + 60_000)
  assert.equal(reads, 3)
  assert.deepEqual(panel.rows(WORKERS), ['dsp_sample0002', 'dsp_sample0003'])
  // With nothing in progress the list waits as long as the status does, and then both are read.
  await tick(start + 60_000 + WORKERS_INTERVAL + 30_000)
  assert.equal(reads, 3)
  await tick(start + 60_000 + STATUS_INTERVAL)
  assert.equal(reads, 4)
  assert.equal(panel.inputs('compass.overview').length, 2)

  // Another tab reads no workers.
  await panel.press('Setup')
  await tick(start + 60_000 + 3 * STATUS_INTERVAL)
  assert.equal(reads, 4)
  assert.ok(!panel.names().some((name) => MUTATING.includes(name)))
})

test('a late change to disabled checks asks again and only sends consent on Check once', async () => {
  let reads = 0
  const panel = await open({ requests: {
    'install.state': () => reads++ ? checksOffInstall() : healthyInstall(),
    'install.check': (input: unknown) => (input as { confirmed: boolean }).confirmed ? ok(updateInfo()) : { confirm: true }
  } })
  await panel.press('Check for updates')
  assert.ok(panel.titled('Update checks are off'))
  await panel.press('Check once')
  assert.deepEqual(panel.inputs('install.check'), [{ confirmed: false }, { confirmed: true }])
})

test('unsupported commands stay hidden and older releases can still show status', async () => {
  const panel = await open({ requests: {
    'install.state': staleProjectInstall(),
    'compass.capabilities': capabilities({ routeDryRun: false, routeNeeds: false, skillOnlyInstall: false })
  } })
  assert.ok(!panel.button('Update'))
  await panel.press('Setup')
  await panel.press(/^Is OrcaCompass installed correctly\?/)
  assert.ok(panel.sees(/does not support installing individual Skills/))
  assert.ok(!panel.button('Install the Skill for another agent'))
  await panel.press('Models')
  await panel.press(SIMULATOR)
  assert.ok(panel.sees(/does not support dry runs/))
  assert.equal(panel.button('Run simulation'), null)
  panel.app.simulate()
  await panel.settle()
  assert.deepEqual(panel.inputs('route.preview'), [])
})

test('Settings exposes favorites and blocked models as separate editable questions', async () => {
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(settingsSnapshot()) } })
  assert.ok(!panel.sees('Best model'))
  await panel.press(/^Which model should each tier prefer\?/)
  // One list per tier: automatic, or one model on one agent. No second list, and no "best model".
  const lists = () => walk(panel.tree()).filter((node) => node.tag === 'label' && /field-inline/.test(String(node.props.class)))
  const offered = (tier: string) => walk(lists().find((node) => textOf(walk(node).find((part) => part.props.class === 'field-label')!) === tier)!).filter((node) => node.tag === 'option').map((node) => textOf(node))
  assert.deepEqual(lists().map((node) => textOf(walk(node).find((part) => part.props.class === 'field-label')!)), ['Light', 'Daily', 'Advanced', 'Frontier'])
  assert.deepEqual(offered('Advanced'), ['Automatic', 'example-agent · sample-model-3'])
  assert.deepEqual(offered('Frontier'), ['Automatic'])
  // Daily holds the one preference already set, an agent alone, beside the routes on offer.
  assert.deepEqual(offered('Daily'), ['Automatic', 'example-agent · sample-model-1', 'example-agent · any model', 'sample-coder · sample-model-2'])
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'option' && /best model/i.test(textOf(node))))
  assert.equal(walk(panel.tree()).filter((node) => node.tag === 'option' && /any model/.test(textOf(node))).length, 1)
  await panel.choose('Daily', 'sample-coder\nsample-model-2')
  assert.deepEqual(panel.app.state.draft?.pins.daily, { agent: 'sample-coder', model: 'sample-model-2' })
  await panel.press(/Which models are blocked/)
  await panel.toggle('sample-family-a')
  assert.ok(panel.sees('2 changes not applied yet'))
  assert.equal(panel.app.state.draft?.pins.daily?.agent, 'sample-coder')
  assert.ok(panel.app.state.draft?.banModels.includes('sample-family-a'))
  assert.deepEqual(panel.inputs('settings.save'), [])
})

test('Settings keeps a preference it does not offer: an agent alone, or a model no longer listed', async () => {
  const snapshot = settingsSnapshot()
  snapshot.values.pins = { ...snapshot.values.pins, daily: { agent: 'sample-coder', model: null }, frontier: { agent: 'example-agent', model: 'sample-model-retired' } }
  const panel = await open({ tab: 'setup', requests: { 'settings.read': ok(snapshot) } })
  await panel.press(/^Which model should each tier prefer\?/)
  const list = (tier: string) => walk(panel.tree()).find((node) => node.tag === 'label' && /field-inline/.test(String(node.props.class)) && textOf(walk(node).find((part) => part.props.class === 'field-label')!) === tier)!
  const shown = (tier: string) => {
    const select = walk(list(tier)).find((node) => node.tag === 'select')!
    return textOf(walk(select).find((node) => node.tag === 'option' && node.props.value === select.props.value)!)
  }
  // Set outside the panel: shown as it stands, and nothing is pending.
  assert.equal(shown('Daily'), 'sample-coder · any model')
  assert.equal(shown('Frontier'), 'example-agent · sample-model-retired')
  assert.ok(!panel.sees(/not applied yet/))
  // Moving off it is a change like any other, and the entry goes with it.
  await panel.choose('Daily', 'sample-coder\nsample-model-2')
  assert.equal(shown('Daily'), 'sample-coder · sample-model-2')
  assert.ok(!walk(list('Daily')).some((node) => node.tag === 'option' && /any model/.test(textOf(node))))
  assert.ok(panel.sees('1 change not applied yet'))
})

test('Setup: a single model is blocked by picking it from OrcaCompass’s list, never by typing', async () => {
  const panel = await open({ tab: 'setup' })
  assert.deepEqual(panel.inputs('models.read'), [])
  await panel.press(/Which models are blocked/)
  // The list is the ranking's, read once when the section opens.
  assert.deepEqual(panel.inputs('models.read'), [{ axis: 'coding' }])
  assert.ok(!walk(panel.tree()).some((node) => node.tag === 'input' && node.props.type === 'text'), 'no free text to mistype')
  const offered = () => walk(panel.tree()).filter((node) => node.tag === 'option' && /^sample-model/.test(String(node.props.value))).map((node) => node.props.value)
  assert.deepEqual(offered(), [...offered()].sort(), 'in alphabetical order, so a model is easy to find')
  for (const id of ['sample-model-1', 'sample-model-7', 'sample-model-9', 'sample-model-x']) assert.ok(offered().includes(id), id)
  assert.ok(offered().includes('sample-model-4'))
  assert.equal(panel.button('Block')?.props.disabled, true)

  await panel.choose('Block one model', 'sample-model-4')
  await panel.press('Block')
  assert.ok(panel.app.state.draft?.banModels.includes('sample-model-4'))
  assert.ok(panel.checked('sample-model-4'), 'it is listed as blocked, and can be unticked')
  assert.ok(!offered().includes('sample-model-4'))
  assert.ok(panel.sees('1 change not applied yet'))
  // A value that is not on the list is never added, whatever reaches the control.
  await panel.choose('Block one model', 'not-a-listed-model')
  assert.equal(panel.button('Block')?.props.disabled, true)
  assert.deepEqual(panel.inputs('settings.save'), [])
  assert.equal(panel.inputs('models.read').length, 1)
})

test('every state draws: each fixture profile on each tab', async () => {
  const installs = { clean: cleanInstall(), noNode: noNodeInstall(), healthy: healthyInstall(), staleProject: staleProjectInstall(), staleCli: staleCliInstall(), conflict: conflictInstall(), remote: remoteInstall() }
  for (const [name, install] of Object.entries(installs)) {
    for (const tab of ['overview', 'models', 'history', 'setup']) {
      const panel = await open({ tab, requests: { 'install.state': install, 'compass.overview': ok(overview()), 'settings.read': ok(settingsSnapshot()) } })
      const drawn = walk(panel.tree())
      assert.ok(drawn.length > 10, `${name} on ${tab} draws`)
      // No element may carry a prop the page cannot take: a function that is not a handler.
      for (const node of drawn) for (const [prop, value] of Object.entries(node.props)) assert.ok(typeof value !== 'function' || prop.startsWith('on'), `${node.tag}.${prop} in ${name}/${tab}`)
    }
  }
})

// The page side: src/frame/dom.ts against a small stand-in document, enough to check that a
// second draw changes what differs and leaves the rest of the page as it was.
class FakeNode {
  nodeType = 1
  nodeValue: string | null = null
  localName = ''
  namespaceURI: string | null = null
  childNodes: FakeNode[] = []
  attributes: Record<string, string> = {}
  appendChild(node: FakeNode): void {
    this.childNodes.push(node)
  }
  replaceChild(next: FakeNode, old: FakeNode): void {
    this.childNodes[this.childNodes.indexOf(old)] = next
  }
  removeChild(node: FakeNode): void {
    this.childNodes.splice(this.childNodes.indexOf(node), 1)
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value
  }
  removeAttribute(name: string): void {
    delete this.attributes[name]
  }
}

function fakeDocument(): { root: FakeNode; restore(): void } {
  const scope = globalThis as unknown as Record<string, unknown>
  const before = { document: scope.document, Node: scope.Node }
  const make = (tag: string, namespace: string | null): FakeNode => {
    const node = new FakeNode()
    node.localName = tag
    node.namespaceURI = namespace
    // An input has live `value` and `checked`, as in a browser.
    if (tag === 'input') Object.assign(node, { value: '', checked: false, disabled: false })
    return node
  }
  scope.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 }
  scope.document = {
    createElement: (tag: string) => make(tag, null),
    createElementNS: (namespace: string, tag: string) => make(tag, namespace),
    createTextNode: (text: string) => Object.assign(new FakeNode(), { nodeType: 3, nodeValue: text })
  }
  return {
    root: make('div', null),
    restore: () => {
      scope.document = before.document
      scope.Node = before.Node
    }
  }
}

test('drawing again changes only what differs, and keeps the elements it can', async () => {
  const page = fakeDocument()
  try {
    const node = (tag: string, props: Record<string, unknown>, ...children: (VNode | string)[]): VNode => ({ tag, props, children })
    let pressed = 0
    const first = node('div', { class: 'a', title: 'x' }, node('input', { type: 'text', value: 'abc' }), node('button', { onclick: () => (pressed += 1) }, 'Go'), 'tail')
    patch(page.root as unknown as Element, [first])
    const div = page.root.childNodes[0]!
    const [input, button] = div.childNodes as [FakeNode & { value: string }, FakeNode & { onclick: () => void }]
    assert.equal(div.attributes.class, 'a')
    assert.equal(input.value, 'abc')
    button.onclick()
    assert.equal(pressed, 1)

    const second = node('div', { class: 'b' }, node('input', { type: 'text', value: 'abcd' }), node('p', {}, 'Done'))
    patch(page.root as unknown as Element, [second])
    assert.equal(page.root.childNodes[0], div, 'the same element is kept')
    assert.equal(div.attributes.class, 'b')
    assert.ok(!('title' in div.attributes), 'an attribute that is gone is removed')
    assert.equal(div.childNodes[0], input, 'the field being typed in is the same element')
    assert.equal(input.value, 'abcd')
    assert.equal(div.childNodes[1]!.localName, 'p', 'a different tag replaces the element')
    assert.equal(div.childNodes.length, 2, 'what is no longer drawn is removed')

    // A different key means a different thing in the same place: it is drawn fresh.
    patch(page.root as unknown as Element, [node('div', { class: 'b', key: 'other' })])
    assert.notEqual(page.root.childNodes[0], div)

    const icon = node('svg', { viewBox: '0 0 1 1' }, node('path', { d: 'M0 0' }))
    patch(page.root as unknown as Element, [icon])
    assert.equal(page.root.childNodes[0]!.namespaceURI, 'http://www.w3.org/2000/svg')
    assert.equal(page.root.childNodes[0]!.childNodes[0]!.namespaceURI, 'http://www.w3.org/2000/svg')
  } finally {
    page.restore()
  }
})
