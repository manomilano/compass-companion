// Compass Companion: a community sidebar panel for OrcaCompass. No build step: Orca strips the
// types and compiles the JSX when the panel loads. The panel only draws; src/worker.ts does the work.
import { host, on, read, set, Stack, Tab, Tabs, type PanelContext } from 'orca'
import './protocol.ts'
import { InstallTab } from './ui/install.tsx'
import { Masthead } from './ui/masthead.tsx'
import { OverviewTab } from './ui/overview.tsx'
import { RoutingTab } from './ui/routing.tsx'
import { SettingsTab } from './ui/settings.tsx'
import { draft, historyData, keyOf, loadCapabilities, loadHistory, loadOverview, loadRouting, loadSettings, overviewData, switchWorkspace, tab, TAB_IDS, type TabId } from './ui/state.ts'

/** The saved tab, unless it names one this version no longer has. */
function currentTab(): TabId {
  const saved = read(tab)
  return TAB_IDS.includes(saved) ? saved : 'install'
}

/** Opening a tab loads its data once; after that only its own Refresh does. */
function openTab(next: TabId): void {
  set(tab, next)
  // Agents and Routing draw the same status answer, read once.
  if (next === 'overview' && read(overviewData) === null) void loadOverview()
  if (next === 'routing') {
    if (read(overviewData) === null) void loadRouting()
    else if (read(historyData) === null) void loadHistory()
  }
  if (next === 'settings' && read(draft) === null) void loadSettings()
}

/** Runs once before the first render. Opening the panel only reads: it never installs or checks npm. */
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(on('workspace.changed', ({ context }) => switchWorkspace(keyOf(context))))
  void host
    .call('workspace.readContext')
    .then((context) => keyOf(context))
    .catch(() => 'none')
    .then((key) => {
      // The event above may already have delivered the same key; switching to it again does nothing.
      switchWorkspace(key)
    })
  void loadCapabilities()
  const current = currentTab()
  if (current === 'overview') void loadOverview()
  if (current === 'routing') void loadRouting()
  if (current === 'settings') void loadSettings()
}

export default function Panel() {
  return (
    <Stack gap="md">
      <Masthead tab={currentTab()} />
      <Tabs label="Compass Companion sections" value={currentTab()} onChange={(value) => openTab(value as TabId)}>
        <Tab value="install" label="Install">
          <InstallTab />
        </Tab>
        <Tab value="overview" label="Agents">
          <OverviewTab />
        </Tab>
        <Tab value="routing" label="Routing">
          <RoutingTab />
        </Tab>
        <Tab value="settings" label="Settings">
          <SettingsTab />
        </Tab>
      </Tabs>
    </Stack>
  )
}
