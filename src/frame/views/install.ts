// P0: what is installed, and confirmed install, update and repair. One table and one primary
// action; the status word is in the masthead, paths and tool versions sit under Details.
import type { InstallState, OperationState, Plan, SkillCopy } from '../../shared/types.ts'
import { outdatedKeys, type App } from '../app.ts'
import { orUnknown, OUTCOME_LABEL, OUTCOME_TONE, STATUS_LABEL } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { actions, badge, busy, button, callout, checkbox, code, disclosure, failureNote, keyValues, muted, relative, select, skeleton, table } from './parts.ts'

const COLUMNS = [
  { key: 'component', label: 'Component' },
  { key: 'usedBy', label: 'Used by' },
  { key: 'state', label: 'State' }
]

function versionState(version: string | null, label: string): string {
  return version === null ? label : `${version} · ${label}`
}

function copyRow(copy: SkillCopy) {
  // Up to two names fit the column, then a count; Details lists them all.
  const names = copy.agents === null ? copy.folders : copy.agents.map((agent) => agent.name)
  const users = names.length === 0 ? 'No agent' : names.length <= 2 ? names.join(', ') : `${names.length} ${copy.agents === null ? 'folders' : 'agents'}`
  return {
    key: `copy|${copy.key}`,
    cells: { component: copy.scope === 'global' ? 'Skill · global' : 'Skill · project', usedBy: users, state: versionState(copy.version, STATUS_LABEL[copy.status]) }
  }
}

function planCard(app: App, value: Plan): VNode {
  return h(
    'section',
    { class: 'card' },
    h('h3', { class: 'card-title' }, value.steps.length === 1 ? 'Confirm this step' : `Confirm these ${value.steps.length} steps`),
    value.steps.map((step) =>
      h(
        'div',
        { class: 'step' },
        h('p', { class: 'strong' }, step.title),
        muted(`${step.scope === 'shared' ? 'Shared by every project' : step.scope === 'global' ? 'Global' : 'This project only'} · target ${step.targetVersion ?? 'latest release'}`),
        code(step.command),
        step.warnings.map((warning) => h('p', { class: 'warn-text' }, warning))
      )
    ),
    actions(button('Run', { kind: 'primary', onPress: () => app.runPlan() }), button('Cancel', { kind: 'ghost', onPress: () => app.set({ plan: null }) })),
    muted(`Nothing has changed yet. ${value.notes.join(' ')}`)
  )
}

function operationCard(app: App, value: OperationState): VNode {
  const running = value.status === 'running'
  const unfinished = value.results.filter((result) => result.outcome !== 'verified')
  return h(
    'section',
    { class: 'card' },
    running ? busy('Running…') : h('h3', { class: 'card-title' }, value.status === 'cancelled' ? 'Cancelled' : unfinished.length ? 'Finished with problems' : 'Done'),
    value.steps.map((step) => {
      const result = value.results.find((item) => item.stepId === step.id)
      const outcome = result?.outcome ?? 'pending'
      return h('div', { class: 'step' }, h('div', { class: 'between' }, h('span', null, step.title), badge(OUTCOME_TONE[outcome], OUTCOME_LABEL[outcome])), result?.detail && outcome !== 'verified' ? muted(result.detail) : null)
    }),
    actions(
      running ? button('Cancel', { kind: 'danger', onPress: () => app.cancelOperation() }) : null,
      !running && unfinished.length ? button('Retry failed', { onPress: () => app.reviewRetry() }) : null,
      !running ? button('Dismiss', { kind: 'ghost', onPress: () => app.set({ operation: null }) }) : null
    )
  )
}

/** Installing for an agent that has no copy yet; also the whole first install. */
function addAgents(app: App, state: InstallState, locked: boolean): VNode {
  const agents = state.knownAgents
  const chosen = app.state.newAgents
  const scope = app.state.newScope
  const projectReady = state.workspace.location === 'local'
  const cliMissing = state.cli.status === 'missing'
  const ready = state.prerequisites.every((item) => item.ok)
  const pick = (id: string, on: boolean) => app.set({ newAgents: on ? [...chosen.filter((item) => item !== id), id] : chosen.filter((item) => item !== id) })
  return h(
    'div',
    { class: 'stack' },
    select(
      'Where',
      scope,
      [
        { value: 'global', label: 'Every project (global)' },
        { value: 'project', label: projectReady ? `Only ${state.workspace.name ?? 'this project'}` : 'This project (unavailable)', disabled: !projectReady }
      ],
      (value) => app.set({ newScope: value === 'project' ? 'project' : 'global' })
    ),
    !projectReady && state.workspace.note ? muted(state.workspace.note) : null,
    agents === null
      ? actions(button('List my agents', { small: true, disabled: locked || !ready, title: 'Runs the Skill installer through npx, which may contact npm', onPress: () => app.loadInstall(true) }))
      : agents.length === 0
        ? [muted('No agent is listed yet. Install once from a terminal, where the installer can ask:'), code(scope === 'global' ? 'npx orcacompass install --global' : 'npx orcacompass install')]
        : h('div', { class: 'grid-2' }, agents.map((agent) => checkbox(agent.name, chosen.includes(agent.id), (on) => pick(agent.id, on)))),
    actions(
      button(cliMissing ? (chosen.length ? 'Install CLI and Skill' : 'Install CLI') : 'Install Skill', {
        kind: cliMissing ? 'primary' : 'plain',
        disabled: locked || !ready || (!cliMissing && chosen.length === 0),
        onPress: () => app.reviewInstall()
      })
    )
  )
}

function details(state: InstallState): VNode {
  const tools = state.prerequisites.map((item) => `${item.name === 'node' ? 'Node.js' : item.name} ${item.version ?? 'not found'}`).join(' · ')
  return h(
    'div',
    { class: 'stack' },
    state.cli.installs.map((install) => [
      h('h3', { class: 'sub' }, install.active ? 'CLI' : 'Another CLI on the search path'),
      keyValues([
        { label: 'Location', value: install.location, mono: true },
        { label: 'Version', value: orUnknown(install.version) }
      ])
    ]),
    state.skills.map((copy) => [
      h('h3', { class: 'sub' }, `Skill · ${copy.scope}`),
      keyValues([
        { label: 'Location', value: copy.location, mono: true },
        { label: 'Folders', value: copy.folders.join(', ') },
        ...(copy.agents?.length ? [{ label: 'Agents', value: copy.agents.map((agent) => agent.name).join(', ') }] : []),
        { label: 'State', value: copy.statusText },
        ...(copy.overlap ? [{ label: 'Note', value: 'Also installed in the other scope; which one the agent loads is not verified' }] : [])
      ])
    ]),
    muted(`${tools} · Compass Companion ${state.pluginVersion}${state.update.configuredMode ? ` · update checks: ${state.update.configuredMode}` : ''}`)
  )
}

export function installTab(app: App): VNode {
  const { installState: state, installBusy, installError: error, checkNote: note, plan, planError, operation, selected, confirmCheck, now } = app.state
  const locked = installBusy !== null || operation?.status === 'running'

  if (!state) {
    return error
      ? h('div', { class: 'stack' }, callout('danger', 'Could not read what is installed', h('p', null, error)), actions(button('Try again', { onPress: () => app.loadInstall(false) })))
      : skeleton('Reading what is installed')
  }

  const { cli, update: release } = state
  const cliMissing = cli.status === 'missing'
  const version = cli.reportedVersion ?? cli.installedVersion
  const rows = cliMissing
    ? []
    : [
        {
          key: 'cli',
          disabled: cli.status !== 'stale',
          cells: {
            component: 'CLI',
            usedBy: 'Every project',
            state: cli.status === 'stale' ? `${version ?? '?'} → ${release.latest ?? '?'}` : versionState(version, cli.status === 'unknown' ? 'Installed' : STATUS_LABEL[cli.status])
          }
        },
        ...state.skills.map(copyRow)
      ]
  const outdated = outdatedKeys(state)
  const missingTools = state.prerequisites.filter((item) => !item.ok)
  const picked = selected.filter((key) => rows.some((row) => row.key === key))
  const allCurrent = picked.every((key) => state.skills.find((copy) => `copy|${copy.key}` === key)?.status === 'current')
  const recorded = !cliMissing && release.latest !== null && release.source !== 'checked-now' && release.lastCheckAt !== null

  return h(
    'div',
    { class: 'stack-lg' },
    muted(
      cliMissing
        ? 'The CLI is installed once and shared by every project.'
        : release.latest === null
          ? 'Latest release not checked yet.'
          : `Latest release ${release.latest}, ${release.source === 'checked-now' ? 'checked just now' : 'as last checked'}`,
      recorded ? [' ', relative(release.lastCheckAt!, now)] : null
    ),
    installBusy ? busy(installBusy) : null,
    error ? callout('warning', null, h('p', null, error)) : null,
    note ? callout('warning', null, h('p', null, note)) : null,
    missingTools.length
      ? callout(
          'warning',
          'Node.js is needed first',
          missingTools.map((item) => h('p', null, item.note ?? `${item.name} was not found.`)),
          muted('Install Node.js 24, then press Refresh.')
        )
      : null,
    state.workspace.location !== 'local' && state.workspace.note ? muted(state.workspace.note) : null,
    state.warnings.map((warning) => callout('warning', null, h('p', null, warning))),

    cliMissing
      ? addAgents(app, state, locked)
      : h(
          'div',
          { class: 'stack' },
          table({ label: 'Installed components', columns: COLUMNS, rows, mode: 'multiple', selected: picked, onSelect: (keys) => app.set({ selected: keys }) }),
          state.inventoryNote ? muted(state.inventoryNote) : null,
          confirmCheck
            ? callout(
                'warning',
                'Update checks are off',
                h('p', null, 'Checking now asks npm once and leaves that setting as it is.'),
                actions(button('Check once', { small: true, onPress: () => app.checkForUpdates() }), button('Keep off', { small: true, kind: 'ghost', onPress: () => app.set({ confirmCheck: false }) }))
              )
            : actions(
                picked.length
                  ? button(`${allCurrent ? 'Reinstall' : 'Update'} selected (${picked.length})`, { kind: 'primary', disabled: locked, onPress: () => app.reviewSelected() })
                  : outdated.length
                    ? button(`Update all (${outdated.length})`, { kind: 'primary', disabled: locked, onPress: () => app.reviewAll() })
                    : null,
                button('Check for updates', { disabled: locked, onPress: () => (release.configuredMode === 'off' ? app.set({ confirmCheck: true }) : app.checkForUpdates()) })
              )
        ),

    planError ? failureNote(planError) : null,
    plan ? planCard(app, plan) : null,
    operation ? operationCard(app, operation) : null,

    cliMissing
      ? null
      : h(
          'div',
          { class: 'stack-sm' },
          disclosure(app, 'install.add', 'Add the Skill for an agent', () => addAgents(app, state, locked), state.skills.length === 0),
          disclosure(app, 'install.details', 'Details', () => details(state))
        )
  )
}
