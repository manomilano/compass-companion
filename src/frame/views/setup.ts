// Setup: what is installed, then how OrcaCompass is set to route, on one page. The two halves keep
// their own rules: nothing installs without a confirmed plan, and settings stay a draft until Save.
import type { App } from '../app.ts'
import { h, type VNode } from '../vnode.ts'
import { installDetails, installSummary } from './install.ts'
import { settingsSections } from './settings.ts'

export function setupTab(app: App): VNode {
  const state = app.state.installState
  return h(
    'div',
    { class: 'stack-lg' },
    installSummary(app),
    // Preferences belong to an installed CLI; before that there is nothing to read or save.
    state && state.cli.status !== 'missing' ? settingsSections(app) : null,
    installDetails(app)
  )
}
