import type { InstallState } from '../../shared/types.ts'
import { strayCopies, TAB_IDS, type App, type TabId } from '../app.ts'
import { STATUS_LABEL, type Tone } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { agentsTab } from './agents.ts'
import { historyTab } from './history.ts'
import { modelsTab } from './models.ts'
import { actions, badge, button, callout } from './parts.ts'
import { pendingBar } from './settings.ts'
import { setupTab } from './setup.ts'

const TAB_LABEL: Record<TabId, string> = { overview: 'Agents', models: 'Models', history: 'History', setup: 'Setup' }

/** Summarize the installation without relying on color. */
export function headline(state: InstallState): { tone: Tone; label: string; opens?: TabId } {
  const { cli, skills } = state
  if (cli.status === 'missing') return { tone: 'neutral', label: 'Not installed' }
  if (cli.status === 'conflict' || cli.status === 'unreadable') return { tone: 'danger', label: STATUS_LABEL[cli.status] }
  // A release is the CLI and its Skill together, so one line names both when copies follow it.
  const together = cli.status === 'stale' && skills.some((copy) => copy.status === 'current' || copy.status === 'stale')
  const updates = [
    cli.status === 'stale' ? `${together ? 'CLI and Skill' : 'CLI'} ${cli.reportedVersion ?? cli.installedVersion} → ${state.update.latest}` : null,
    cli.status !== 'stale' && skills.some((copy) => copy.status === 'stale') ? 'Skill outdated' : null
  ].filter(Boolean)
  if (updates.length) return { tone: 'warning', label: updates.join(' · ') }
  if (skills.length === 0) return { tone: 'warning', label: 'No Skill' }
  // A copy that updates never reach means some agent follows a different Skill: say so up here.
  // Without a bundled Skill to compare with, the panel only knows that it cannot vouch for it.
  const stray = strayCopies(state).length
  if (stray) return { tone: 'warning', opens: 'setup', label: cli.bundledSkillVersion === null ? 'Skill needs a look' : stray === 1 ? 'Skill copy out of sync' : `${stray} Skill copies out of sync` }
  return cli.status !== 'current' ? { tone: 'neutral', label: 'Installed' } : { tone: 'success', label: 'Up to date' }
}

function refreshIcon(): VNode {
  return h(
    'svg',
    { viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M20 11a8 8 0 0 0-14.3-4.9L3 9' }),
    h('path', { d: 'M3 4v5h5' }),
    h('path', { d: 'M4 13a8 8 0 0 0 14.3 4.9L21 15' }),
    h('path', { d: 'M21 20v-5h-5' })
  )
}

function masthead(app: App): VNode {
  const state = app.state.installState
  const version = state ? (state.cli.reportedVersion ?? state.cli.installedVersion) : null
  const status = state ? headline(state) : null
  const checking = app.state.installBusy?.startsWith('Asking npm')
  const checked = app.state.checkedAt !== null && app.state.now - app.state.checkedAt < 30_000 && state?.cli.status === 'current'
  const again = app.refreshFor()
  const update = state && app.updateKeys(state).length > 0 && !['missing', 'conflict', 'unreadable'].includes(state.cli.status)
  const unavailable = !state || state.cli.status === 'missing' || !app.state.capabilities?.updateCheck
  const locked = !!app.state.installBusy || !!app.state.plan || app.state.operation?.status === 'running' || !!app.state.settingsBusy
  return h(
    'header',
    { class: 'mast' },
    // The project's one-colour mark, in the variant drawn for the theme in use.
    h('img', { class: 'mast-mark on-dark', src: 'mark-on-dark.svg', alt: '', width: '30', height: '30' }),
    h('img', { class: 'mast-mark on-light', src: 'mark-on-light.svg', alt: '', width: '30', height: '30' }),
    h('div', { class: 'mast-text' },
      h('h1', { class: 'mast-title' }, h('span', null, 'OrcaCompass'), version && state?.cli.status !== 'stale' ? h('span', { class: 'mast-version' }, version) : null),
      h('div', { role: 'status' }, !status ? (app.state.installError ? 'Unavailable' : 'Reading…')
        // The warning leads to the place that explains it and offers the way out.
        : status.opens
          ? h('button', { type: 'button', class: 'status-link', title: 'Open Setup to see what to do', onclick: () => app.openTab(status.opens!) }, badge(status.tone, status.label))
          : badge(status.tone, status.label))
    ),
    update
      ? button('Update', { kind: 'primary', small: true, disabled: locked, onPress: () => app.reviewAll() })
      : button(checking ? 'Checking…' : checked ? 'No updates' : 'Check for updates', { small: true, disabled: locked || unavailable || app.state.confirmCheck, title: unavailable ? 'Requires an installed CLI with update checks' : 'Ask npm for the latest release of the CLI and its Skill', onPress: () => app.requestCheck() }),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Refresh', title: again.tooltip, disabled: again.disabled, onclick: () => again.run() }, refreshIcon())
  )
}

function tabs(app: App): VNode {
  const current = app.state.tab
  const move = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = TAB_IDS[(TAB_IDS.indexOf(current) + step + TAB_IDS.length) % TAB_IDS.length]!
    app.openTab(next)
    // The newly selected tab takes the focus, as a tab list does.
    const list = (event.currentTarget as HTMLElement | null)?.parentElement
    queueMicrotask(() => (list?.querySelector(`[data-tab="${next}"]`) as HTMLElement | null)?.focus())
  }
  return h(
    'div',
    { class: 'tabs', role: 'tablist', 'aria-label': 'Compass Companion sections' },
    TAB_IDS.map((id) => {
      // Settings that are edited but not saved are flagged on their tab, wherever the person is.
      const unsaved = id === 'setup' && app.settingsDirty()
      const attention = id === 'setup' && !unsaved && !!app.state.installState && strayCopies(app.state.installState).length > 0
      return h(
        'button',
        { type: 'button', role: 'tab', class: 'tab', id: `tab-${id}`, 'data-tab': id, 'aria-selected': String(id === current), 'aria-label': unsaved ? `${TAB_LABEL[id]}, changes not applied yet` : attention ? `${TAB_LABEL[id]}, needs attention` : undefined, tabindex: id === current ? '0' : '-1', onclick: () => app.openTab(id), onkeydown: move },
        TAB_LABEL[id],
        unsaved || attention ? h('span', { class: 'tab-dot', 'aria-hidden': 'true' }) : null
      )
    })
  )
}

function body(app: App): VNode {
  const tab = app.state.tab
  return tab === 'overview' ? agentsTab(app) : tab === 'models' ? modelsTab(app) : tab === 'history' ? historyTab(app) : setupTab(app)
}

export function panel(app: App): VNode {
  const tab = app.state.tab
  // The tab is the key, so switching tabs draws a fresh page instead of morphing one into another.
  const { confirmCheck, checkNote, installState } = app.state
  return h('div', { class: 'panel' }, masthead(app), tabs(app),
    h('main', { class: 'tab-body', role: 'tabpanel', 'aria-labelledby': `tab-${tab}`, key: tab },
      confirmCheck ? callout('warning', installState?.update.configuredMode === 'off' ? 'Update checks are off' : 'Update preference unknown',
        h('p', null, 'Ask npm once and leave your settings unchanged?'),
        actions(button('Check once', { onPress: () => app.checkForUpdates() }), button('Keep off', { kind: 'ghost', onPress: () => app.set({ confirmCheck: false }) }))
      ) : null,
      checkNote ? callout('warning', null, h('p', null, checkNote), actions(button('Dismiss notice', { small: true, onPress: () => app.set({ checkNote: null }) }))) : null,
      body(app)
    ),
    pendingBar(app)
  )
}
