// Panel tests: the real panel on a stand-in host whose worker answers are synthetic fixtures.
// They check what the panel asks the worker for, and that nothing changes without a confirmation.
import { assert, test, type TestPanel } from 'orca/testing'
import { read } from 'orca'
import { deferred, open, sees, workspaceContext } from './fixtures/panel-harness.ts'
import {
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
  settingsSnapshot,
  skillStep,
  staleCliInstall,
  staleProjectInstall,
  TWO_STEPS,
  updateInfo,
  workerDetail,
  workerEntry,
  WORKSPACE_A,
  WORKSPACE_B
} from './fixtures/views.ts'
import type { InstallState } from './shared/types.ts'
import { installState, loadInstall, switchWorkspace } from './ui/state.ts'

const COMPONENTS = { type: 'Table', label: 'Installed components' }
const button = (text: string | RegExp) => ({ type: 'Button', text })
const ok = <T,>(value: T) => ({ ok: true as const, value })
/** A Callout's title is its label, not its text. */
const titled = (panel: TestPanel, title: string | RegExp) => panel.find({ type: 'Callout', label: title }) !== null
const MUTATING = ['install.check', 'install.plan', 'install.run', 'install.retry', 'install.cancel', 'settings.save']

function clean(panel: TestPanel): void {
  assert.deepEqual(panel.errors, [], 'the panel reported an error')
  assert.deepEqual(panel.warnings, [], 'Orca would drop a prop or component')
  assert.deepEqual(panel.refusals, [], 'the host refused a call')
}

test('opening the panel only reads: no check, plan, run or save', async () => {
  const { panel, names, inputs } = await open()
  assert.deepEqual(names().sort(), ['compass.capabilities', 'install.state'])
  assert.deepEqual(inputs('install.state'), [{ inventory: false }])
  assert.equal(names().filter((name) => MUTATING.includes(name)).length, 0)
  assert.deepEqual(panel.rowsOf(COMPONENTS), ['cli', `copy|${GLOBAL_COPY_KEY}`])
  clean(panel)
  await panel.unmount()
})

test('clean profile: install is a plan first, and Cancel runs nothing', async () => {
  const { panel, names, inputs } = await open({
    requests: { 'install.state': cleanInstall(), 'install.plan': ok(plan([cliStep()])) }
  })
  assert.ok(sees(panel, 'Not installed'))
  await panel.press(button('Install CLI'))
  assert.deepEqual(inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: true, copies: [], install: null }])
  assert.ok(sees(panel, 'npm install -g orcacompass@latest'), 'the exact command is shown')
  assert.ok(sees(panel, /Shared by every project/), 'the scope is shown')
  assert.ok(sees(panel, /Nothing has changed yet/))
  await panel.press(button('Cancel'))
  assert.ok(!names().includes('install.run'))
  assert.ok(!sees(panel, 'npm install -g orcacompass@latest'))
  clean(panel)
  await panel.unmount()
})

test('clean profile without Node.js: explains the prerequisite and offers no install', async () => {
  const { panel, names } = await open({ requests: { 'install.state': noNodeInstall() } })
  assert.ok(sees(panel, /Node\.js was not found/))
  await panel.press(button('Install CLI')).catch(() => undefined)
  assert.ok(!names().includes('install.plan'))
  await panel.unmount()
})

test('a confirmed plan runs, is followed to its end, and the state is read again', async () => {
  const steps = [skillStep()]
  const { panel, names, inputs } = await open({
    requests: {
      'install.state': staleProjectInstall(),
      'install.plan': ok(plan(steps)),
      'install.run': ok({ ...partlyFailedOperation(), status: 'running' as const }),
      'install.wait': ok({ operation: partlyFailedOperation(), revision: 3 }),
      'install.retry': ok(plan([TWO_STEPS[1]!]))
    }
  })
  // Update all covers what is plainly outdated: here only the project copy.
  await panel.press(button('Update all (1)'))
  assert.deepEqual(inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: false, copies: [{ key: PROJECT_COPY_KEY, agentIds: [] }], install: null }])
  assert.ok(sees(panel, 'orcacompass install --skill-only --yes --agent sample-coder'))
  assert.ok(sees(panel, /This project only · target 1\.2\.0/))
  assert.ok(!names().includes('install.run'), 'nothing runs before the confirmation')

  await panel.press(button('Run'))
  assert.deepEqual(inputs('install.run'), [{ planId: 'plan-1' }])
  assert.equal(inputs('install.wait').length, 1)
  assert.equal(inputs('install.state').length, 2, 'the installed state is read again after the operation')
  // One outcome per step, in words.
  assert.ok(sees(panel, 'Done and verified'))
  assert.ok(sees(panel, 'Failed'))
  assert.ok(sees(panel, /synthetic failure/))

  await panel.press(button('Retry failed'))
  assert.deepEqual(inputs('install.retry'), [{ operationId: 'operation-1' }])
  assert.ok(sees(panel, /Confirm this step/), 'the retry is a new plan with only the failed step')
  assert.equal(inputs('install.run').length, 1, 'the retry is not run before it is confirmed')
  clean(panel)
  await panel.unmount()
})

test('selecting only the stale project copy plans only that copy', async () => {
  const { panel, inputs } = await open({ requests: { 'install.state': staleProjectInstall(), 'install.plan': ok(plan()) } })
  await panel.selectRows(COMPONENTS, [`copy|${PROJECT_COPY_KEY}`])
  await panel.press(button('Update selected (1)'))
  assert.deepEqual(inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: false, copies: [{ key: PROJECT_COPY_KEY, agentIds: [] }], install: null }])
  await panel.unmount()
})

test('an edited or unversioned copy is never part of Update all', async () => {
  const state: InstallState = { ...staleCliInstall(), skills: [globalCopy({ agents: [], status: 'modified' }), globalCopy({ key: 'copy-2', agents: [], status: 'unknown', version: null })] }
  const { panel, inputs } = await open({ requests: { 'install.state': state, 'install.plan': ok(plan([cliStep()])) } })
  await panel.press(button('Update all (1)'))
  assert.deepEqual(inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: true, copies: [], install: null }])
  await panel.unmount()
})

test('agent names are read from the installer before a Skill plan is built', async () => {
  let reads = 0
  const { panel, sent } = await open({
    requests: {
      'install.state': () => (reads++ === 0 ? healthyInstall() : staleProjectInstall()),
      'install.plan': ok(plan())
    }
  })
  await panel.selectRows(COMPONENTS, [`copy|${GLOBAL_COPY_KEY}`])
  await panel.press(button('Reinstall selected (1)'))
  const order = sent.filter((item) => item.name === 'install.plan' || (item.name === 'install.state' && (item.input as { inventory: boolean }).inventory)).map((item) => item.name)
  assert.deepEqual(order, ['install.state', 'install.plan'])
  await panel.unmount()
})

test('with update checks off, checking asks first and Keep off contacts nothing', async () => {
  const { panel, names, inputs } = await open({ requests: { 'install.state': checksOffInstall(), 'install.check': ok(updateInfo({ latest: '1.2.0', source: 'checked-now' })) } })
  await panel.press(button('Check for updates'))
  assert.ok(titled(panel, 'Update checks are off'))
  assert.ok(!names().includes('install.check'))
  await panel.press(button('Keep off'))
  assert.ok(!names().includes('install.check'))
  await panel.press(button('Check for updates'))
  await panel.press(button('Check once'))
  assert.equal(inputs('install.check').length, 1)
  await panel.unmount()
})

test('a failed check says so and stays on screen after the state is read again', async () => {
  const { panel, inputs } = await open({
    requests: { 'install.check': { ok: false as const, error: { code: 'exit_nonzero' as const, message: 'The registry could not be reached (synthetic).' } } }
  })
  await panel.press(button('Check for updates'))
  assert.equal(inputs('install.state').length, 2)
  assert.ok(sees(panel, /The check did not complete: The registry could not be reached/))
  assert.ok(sees(panel, /from the last recorded check/))
  await panel.unmount()
})

test('conflicting CLI paths are shown, not resolved', async () => {
  const { panel } = await open({ requests: { 'install.state': conflictInstall() } })
  assert.ok(sees(panel, 'Conflict'))
  assert.ok(sees(panel, /More than one OrcaCompass installation/))
  clean(panel)
  await panel.unmount()
})

test('a remote workspace shows why project actions are unavailable', async () => {
  const { panel } = await open({ requests: { 'install.state': remoteInstall() } })
  assert.ok(sees(panel, /never run on this computer/))
  await panel.unmount()
})

test('a workspace switch during a refresh drops the old project’s answer', async () => {
  const late = deferred<InstallState>()
  const safety = setTimeout(() => late.resolve(healthyInstall(WORKSPACE_A)), 2_000)
  let reads = 0
  const { panel } = await open({
    requests: {
      'install.state': () => {
        reads += 1
        if (reads === 1) return healthyInstall(WORKSPACE_A)
        if (reads === 2) return late.promise
        return staleProjectInstall(WORKSPACE_B)
      }
    }
  })
  const refresh = loadInstall(false) // workspace A, answer held back
  panel.host.respond('workspace.readContext', workspaceContext(WORKSPACE_B))
  switchWorkspace(WORKSPACE_B) // what the workspace.changed handler does
  late.resolve({ ...healthyInstall(WORKSPACE_A), warnings: ['Answer for the old workspace (synthetic).'] })
  await refresh
  clearTimeout(safety)
  await panel.settled()
  await panel.rerender()
  assert.equal(read(installState)?.workspace.key, WORKSPACE_B)
  assert.ok(!sees(panel, /Answer for the old workspace/))
  assert.deepEqual(panel.rowsOf(COMPONENTS), ['cli', `copy|${GLOBAL_COPY_KEY}`, `copy|${PROJECT_COPY_KEY}`])
  await panel.unmount()
})

test('Agents: unknown usage is never shown as zero', async () => {
  const { panel, names } = await open({ tab: 'overview', requests: { 'compass.overview': ok(overview()) } })
  const table = panel.find({ type: 'Table', label: 'Agents and usage' })
  assert.ok(table, 'the agents table is drawn')
  const tree = JSON.stringify(panel.tree())
  const usedOf = (id: string) => new RegExp(`"agent":"${id}"[^}]*"used":"([^"]*)"`).exec(tree)?.[1]
  assert.equal(usedOf('example-agent'), '40%')
  assert.equal(usedOf('sample-coder'), '0%', 'a genuine zero stays a zero')
  assert.equal(usedOf('sample-reviewer'), 'Unknown', 'a window without a number is unknown')
  assert.equal(usedOf('sample-planner'), 'Unknown', 'no usage object is unknown')
  assert.ok(sees(panel, '4 of 4 agents routing'))
  await panel.selectRows({ type: 'Table', label: 'Agents and usage' }, ['sample-reviewer'])
  assert.ok(sees(panel, 'Unknown'), 'the opened window says Unknown')
  assert.equal(names().filter((name) => MUTATING.includes(name)).length, 0)
  clean(panel)
  await panel.unmount()
})

test('Routing: a table per tier, and a row only ever asks for a dry-run preview', async () => {
  const { panel, names, inputs } = await open({
    tab: 'routing',
    requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok')) }
  })
  const routes = { type: 'Table', label: 'Route per tier' }
  assert.deepEqual(panel.rowsOf(routes), ['light', 'daily', 'advanced', 'frontier'])
  const tree = JSON.stringify(panel.tree())
  assert.match(tree, /"tier":"Daily","agent":"example-agent","model":"sample-model-1","effort":"low"/)
  assert.match(tree, /"tier":"Advanced","agent":"Asks you"/)
  assert.match(tree, /"tier":"Frontier","agent":"No route"/)
  assert.ok(sees(panel, /nothing is launched or reserved/i))

  await panel.selectRows(routes, ['daily'])
  assert.deepEqual(inputs('route.preview'), [{ tier: 'daily' }])
  assert.ok(sees(panel, 'Preview'), 'the detail is labeled as a preview')
  assert.ok(sees(panel, 'Would route'))
  assert.ok(panel.find({ type: 'Table', label: 'Next in line' }))

  assert.deepEqual([...new Set(names())].sort(), ['compass.capabilities', 'compass.overview', 'history.read', 'install.state', 'route.preview'])
  // The status is read before the history, which joins the routes it reported.
  assert.ok(names().indexOf('compass.overview') < names().indexOf('history.read'))
  clean(panel)
  await panel.unmount()
})

test('Routing: the history says where each worker came from and what it was asked', async () => {
  const { panel, names, inputs } = await open({
    tab: 'routing',
    requests: { 'compass.overview': ok(overview()), 'history.read': history(), 'history.detail': ok(workerDetail()) }
  })
  const workers = { type: 'Table', label: 'Worker history' }
  assert.deepEqual(panel.rowsOf(workers), ['dsp_sample0001', 'dsp_sample0002', 'dsp_sample0003'])
  const tree = JSON.stringify(panel.tree())
  assert.match(tree, /"request":"Add a sample export button","from":"sample-project","result":"Running"/)
  assert.match(tree, /"request":"Review the sample parser","from":"sample-library","result":"Done"/)
  // What Orca did not return stays Unknown: no request or origin is made up.
  assert.match(tree, /"request":"Unknown","from":"Unknown","result":"Failed"/)
  assert.ok(sees(panel, /These are the newest 3; Orca has older ones/))

  // A row with a route on record shows it without asking Orca again.
  await panel.selectRows(workers, ['dsp_sample0001'])
  assert.ok(sees(panel, /Routed by OrcaCompass/))
  assert.match(JSON.stringify(panel.tree()), /example-agent · sample-model-1 · low/)
  assert.deepEqual(inputs('history.detail'), [])

  // A row without one asks Orca what it ran with, once, by its id only.
  await panel.selectRows(workers, ['dsp_sample0002'])
  assert.deepEqual(inputs('history.detail'), [{ dispatchId: 'dsp_sample0002' }])
  assert.ok(sees(panel, /No OrcaCompass route on record/))
  assert.match(JSON.stringify(panel.tree()), /sample-model-2 · mid/)
  assert.match(JSON.stringify(panel.tree()), /Harden the sample library/)
  await panel.selectRows(workers, ['dsp_sample0001'])
  await panel.selectRows(workers, ['dsp_sample0002'])
  assert.equal(inputs('history.detail').length, 1)

  await panel.selectRows(workers, ['dsp_sample0003'])
  assert.ok(sees(panel, /Orca did not return this worker’s task/))
  assert.equal(names().filter((name) => MUTATING.includes(name)).length, 0)
  clean(panel)
  await panel.unmount()
})

test('Routing: without Orca’s list the routes are shown alone, with the reason', async () => {
  const lone = workerEntry({ key: 'route:reservation-1', request: null, requestDetail: null, from: null, location: null, run: null, outcome: null, taskCreatedAt: null })
  const { panel } = await open({
    tab: 'routing',
    requests: { 'compass.overview': ok(overview()), 'history.read': history({ entries: [lone], more: false, note: 'Orca did not list its workers, so where each one came from is not shown. Synthetic reason.' }) }
  })
  assert.ok(sees(panel, /Orca did not list its workers/))
  assert.match(JSON.stringify(panel.tree()), /"request":"Unknown","from":"Unknown","result":"Running"/)
  clean(panel)
  await panel.unmount()
})

test('Routing: an empty history says so', async () => {
  const { panel } = await open({ tab: 'routing', requests: { 'compass.overview': ok(overview()), 'history.read': history({ entries: [], more: false }) } })
  assert.deepEqual(panel.rowsOf({ type: 'Table', label: 'Worker history' }), [])
  assert.match(JSON.stringify(panel.tree()), /Orca has not launched a worker yet/)
  await panel.unmount()
})

test('Routing: a dry run that reports a reservation is flagged', async () => {
  const { panel } = await open({
    tab: 'routing',
    requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok', { unexpectedReservation: true })) }
  })
  await panel.selectRows({ type: 'Table', label: 'Route per tier' }, ['light'])
  assert.ok(titled(panel, 'This dry run reported a reservation'))
  await panel.unmount()
})

test('the one Refresh reads the open tab again, and waits while settings are unsaved', async () => {
  const refresh = { type: 'IconButton', label: 'Refresh' }
  const { panel, names } = await open({
    tab: 'overview',
    requests: { 'compass.overview': ok(overview()), 'settings.read': ok(settingsSnapshot()) }
  })
  const asked = (name: string) => names().filter((item) => item === name).length
  // The masthead names the installed release on every tab.
  assert.match(JSON.stringify(panel.tree()), /OrcaCompass/)
  assert.equal(asked('compass.overview'), 1)
  await panel.press(refresh)
  assert.equal(asked('compass.overview'), 2)
  assert.equal(asked('settings.read'), 0)

  await panel.select({ type: 'Tabs' }, 'settings')
  assert.equal(asked('settings.read'), 1)
  await panel.press(refresh)
  assert.equal(asked('settings.read'), 2)
  // With an unsaved draft a reload would drop it, so Refresh does nothing until it is saved or discarded.
  await panel.toggle({ type: 'Switch', label: 'sample-coder' })
  await panel.press(refresh).catch(() => undefined)
  assert.equal(asked('settings.read'), 2)
  assert.ok(sees(panel, '1 unsaved change'))
  assert.equal(names().filter((name) => MUTATING.includes(name)).length, 0)
  await panel.unmount()
})

test('Settings: an edit is a draft; Discard drops it and Save sends it with the fingerprint', async () => {
  const saved = settingsSnapshot({ fingerprint: 'sample-fingerprint-2', values: { ...settingsSnapshot().values, agents: { 'example-agent': true, 'sample-coder': false } } })
  const { panel, names, inputs } = await open({
    tab: 'settings',
    requests: { 'settings.read': ok(settingsSnapshot()), 'settings.save': ok({ snapshot: saved, notes: ['Routing preferences saved.'] }) }
  })
  assert.ok(!sees(panel, /unsaved change/))
  await panel.toggle({ type: 'Switch', label: 'sample-coder' })
  assert.ok(sees(panel, '1 unsaved change'))
  assert.ok(!names().includes('settings.save'), 'editing saves nothing')
  await panel.press(button('Discard'))
  assert.ok(!sees(panel, /unsaved change/))
  assert.equal(panel.valueOf({ type: 'Switch', label: 'sample-coder' }), true)

  await panel.toggle({ type: 'Switch', label: 'sample-coder' })
  await panel.press(button('Save'))
  const [request] = inputs('settings.save') as { draft: { agents: Record<string, boolean> }; fingerprint: string }[]
  assert.equal(request?.fingerprint, 'sample-fingerprint-1')
  assert.equal(request?.draft.agents['sample-coder'], false)
  assert.ok(sees(panel, 'Routing preferences saved.'))
  assert.ok(!sees(panel, /unsaved change/))
  clean(panel)
  await panel.unmount()
})

test('Settings: a billed route cannot be saved before it is acknowledged', async () => {
  const { panel, names } = await open({
    tab: 'settings',
    requests: { 'settings.read': ok(settingsSnapshot()), 'settings.save': ok({ snapshot: settingsSnapshot(), notes: [] }) }
  })
  await panel.toggle({ type: 'Switch', label: 'Allow accounts without quota data' })
  assert.ok(titled(panel, 'This can lead to billed usage'))
  await panel.press(button('Save')).catch(() => undefined)
  assert.ok(!names().includes('settings.save'), 'Save is not available before the acknowledgement')
  await panel.toggle({ type: 'Checkbox', label: /may be charged per use/ })
  await panel.press(button('Save'))
  assert.ok(names().includes('settings.save'))
  clean(panel)
  await panel.unmount()
})

test('Settings: a change made outside the panel is reported and the draft is kept', async () => {
  const { panel } = await open({
    tab: 'settings',
    requests: {
      'settings.read': ok(settingsSnapshot()),
      'settings.save': { ok: false as const, error: { code: 'changed_externally' as const, message: 'The settings changed outside this panel since you started editing. Nothing was saved.' } }
    }
  })
  await panel.toggle({ type: 'Switch', label: 'sample-coder' })
  await panel.press(button('Save'))
  assert.ok(sees(panel, /changed outside this panel/))
  assert.ok(sees(panel, '1 unsaved change'), 'the draft is still there')
  assert.ok(panel.find(button('Reload')))
  await panel.unmount()
})

test('Settings: Reset asks first and only proposes a draft', async () => {
  const { panel, names } = await open({ tab: 'settings', requests: { 'settings.read': ok(settingsSnapshot()) } })
  await panel.press(button('Reset to defaults…'))
  assert.ok(titled(panel, 'Reset routing preferences?'))
  assert.ok(!sees(panel, /unsaved change/))
  await panel.press(button('Reset'))
  assert.ok(sees(panel, /unsaved changes/))
  assert.ok(!names().includes('settings.save'))
  await panel.unmount()
})

test('a worker that does not answer leaves a readable error and a way to retry', async () => {
  const { panel } = await open({
    requests: {
      'install.state': () => {
        throw Object.assign(new Error('worker unavailable (synthetic)'), { code: 'unavailable' })
      }
    }
  })
  assert.ok(titled(panel, 'Could not read what is installed'))
  assert.ok(panel.find(button('Try again')))
  await panel.unmount()
})
