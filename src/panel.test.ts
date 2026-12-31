// Panel tests: the real state, actions and views on a stand-in bridge whose worker answers are
// synthetic fixtures. They check what the panel asks the worker for, what it draws, and that
// nothing changes without a confirmation.
import { assert, test } from 'orca/testing'
import { deferred, open, workspaceContext } from './fixtures/panel-harness.ts'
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
  settingsPreview,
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
import { patch } from './frame/dom.ts'
import { textOf, walk, type VNode } from './frame/vnode.ts'
import type { InstallState } from './shared/types.ts'

const COMPONENTS = 'Installed components'
const ROUTES = 'Route per tier'
const WORKERS = 'Worker history'
const ok = <T>(value: T) => ({ ok: true as const, value })
const MUTATING = ['install.check', 'install.plan', 'install.run', 'install.retry', 'install.cancel', 'settings.save']

test('opening the panel only reads: no check, plan, run or save', async () => {
  const panel = await open()
  assert.deepEqual(panel.names().sort(), ['compass.capabilities', 'install.state'])
  assert.deepEqual(panel.inputs('install.state'), [{ inventory: false }])
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
  assert.deepEqual(panel.rows(COMPONENTS), ['cli', `copy|${GLOBAL_COPY_KEY}`])
})

test('the masthead names OrcaCompass, its version and one status in words', async () => {
  const panel = await open()
  assert.ok(panel.sees('Compass Companion'))
  assert.ok(panel.sees('OrcaCompass'))
  assert.ok(panel.sees('1.2.0'))
  assert.ok(panel.sees('Installed') || panel.sees('Up to date'))
  const mark = walk(panel.tree()).find((node) => node.tag === 'img')
  assert.equal(mark?.props.src, 'mark.svg')
})

test('clean profile: install is a plan first, and Cancel runs nothing', async () => {
  const panel = await open({ requests: { 'install.state': cleanInstall(), 'install.plan': ok(plan([cliStep()])) } })
  assert.ok(panel.sees('Not installed'))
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
  await panel.press('Update all (1)')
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

  await panel.press('Retry failed')
  assert.deepEqual(panel.inputs('install.retry'), [{ operationId: 'operation-1' }])
  assert.ok(panel.sees(/Confirm this step/), 'the retry is a new plan with only the failed step')
  assert.equal(panel.inputs('install.run').length, 1, 'the retry is not run before it is confirmed')
})

test('selecting only the stale project copy plans only that copy', async () => {
  const panel = await open({ requests: { 'install.state': staleProjectInstall(), 'install.plan': ok(plan()) } })
  await panel.selectRows(COMPONENTS, [`copy|${PROJECT_COPY_KEY}`])
  await panel.press('Update selected (1)')
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: false, copies: [{ key: PROJECT_COPY_KEY, agentIds: [] }], install: null }])
})

test('a CLI that is not outdated cannot be ticked for an update', async () => {
  const panel = await open()
  const box = walk(panel.tree()).find((node) => node.tag === 'input' && node.props['aria-label'] === 'Select CLI')
  assert.equal(box?.props.disabled, true)
})

test('an edited or unversioned copy is never part of Update all', async () => {
  const state: InstallState = { ...staleCliInstall(), skills: [globalCopy({ agents: [], status: 'modified' }), globalCopy({ key: 'copy-2', agents: [], status: 'unknown', version: null })] }
  const panel = await open({ requests: { 'install.state': state, 'install.plan': ok(plan([cliStep()])) } })
  await panel.press('Update all (1)')
  assert.deepEqual(panel.inputs('install.plan'), [{ workspaceKey: WORKSPACE_A, cli: true, copies: [], install: null }])
})

test('agent names are read from the installer before a Skill plan is built', async () => {
  let reads = 0
  const panel = await open({
    requests: { 'install.state': () => (reads++ === 0 ? healthyInstall() : staleProjectInstall()), 'install.plan': ok(plan()) }
  })
  await panel.selectRows(COMPONENTS, [`copy|${GLOBAL_COPY_KEY}`])
  await panel.press('Reinstall selected (1)')
  const order = panel.sent.filter((item) => item.name === 'install.plan' || (item.name === 'install.state' && (item.input as { inventory: boolean }).inventory)).map((item) => item.name)
  assert.deepEqual(order, ['install.state', 'install.plan'])
})

test('with update checks off, checking asks first and Keep off contacts nothing', async () => {
  const panel = await open({ requests: { 'install.state': checksOffInstall(), 'install.check': ok(updateInfo({ latest: '1.2.0', source: 'checked-now' })) } })
  await panel.press('Check for updates')
  assert.ok(panel.titled('Update checks are off'))
  assert.ok(!panel.names().includes('install.check'))
  await panel.press('Keep off')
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
  assert.ok(panel.sees('Conflict'))
  assert.ok(panel.sees(/More than one OrcaCompass installation/))
})

test('a remote workspace shows why project actions are unavailable', async () => {
  const panel = await open({ requests: { 'install.state': remoteInstall() } })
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
  assert.deepEqual(panel.rows(COMPONENTS), ['cli', `copy|${GLOBAL_COPY_KEY}`, `copy|${PROJECT_COPY_KEY}`])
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

test('Routing: a table per tier, and a row only ever asks for a dry-run preview', async () => {
  const panel = await open({ tab: 'routing', requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok')) } })
  assert.deepEqual(panel.rows(ROUTES), ['light', 'daily', 'advanced', 'frontier'])
  assert.deepEqual(panel.cells(ROUTES, 'daily'), ['Daily', 'example-agent', 'sample-model-1', 'low'])
  assert.equal(panel.cells(ROUTES, 'advanced')[1], 'Asks you')
  assert.equal(panel.cells(ROUTES, 'frontier')[1], 'No route')
  assert.ok(panel.sees(/nothing is launched or reserved/i))

  await panel.selectRows(ROUTES, ['daily'])
  assert.deepEqual(panel.inputs('route.preview'), [{ tier: 'daily' }])
  assert.ok(panel.sees('Preview'), 'the detail is labeled as a preview')
  assert.ok(panel.sees('Would route'))
  assert.ok(panel.sees('example-agent · sample-model-1 · low'), 'the route is written as agent, model and effort')
  assert.deepEqual(panel.rows('Next in line').length > 0, true)

  assert.deepEqual([...new Set(panel.names())].sort(), ['compass.capabilities', 'compass.overview', 'history.read', 'install.state', 'route.preview'])
  // The status is read before the history, which joins the routes it reported.
  assert.ok(panel.names().indexOf('compass.overview') < panel.names().indexOf('history.read'))
})

test('Routing: custom needs are a dry run too, shown as their own row', async () => {
  const panel = await open({ tab: 'routing', requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok')) } })
  await panel.press('Custom needs')
  await panel.choose('Coding', 'high')
  await panel.press('Preview')
  assert.deepEqual(panel.inputs('route.preview'), [{ needs: { coding: 'high', agentic: 'low', reasoning: 'low' } }])
  assert.ok(panel.rows(ROUTES).includes('custom'))
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Routing: the history says where each worker came from and what it was asked', async () => {
  const panel = await open({ tab: 'routing', requests: { 'compass.overview': ok(overview()), 'history.read': history(), 'history.detail': ok(workerDetail()) } })
  assert.deepEqual(panel.rows(WORKERS), ['dsp_sample0001', 'dsp_sample0002', 'dsp_sample0003'])
  assert.deepEqual(panel.cells(WORKERS, 'dsp_sample0001').slice(0, 3), ['Add a sample export button', 'sample-project', 'Running'])
  assert.deepEqual(panel.cells(WORKERS, 'dsp_sample0002').slice(0, 3), ['Review the sample parser', 'sample-library', 'Done'])
  // What Orca did not return stays Unknown: no request or origin is made up.
  assert.deepEqual(panel.cells(WORKERS, 'dsp_sample0003').slice(0, 3), ['Unknown', 'Unknown', 'Failed'])
  assert.ok(panel.sees(/These are the newest 3; Orca has older ones/))

  // A row with a route on record shows it without asking Orca again.
  await panel.selectRows(WORKERS, ['dsp_sample0001'])
  assert.ok(panel.sees(/Routed by OrcaCompass/))
  assert.ok(panel.sees('example-agent · sample-model-1 · low'))
  assert.deepEqual(panel.inputs('history.detail'), [])

  // A row without one asks Orca what it ran with, once, by its id only.
  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  assert.deepEqual(panel.inputs('history.detail'), [{ dispatchId: 'dsp_sample0002' }])
  assert.ok(panel.sees(/No OrcaCompass route on record/))
  assert.ok(panel.sees('sample-model-2 · mid'))
  assert.ok(panel.sees(/Harden the sample library/))
  await panel.selectRows(WORKERS, ['dsp_sample0001'])
  await panel.selectRows(WORKERS, ['dsp_sample0002'])
  assert.equal(panel.inputs('history.detail').length, 1)

  await panel.selectRows(WORKERS, ['dsp_sample0003'])
  assert.ok(panel.sees(/Orca did not return this worker’s task/))
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('Routing: without Orca’s list the routes are shown alone, with the reason', async () => {
  const lone = workerEntry({ key: 'route:reservation-1', request: null, requestDetail: null, from: null, location: null, run: null, outcome: null, taskCreatedAt: null })
  const panel = await open({
    tab: 'routing',
    requests: { 'compass.overview': ok(overview()), 'history.read': history({ entries: [lone], more: false, note: 'Orca did not list its workers, so where each one came from is not shown. Synthetic reason.' }) }
  })
  assert.ok(panel.sees(/Orca did not list its workers/))
  assert.deepEqual(panel.cells(WORKERS, 'route:reservation-1').slice(0, 3), ['Unknown', 'Unknown', 'Running'])
})

test('Routing: an empty history says so', async () => {
  const panel = await open({ tab: 'routing', requests: { 'compass.overview': ok(overview()), 'history.read': history({ entries: [], more: false }) } })
  assert.deepEqual(panel.rows(WORKERS), [])
  assert.ok(panel.sees('Orca has not launched a worker yet.'))
})

test('Routing: a dry run that reports a reservation is flagged', async () => {
  const panel = await open({ tab: 'routing', requests: { 'compass.overview': ok(overview()), 'route.preview': ok(routePreview('ok', { unexpectedReservation: true })) } })
  await panel.selectRows(ROUTES, ['light'])
  assert.ok(panel.titled('This dry run reported a reservation'))
})

test('the one Refresh reads the open tab again, and waits while settings are unsaved', async () => {
  const panel = await open({ tab: 'overview', requests: { 'compass.overview': ok(overview()), 'settings.read': ok(settingsSnapshot()) } })
  const asked = (name: string) => panel.names().filter((item) => item === name).length
  assert.equal(asked('compass.overview'), 1)
  await panel.press('Refresh')
  assert.equal(asked('compass.overview'), 2)
  assert.equal(asked('settings.read'), 0)

  await panel.press('Settings')
  assert.equal(asked('settings.read'), 1)
  await panel.press('Refresh')
  assert.equal(asked('settings.read'), 2)
  // With an unsaved draft a reload would drop it, so Refresh does nothing until it is saved or discarded.
  await panel.toggle('sample-coder')
  assert.equal(panel.button('Refresh')?.props.disabled, true)
  await assert.rejects(panel.press('Refresh'))
  assert.equal(asked('settings.read'), 2)
  assert.ok(panel.sees('1 unsaved change'))
  assert.equal(panel.names().filter((name) => MUTATING.includes(name)).length, 0)
})

test('tabs load their data once, and remember which one is selected', async () => {
  const panel = await open({ requests: { 'compass.overview': ok(overview()), 'settings.read': ok(settingsSnapshot()) } })
  const asked = (name: string) => panel.names().filter((item) => item === name).length
  const selected = () => walk(panel.tree()).filter((node) => node.props.role === 'tab' && node.props['aria-selected'] === 'true').map((node) => textOf(node))
  assert.deepEqual(selected(), ['Install'])
  await panel.press('Agents')
  await panel.press('Routing')
  await panel.press('Agents')
  assert.deepEqual(selected(), ['Agents'])
  assert.equal(asked('compass.overview'), 1, 'Agents and Routing share one status read')
  assert.equal(asked('history.read'), 1)
})

test('Settings: an edit is a draft; Discard drops it and Save sends it with the fingerprint', async () => {
  const saved = settingsSnapshot({ fingerprint: 'sample-fingerprint-2', values: { ...settingsSnapshot().values, agents: { 'example-agent': true, 'sample-coder': false } } })
  const panel = await open({ tab: 'settings', requests: { 'settings.read': ok(settingsSnapshot()), 'settings.save': ok({ snapshot: saved, notes: ['Routing preferences saved.'] }) } })
  assert.ok(!panel.sees(/unsaved change/))
  await panel.toggle('sample-coder')
  assert.ok(panel.sees('1 unsaved change'))
  assert.ok(!panel.names().includes('settings.save'), 'editing saves nothing')
  await panel.press('Discard')
  assert.ok(!panel.sees(/unsaved change/))
  assert.equal(panel.checked('sample-coder'), true)

  await panel.toggle('sample-coder')
  await panel.press('Save')
  const [request] = panel.inputs('settings.save') as { draft: { agents: Record<string, boolean> }; fingerprint: string }[]
  assert.equal(request?.fingerprint, 'sample-fingerprint-1')
  assert.equal(request?.draft.agents['sample-coder'], false)
  assert.ok(panel.sees('Routing preferences saved.'))
  assert.ok(!panel.sees(/unsaved change/))
})

test('Settings: Preview effect asks OrcaCompass and changes nothing', async () => {
  const panel = await open({ tab: 'settings', requests: { 'settings.read': ok(settingsSnapshot()), 'settings.preview': ok(settingsPreview()) } })
  await panel.toggle('sample-coder')
  await panel.press('Preview effect')
  assert.equal(panel.inputs('settings.preview').length, 1)
  assert.ok(!panel.names().includes('settings.save'))
  assert.ok(panel.sees('1 unsaved change'))
})

test('Settings: a billed route cannot be saved before it is acknowledged', async () => {
  const panel = await open({ tab: 'settings', requests: { 'settings.read': ok(settingsSnapshot()), 'settings.save': ok({ snapshot: settingsSnapshot(), notes: [] }) } })
  await panel.toggle('Allow accounts without quota data')
  assert.ok(panel.titled('This can lead to billed usage'))
  await assert.rejects(panel.press('Save'))
  assert.ok(!panel.names().includes('settings.save'), 'Save is not available before the acknowledgement')
  await panel.toggle(/may be charged per use/)
  await panel.press('Save')
  assert.ok(panel.names().includes('settings.save'))
})

test('Settings: a change made outside the panel is reported and the draft is kept', async () => {
  const panel = await open({
    tab: 'settings',
    requests: {
      'settings.read': ok(settingsSnapshot()),
      'settings.save': { ok: false as const, error: { code: 'changed_externally' as const, message: 'The settings changed outside this panel since you started editing. Nothing was saved.' } }
    }
  })
  await panel.toggle('sample-coder')
  await panel.press('Save')
  assert.ok(panel.sees(/changed outside this panel/))
  assert.ok(panel.sees('1 unsaved change'), 'the draft is still there')
  assert.ok(panel.button('Reload'))
})

test('Settings: Reset asks first and only proposes a draft', async () => {
  const panel = await open({ tab: 'settings', requests: { 'settings.read': ok(settingsSnapshot()) } })
  await panel.press('Reset to defaults…')
  assert.ok(panel.titled('Reset routing preferences?'))
  assert.ok(!panel.sees(/unsaved change/))
  await panel.press('Reset')
  assert.ok(panel.sees(/unsaved changes/))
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

test('every state draws: each fixture profile on each tab', async () => {
  const installs = { clean: cleanInstall(), noNode: noNodeInstall(), healthy: healthyInstall(), staleProject: staleProjectInstall(), staleCli: staleCliInstall(), conflict: conflictInstall(), remote: remoteInstall() }
  for (const [name, install] of Object.entries(installs)) {
    for (const tab of ['install', 'overview', 'routing', 'settings']) {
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
