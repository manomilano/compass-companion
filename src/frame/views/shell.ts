// The whole panel: the masthead, the tabs and the open tab. The masthead is written the way
// OrcaCompass writes itself: its mark, the name in the display face, the version in the code face.
import type { InstallState } from '../../shared/types.ts'
import { outdatedKeys, TAB_IDS, type App, type TabId } from '../app.ts'
import { STATUS_LABEL, type Tone } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { agentsTab } from './agents.ts'
import { installTab } from './install.ts'
import { badge } from './parts.ts'
import { routingTab } from './routing.ts'
import { settingsTab } from './settings.ts'

const TAB_LABEL: Record<TabId, string> = { install: 'Install', overview: 'Agents', routing: 'Routing', settings: 'Settings' }

/** The one-word answer to "is my installation fine?". */
export function headline(state: InstallState): { tone: Tone; label: string } {
  const { cli, skills } = state
  if (cli.status === 'missing') return { tone: 'neutral', label: 'Not installed' }
  if (cli.status === 'conflict' || cli.status === 'unreadable') return { tone: 'danger', label: STATUS_LABEL[cli.status] }
  const outdated = outdatedKeys(state).length
  if (outdated) return { tone: 'warning', label: outdated === 1 ? '1 update' : `${outdated} updates` }
  if (skills.some((copy) => copy.status !== 'current')) return { tone: 'warning', label: 'Check Skills' }
  if (skills.length === 0) return { tone: 'warning', label: 'No Skill' }
  return state.update.latest === null ? { tone: 'neutral', label: 'Installed' } : { tone: 'success', label: 'Up to date' }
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
  const again = app.refreshFor()
  return h(
    'header',
    { class: 'mast' },
    h('img', { class: 'mast-mark', src: 'mark.svg', alt: '', width: '40', height: '40' }),
    h(
      'div',
      { class: 'mast-text' },
      h('h1', { class: 'mast-title' }, 'Compass Companion'),
      h('p', { class: 'mast-sub' }, h('span', { class: 'mast-name' }, 'OrcaCompass'), version ? h('span', { class: 'mast-version' }, version) : null, status ? badge(status.tone, status.label) : null)
    ),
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
    TAB_IDS.map((id) =>
      h('button', { type: 'button', role: 'tab', class: 'tab', id: `tab-${id}`, 'data-tab': id, 'aria-selected': String(id === current), tabindex: id === current ? '0' : '-1', onclick: () => app.openTab(id), onkeydown: move }, TAB_LABEL[id])
    )
  )
}

function body(app: App): VNode {
  const tab = app.state.tab
  return tab === 'overview' ? agentsTab(app) : tab === 'routing' ? routingTab(app) : tab === 'settings' ? settingsTab(app) : installTab(app)
}

export function panel(app: App): VNode {
  const tab = app.state.tab
  // The tab is the key, so switching tabs draws a fresh page instead of morphing one into another.
  return h('div', { class: 'panel' }, masthead(app), tabs(app), h('main', { class: 'tab-body', role: 'tabpanel', 'aria-labelledby': `tab-${tab}`, key: tab }, body(app)))
}
