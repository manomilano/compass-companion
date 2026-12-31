import type { InstallState, OperationState, Plan, SkillCopy } from '../../shared/types.ts'
import { strayCopies, type App } from '../app.ts'
import { orUnknown, OUTCOME_LABEL, OUTCOME_TONE, STATUS_LABEL, STATUS_TONE } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { actions, badge, busy, button, callout, checkbox, code, disclosure, failureNote, keyValues, muted, relative, skeleton, type SectionValue } from './parts.ts'

function planCard(app: App, value: Plan): VNode {
  return h(
    'section',
    { class: 'card plan', tabindex: '-1' },
    h('h3', { class: 'card-title' }, value.steps.length === 1 ? 'Confirm this step' : `Confirm these ${value.steps.length} steps`),
    value.steps.map((step) =>
      h(
        'div',
        { class: 'step' },
        h('p', { class: 'strong' }, step.title),
        muted(`${step.scope === 'shared' ? 'Shared by every project' : step.scope === 'global' ? 'Global' : 'This project only'} · target ${step.targetVersion ?? 'latest release'}`),
        step.scope === 'project' ? muted(step.runsIn) : null,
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
    // Two places, so two buttons side by side rather than a list to open.
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Install it for'),
      h(
        'div',
        { class: 'segments', role: 'radiogroup', 'aria-label': 'Install it for' },
        h('button', { type: 'button', role: 'radio', class: 'segment', 'aria-checked': String(scope === 'global'), onclick: () => app.set({ newScope: 'global' }) }, 'Every project'),
        h('button', { type: 'button', role: 'radio', class: 'segment', 'aria-checked': String(scope === 'project'), disabled: !projectReady, title: projectReady ? undefined : 'Focus a project on this computer first', onclick: () => app.set({ newScope: 'project' }) }, projectReady ? `Only ${state.workspace.name ?? 'this project'}` : 'This project only')
      )
    ),
    agents === null
      ? actions(button('List my agents', { kind: !cliMissing && !state.skills.length ? 'primary' : 'plain', small: true, disabled: locked || !ready, title: 'Runs the Skill installer through npx, which may contact npm', onPress: () => app.loadInstall(true) }))
      : agents.length === 0
        ? [muted('No agent is listed yet. Install once from a terminal, where the installer can ask:'), code(scope === 'global' ? 'npx orcacompass install --global' : 'npx orcacompass install')]
        : h('div', { class: 'grid-2' }, agents.map((agent) => checkbox(agent.name, chosen.includes(agent.id), (on) => pick(agent.id, on)))),
    cliMissing || chosen.length ? actions(
      button(cliMissing ? (chosen.length ? 'Install CLI and Skill' : 'Install CLI') : 'Install Skill', {
        kind: cliMissing || !state.skills.length ? 'primary' : 'plain',
        disabled: locked || !ready || (!cliMissing && chosen.length === 0),
        onPress: () => app.reviewInstall()
      })
    ) : null
  )
}

/** One installed thing: what it is, how it stands, its facts and what can be done with it. */
function part(title: string, status: VNode | null, note: string | null, facts: Parameters<typeof keyValues>[0], action: VNode | null): VNode {
  return h('section', { class: 'part' }, h('div', { class: 'between' }, h('h3', { class: 'part-title' }, title), status), note ? muted(note) : null, keyValues(facts), action)
}

function details(app: App, state: InstallState, locked: boolean): VNode {
  const { now } = app.state
  const missing = state.cli.status === 'missing'
  const release = state.update
  const canInstall = app.state.capabilities?.skillOnlyInstall
  // One thing at a time: the plan that follows names exactly what the button said.
  const review = (key: string) => {
    app.set({ selected: [key] })
    void app.reviewSelected()
  }
  const named = state.skills.every((copy) => copy.agents !== null)
  return h(
    'div',
    { class: 'stack' },
    muted('OrcaCompass has two parts. The command-line tool (CLI) chooses the routes. The Skill is the set of instructions a coding agent reads to use it, and each agent keeps a copy. Both should be the same version.'),
    state.cli.installs.map((install) =>
      part(
        install.active ? 'Command-line tool (CLI)' : 'Another CLI on the search path',
        // Unknown here only means no release has been compared yet, which the line below says in full.
        install.active ? badge(STATUS_TONE[state.cli.status], state.cli.status === 'unknown' ? 'Not checked yet' : STATUS_LABEL[state.cli.status]) : null,
        install.active ? state.cli.statusText : 'Not the one that runs. Two CLIs can answer with different versions.',
        [
          { label: 'Version', value: orUnknown(install.version) },
          { label: 'Folder', value: install.location, mono: true, hint: 'Where this CLI is on this computer' },
          ...(install.active && release.lastCheckAt !== null ? [{ label: 'Last check', value: relative(release.lastCheckAt, now), hint: 'When the CLI last looked for a newer release' }] : [])
        ],
        install.active && state.cli.status === 'stale' ? actions(button('Update the CLI', { small: true, disabled: locked, onPress: () => review('cli') })) : null
      )
    ),
    release.lastError ? muted(release.lastError) : null,
    app.updateKeys(state).length && app.state.capabilities?.updateCheck
      ? actions(button('Check CLI release', { small: true, disabled: locked || app.state.confirmCheck, onPress: () => app.requestCheck() })) : null,
    !missing && app.state.capabilities && !app.state.capabilities.updateCheck ? muted('This CLI does not support checking for updates.') : null,
    !missing && !canInstall ? muted('This CLI does not support installing individual Skills.') : null,
    state.warnings.map((warning) => muted(warning)),
    state.skills.map((copy) => {
      // A copy the installer links to no agent cannot be reinstalled by key, so no button is offered for it.
      const fixable = !missing && canInstall && copy.agents?.length !== 0
      const verb = copy.status === 'current' ? 'Reinstall' : 'Update'
      return part(
        copy.scope === 'global' ? 'Skill for every project' : 'Skill for this project only',
        badge(STATUS_TONE[copy.status], STATUS_LABEL[copy.status]),
        copy.statusText,
        [
          { label: 'Version', value: orUnknown(copy.version) },
          { label: 'Folder', value: copy.location, mono: true, hint: 'Where this copy of the Skill is on this computer' },
          { label: 'Shared with', value: copy.folders.join(', '), hint: 'The agent folders that hold this copy or link to it' },
          ...(copy.agents?.length ? [{ label: 'Used by', value: copy.agents.map((agent) => agent.name).join(', '), hint: 'The agents the Skill installer lists for this copy' }] : []),
          ...(copy.agents?.length === 0 ? [{ label: 'Used by', value: 'The Skill installer does not list this folder on its own, so nothing here updates it. An agent that reads this folder directly still loads this copy: check before removing it.' }] : []),
          ...(!copy.agents && !['current', 'stale'].includes(copy.status) ? [{ label: 'Used by', value: 'Not checked yet. Press Show which agents use each copy to see which agents the Skill installer links to this folder.' }] : []),
          ...(copy.overlap ? [{ label: 'Note', value: 'Also installed in the other scope; which one the agent loads is not verified' }] : [])
        ],
        fixable ? actions(button(verb, { small: true, disabled: locked, label: `${verb} the Skill in ${copy.location}`, title: copy.status === 'current' ? 'Installs this copy again from the installed CLI' : 'Replaces this copy with the Skill from the installed CLI', onPress: () => review(`copy|${copy.key}`) })) : null
      )
    }),
    !missing && state.skills.length ? actions(button(named ? 'Refresh agent names' : 'Show which agents use each copy', { small: true, title: 'Asks the Skill installer through npx, which may contact npm', disabled: locked, onPress: () => app.loadInstall(true) })) : null,
    state.inventoryNote ? muted(state.inventoryNote) : null,
    missing || (canInstall && state.skills.length) ? disclosure(app, 'install.add', missing ? 'Include the Skill' : 'Install the Skill for another agent', () => addAgents(app, state, locked)) : null,
    part('Also on this computer', null, null, [
      ...state.prerequisites.map((item) => ({ label: item.name === 'node' ? 'Node.js' : item.name, value: item.version ?? 'Not found', hint: 'OrcaCompass and its installer need it' })),
      { label: 'This panel', value: `Compass Companion ${state.pluginVersion}` }
    ], null)
  )
}

/**
 * A request to hand to a coding agent. The panel can see that a folder holds a different Skill,
 * but not which agent reads it, so the agent is asked to find out and to use OrcaCompass's own
 * installer, which replaces the copy in place.
 */
export function fixRequest(state: InstallState, copies: SkillCopy[], skillOnly: boolean): string {
  const one = copies.length === 1
  const version = state.cli.reportedVersion ?? state.cli.installedVersion
  const known = state.cli.bundledSkillVersion !== null
  const scopes = new Set(copies.map((copy) => copy.scope))
  const command = (scope: 'global' | 'project'): string => `orcacompass install --skill-only${scope === 'global' ? ' --global' : ''} --yes --agent <agent id>`
  // Each command sits on a line of its own, so it is read and copied whole.
  const how = !skillOnly
    ? [`Work out which agent reads ${one ? 'that folder' : 'each folder'} and reinstall the Skill for it with the OrcaCompass installer.`]
    : scopes.size === 2
      ? [`Work out which agent reads each folder and reinstall the Skill for it. For a copy in my home folder:`, command('global'), 'For a copy inside a project, run from that project:', command('project')]
      : [`Work out which agent reads ${one ? 'that folder' : 'each folder'} and reinstall the Skill for it${scopes.has('global') ? '' : ', from inside the project'}:`, command(scopes.has('global') ? 'global' : 'project')]
  return [
    `The OrcaCompass Skill ${one ? 'copy' : 'copies'} at ${copies.map((copy) => copy.location).join(' and ')} ${known ? `${one ? 'does' : 'do'} not match` : 'cannot be confirmed to match'} the Skill bundled with the installed OrcaCompass CLI${version ? ` ${version}` : ''}.`,
    ...how,
    `Then confirm the Skill file there matches the bundled one. Do not delete ${one ? 'the folder' : 'a folder'} without replacing it.`
  ].join('\n')
}

/** The alert for copies no update reaches: what is wrong, and a request ready to hand to an agent. */
function strayNote(app: App, state: InstallState, copies: SkillCopy[]): VNode {
  const one = copies.length === 1
  const known = state.cli.bundledSkillVersion !== null
  const canInstall = app.state.capabilities?.skillOnlyInstall === true
  const request = fixRequest(state, copies, canInstall)
  const version = state.cli.reportedVersion ?? state.cli.installedVersion
  return callout(
    'warning',
    known ? (one ? 'A Skill copy is out of sync' : `${copies.length} Skill copies are out of sync`) : (one ? 'A Skill copy cannot be checked' : `${copies.length} Skill copies cannot be checked`),
    copies.map((copy) => h('p', null, h('span', { class: 'mono' }, copy.location), h('br'), copy.statusText)),
    h('p', null, known
      ? `An agent that reads ${one ? 'this folder' : 'these folders'} follows a different Skill than CLI ${version ?? 'the installed one'} expects, and updates do not reach ${one ? 'it' : 'them'}.`
      : `The panel cannot tell whether ${one ? 'this copy matches' : 'these copies match'} the installed CLI, and updates do not reach ${one ? 'it' : 'them'}.`),
    h('p', { class: 'strong' }, 'Ask your coding agent to fix it:'),
    h('div', { class: 'quote request' }, request.split('\n').map((line) => line.startsWith('orcacompass ')
      // A command wraps between its words only, never inside a flag.
      ? h('code', null, (line.match(/<[^>]+>|\S+/g) ?? []).flatMap((word, index) => [index ? ' ' : null, h('span', { class: 'nowrap' }, word)]))
      : h('p', null, line))),
    actions(
      button('Copy request', { kind: 'primary', small: true, onPress: () => app.copyText(request) }),
      canInstall && !(app.isOpen('install.details') && app.isOpen('install.add')) ? button('Reinstall for an agent here', { small: true, kind: 'ghost', title: 'Pick the agent that reads this folder and install the current Skill for it', onPress: () => app.openReinstall() }) : null
    ),
    app.state.copyNote ? h('p', { class: 'muted', role: 'status' }, app.state.copyNote) : null
  )
}

/** What is installed and the next step, with any plan or running operation above it. */
export function installSummary(app: App): VNode {
  const { installState: state, installBusy, installError: error, plan, planError, operation } = app.state
  const locked = installBusy !== null || operation?.status === 'running' || !!plan

  if (!state) {
    return error
      ? h('div', { class: 'stack' }, callout('danger', 'Could not read what is installed', h('p', null, error)), actions(button('Try again', { onPress: () => app.loadInstall(false) })))
      : skeleton('Reading what is installed')
  }

  const { cli, skills, workspace } = state
  const missing = cli.status === 'missing'
  const version = cli.reportedVersion ?? cli.installedVersion
  const global = skills.some((copy) => copy.scope === 'global')
  const project = skills.some((copy) => copy.scope === 'project')
  const scope = global && project ? 'All projects, plus a separate project copy' : global ? 'All projects' : project ? 'This project only' : 'Not installed'
  const tools = state.prerequisites.filter((item) => !item.ok)
  const stray = strayCopies(state)
  const conflict = cli.status === 'conflict' || cli.status === 'unreadable'
  const ready = !locked && !tools.length
  const context = workspace.location === 'none' ? 'This computer only' : workspace.location === 'remote' ? 'Remote project' : 'Focused project'
  const adding = app.isOpen('install.details') && app.isOpen('install.add')
  const stale = (scope: 'global' | 'project') => skills.some((copy) => copy.status === 'stale' && copy.scope === scope)
  const notices = [
    cli.status === 'stale' ? (skills.length ? 'A newer release of the CLI and its Skill is available.' : 'A newer CLI is available.') : null,
    stale('project') ? 'This project’s Skill is outdated.' : null,
    stale('global') ? 'The shared Skill is outdated.' : null
  ].filter(Boolean)
  function nextStep(): VNode | null {
    if (plan || conflict) return null
    if (missing) return adding ? null : actions(button('Install CLI', { kind: 'primary', disabled: !ready, onPress: () => app.reviewInstall(false) }))
    if (notices.length) return muted(notices.join(' '))
    if (!app.state.capabilities?.skillOnlyInstall && !skills.length) return muted('Update the CLI to manage individual Skills.')
    if (!skills.length) return addAgents(app, state!, locked)
    // The alert below says what is wrong; a line calling everything fine would contradict it.
    if (stray.length) return null
    return cli.status === 'current' ? h('p', { class: 'healthy' }, 'Everything is up to date.') : muted('The Skill matches the CLI. No release check on record.')
  }
  return h(
    'div', { class: 'stack-lg' },
    installBusy ? busy(installBusy) : null,
    error ? callout('warning', null, h('p', null, error)) : null,
    planError ? failureNote(planError) : null,
    plan ? planCard(app, plan) : null,
    operation ? operationCard(app, operation) : null,
    h('section', { class: 'card install-summary' },
      h('div', { class: 'stack-sm' }, muted(context), h('h2', { class: 'label' }, workspace.location === 'none' ? 'No project focused' : orUnknown(workspace.name))),
      workspace.location !== 'local' && workspace.note ? muted(workspace.note) : null,
      h('hr'),
      h('p', null, h('strong', null, 'CLI '), missing ? 'Not installed' : `${orUnknown(version)} · Shared by all projects`),
      h('p', null, h('strong', null, 'Skill '), scope),
      tools.length ? callout('warning', tools[0]!.name === 'node' ? 'Node.js is needed first' : 'npm is needed first',
        tools.map((item) => h('p', null, item.note ?? `${item.name} was not found.`))) : null,
      conflict ? callout('warning', null, h('p', null, state.warnings[0] ?? cli.statusText)) : null,
      nextStep(),
      stray.length && !missing && !plan ? strayNote(app, state, stray) : null
    )
  )
}

/** The short answer to whether the installation is sound, in the order the header raises problems. */
export function installVerdict(state: InstallState): SectionValue {
  const { cli, skills } = state
  if (cli.status === 'missing') return { text: 'Not installed', tone: 'quiet' }
  if (cli.status === 'conflict' || cli.status === 'unreadable') return { text: 'Problem', tone: 'caution' }
  if (cli.status === 'stale' || skills.some((copy) => copy.status === 'stale')) return { text: 'Outdated', tone: 'caution' }
  if (skills.length === 0) return { text: 'No Skill', tone: 'caution' }
  if (strayCopies(state).length) return { text: 'Needs a look', tone: 'caution' }
  return { text: 'Yes', tone: 'good' }
}

/** Locations, copies, prerequisites and the by-hand controls, for the person who wants them. */
export function installDetails(app: App): VNode | null {
  const { installState: state, installBusy, plan, operation } = app.state
  if (!state) return null
  const locked = installBusy !== null || operation?.status === 'running' || !!plan
  return disclosure(app, 'install.details', 'Is OrcaCompass installed correctly?', () => details(app, state, locked), false, installVerdict(state))
}
