// Panel state and the actions that change it. The panel only draws and asks: everything it
// knows comes from the plugin's worker through `bridge`, and every action that awaits the worker
// checks it is still wanted before storing the answer.
import type { PluginRequests } from 'orca'
import { cloneValues, defaultDraft, describeChanges, type SettingsDraft } from '../shared/settings.ts'
import type {
  Capabilities,
  Demand,
  Failure,
  InstallState,
  Level,
  OperationState,
  Overview,
  Plan,
  PlanRequest,
  Result,
  RoutePreview,
  RoutePreviewRequest,
  Scope,
  SettingsPreview,
  SettingsSnapshot,
  Tier,
  WorkerDetail,
  WorkerHistory
} from '../shared/types.ts'

export const TAB_IDS = ['install', 'overview', 'routing', 'settings'] as const
export type TabId = (typeof TAB_IDS)[number]

export type RequestName = keyof PluginRequests
export type RequestInput<N extends RequestName> = PluginRequests[N] extends { input: infer I } ? I : undefined
export type RequestOutput<N extends RequestName> = PluginRequests[N] extends { output: infer O } ? O : never

/** What Orca tells a panel about the focused workspace. The id is not always given to a page. */
export type WorkspaceContext = { workspaceId?: string; displayName?: string; branch?: string } | null

/** Everything the panel needs from Orca. The real one wraps `window.orca`; tests pass a stand-in. */
export interface Bridge {
  request<N extends RequestName>(name: N, input: RequestInput<N>, timeoutMs: number): Promise<RequestOutput<N>>
  /** The focused workspace, or null when there is none. */
  readContext(): Promise<WorkspaceContext>
  onWorkspaceChanged(handler: (context: WorkspaceContext) => void): void
  /** The tab that was open last time, kept on this computer only. */
  loadTab(): string | null
  saveTab(tab: string): void
}

export interface State {
  tab: TabId
  /** What the panel last saw focused; only ever compared with itself, to notice a switch. */
  workspaceKey: string
  /** The time relative dates are written against; moved forward by the page's clock. */
  now: number
  /** Which collapsible sections the person opened or closed, by id. */
  open: Record<string, boolean>

  installState: InstallState | null
  installBusy: string | null
  installError: string | null
  selected: string[]
  plan: Plan | null
  planError: Failure | null
  operation: OperationState | null
  newScope: Scope
  newAgents: string[]
  confirmCheck: boolean
  /** Why the last Check for updates did not complete; kept across the reload that follows it. */
  checkNote: string | null

  capabilities: Capabilities | null
  overview: Overview | null
  overviewBusy: boolean
  overviewError: Failure | null
  /** The agent whose usage windows are open on the Agents tab. */
  agentFocus: string | null

  snapshot: SettingsSnapshot | null
  draft: SettingsDraft | null
  settingsBusy: string | null
  settingsError: Failure | null
  settingsNotes: string[]
  settingsPreview: SettingsPreview | null
  billingAccepted: boolean
  confirmReset: boolean
  newBan: string

  routes: Record<string, Result<RoutePreview>>
  routeBusy: string | null
  needCoding: Level
  needAgentic: Level
  needReasoning: Level
  needDemand: Demand | 'default'
  /** The row open in the routing table: a tier, or `custom`. */
  routeFocus: string | null

  history: WorkerHistory | null
  historyBusy: boolean
  historyError: Failure | null
  /** The row open in the worker history. */
  workerFocus: string | null
  /** What Orca said each opened worker ran with, by row key. */
  workerDetails: Record<string, Result<WorkerDetail>>
}

/** Enough to tell one focused workspace from the next: its id, or else its name and branch. */
export function keyOf(context: WorkspaceContext | undefined): string {
  if (!context) return 'none'
  return context.workspaceId ?? `${context.displayName ?? ''}@${context.branch ?? ''}`
}

function failure(error: unknown): Failure {
  const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : ''
  if (code === 'timeout') return { code: 'timeout', message: 'The plugin’s worker did not answer in time. Try again.' }
  return { code: 'spawn_failed', message: `The plugin’s worker could not answer${code ? ` (${code})` : ''}. Try again.` }
}

/** Row keys of the components table: the CLI, then one per Skill copy. */
export function rowKeys(state: InstallState): string[] {
  return ['cli', ...state.skills.map((copy) => `copy|${copy.key}`)]
}

/**
 * What Update all covers: the CLI when a newer release is known, and copies that are plainly
 * older. Edited, unversioned or newer copies are only ever replaced when selected by hand.
 */
export function outdatedKeys(state: InstallState): string[] {
  return [...(state.cli.status === 'stale' ? ['cli'] : []), ...state.skills.filter((copy) => copy.status === 'stale').map((copy) => `copy|${copy.key}`)]
}

/** A copy is refreshed for every agent that reads it, which is what the installer does anyway. */
function requestFrom(state: InstallState, keys: string[], withCli: boolean): PlanRequest {
  const copies = state.skills.filter((copy) => keys.includes(`copy|${copy.key}`))
  return { workspaceKey: state.workspace.key, cli: withCli, copies: copies.map((copy) => ({ key: copy.key, agentIds: [] })), install: null }
}

export class App {
  readonly state: State
  private readonly bridge: Bridge
  private readonly listeners: (() => void)[] = []
  private installTicket = 0
  private overviewFlight: Promise<void> | null = null

  constructor(bridge: Bridge, now: number) {
    this.bridge = bridge
    const saved = bridge.loadTab()
    this.state = {
      tab: TAB_IDS.includes(saved as TabId) ? (saved as TabId) : 'install',
      workspaceKey: 'unknown',
      now,
      open: {},
      installState: null,
      installBusy: null,
      installError: null,
      selected: [],
      plan: null,
      planError: null,
      operation: null,
      newScope: 'global',
      newAgents: [],
      confirmCheck: false,
      checkNote: null,
      capabilities: null,
      overview: null,
      overviewBusy: false,
      overviewError: null,
      agentFocus: null,
      snapshot: null,
      draft: null,
      settingsBusy: null,
      settingsError: null,
      settingsNotes: [],
      settingsPreview: null,
      billingAccepted: false,
      confirmReset: false,
      newBan: '',
      routes: {},
      routeBusy: null,
      needCoding: 'mid',
      needAgentic: 'low',
      needReasoning: 'low',
      needDemand: 'default',
      routeFocus: null,
      history: null,
      historyBusy: false,
      historyError: null,
      workerFocus: null,
      workerDetails: {}
    }
  }

  /** Called after every change, so the page can draw again. */
  subscribe(listener: () => void): void {
    this.listeners.push(listener)
  }

  /** Changes the state and says so. Views call it for plain field edits. */
  set(change: Partial<State>): void {
    Object.assign(this.state, change)
    for (const listener of this.listeners) listener()
  }

  /** Runs once. Opening the panel only reads: it never installs or checks npm. */
  start(): void {
    this.bridge.onWorkspaceChanged((context) => this.switchWorkspace(keyOf(context)))
    void this.bridge
      .readContext()
      .then((context) => keyOf(context))
      .catch(() => 'none')
      // The event above may already have delivered the same key; switching to it again does nothing.
      .then((key) => this.switchWorkspace(key))
    void this.loadCapabilities()
    const tab = this.state.tab
    if (tab === 'overview') void this.loadOverview()
    if (tab === 'routing') void this.loadRouting()
    if (tab === 'settings') void this.loadSettings()
  }

  /** Opening a tab loads its data once; after that only Refresh does. */
  openTab(next: TabId): void {
    this.bridge.saveTab(next)
    this.set({ tab: next })
    const state = this.state
    // Agents and Routing draw the same status answer, read once.
    if (next === 'overview' && state.overview === null) void this.loadOverview()
    if (next === 'routing') {
      if (state.overview === null) void this.loadRouting()
      else if (state.history === null) void this.loadHistory()
    }
    if (next === 'settings' && state.draft === null) void this.loadSettings()
  }

  isOpen(id: string, byDefault = false): boolean {
    return this.state.open[id] ?? byDefault
  }

  toggle(id: string, byDefault = false): void {
    this.set({ open: { ...this.state.open, [id]: !this.isOpen(id, byDefault) } })
  }

  /** Whether the settings draft differs from what was read. */
  settingsDirty(): boolean {
    const { snapshot, draft } = this.state
    return snapshot !== null && draft !== null && describeChanges(snapshot.values, draft).length > 0
  }

  /** What Refresh reads again on the open tab, and when it has to wait. */
  refreshFor(): { tooltip: string; disabled: boolean; run: () => void } {
    const state = this.state
    if (state.tab === 'overview') return { tooltip: 'Read agents and usage again', disabled: state.overviewBusy, run: () => void this.loadOverview() }
    if (state.tab === 'routing') return { tooltip: 'Read routes and workers again', disabled: state.overviewBusy || state.historyBusy, run: () => void this.loadRouting() }
    if (state.tab === 'settings') {
      const dirty = this.settingsDirty()
      return { tooltip: dirty ? 'Save or discard your changes first' : 'Read the settings again', disabled: state.settingsBusy !== null || dirty, run: () => void this.loadSettings() }
    }
    return { tooltip: 'Read again what is installed', disabled: state.installBusy !== null || state.operation?.status === 'running', run: () => void this.loadInstall(false) }
  }

  /** A workspace switch: nothing read for the old project may stay on screen. */
  switchWorkspace(key: string): void {
    if (this.state.workspaceKey === key) return
    this.installTicket += 1
    this.set({ workspaceKey: key, installState: null, selected: [], plan: null, planError: null, newAgents: [] })
    void this.loadInstall(false)
  }

  async loadInstall(inventory: boolean): Promise<void> {
    const ticket = ++this.installTicket
    this.set({ installBusy: inventory ? 'Asking the Skill installer which agents use each copy…' : 'Reading what is installed…', installError: null })
    try {
      const state = await this.bridge.request('install.state', { inventory }, 120_000)
      // A newer read started: after a workspace switch, or a second Refresh.
      if (ticket !== this.installTicket) return
      const rows = new Set(rowKeys(state))
      this.set({ installState: state, selected: this.state.selected.filter((key) => rows.has(key)) })
    } catch (error) {
      if (ticket === this.installTicket) this.set({ installError: failure(error).message })
    } finally {
      if (ticket === this.installTicket) this.set({ installBusy: null })
    }
  }

  async checkForUpdates(): Promise<void> {
    this.set({ confirmCheck: false, checkNote: null, installBusy: 'Asking npm for the latest release…' })
    let note: string | null = null
    try {
      const answer = await this.bridge.request('install.check', undefined, 90_000)
      if (!answer.ok) note = `The check did not complete: ${answer.error.message} Versions shown are from the last recorded check.`
    } catch (error) {
      note = failure(error).message
    }
    await this.loadInstall(false)
    this.set({ checkNote: note })
  }

  /** Skill steps name their agents, so the installer's inventory is read before a plan is built. */
  private async withAgents(keys: string[]): Promise<InstallState | null> {
    const needs = keys.some((key) => key.startsWith('copy|'))
    if (needs && this.state.installState?.knownAgents === null) await this.loadInstall(true)
    return this.state.installState
  }

  private async propose(request: PlanRequest): Promise<void> {
    this.set({ plan: null, planError: null, installBusy: 'Preparing the operation…' })
    const focused = this.state.workspaceKey
    try {
      const answer = await this.bridge.request('install.plan', request, 120_000)
      // A plan for a project that is no longer in front is never offered.
      if (focused !== this.state.workspaceKey) return
      this.set(answer.ok ? { plan: answer.value } : { planError: answer.error })
    } catch (error) {
      this.set({ planError: failure(error) })
    } finally {
      this.set({ installBusy: null })
    }
  }

  async reviewSelected(): Promise<void> {
    const keys = this.state.selected
    const state = await this.withAgents(keys)
    if (!state) return
    await this.propose(requestFrom(state, keys, keys.includes('cli')))
  }

  async reviewAll(): Promise<void> {
    const before = this.state.installState
    if (!before) return
    const state = await this.withAgents(outdatedKeys(before))
    if (!state) return
    const keys = outdatedKeys(state)
    await this.propose(requestFrom(state, keys, keys.includes('cli')))
  }

  async reviewInstall(): Promise<void> {
    const state = this.state.installState
    if (!state) return
    const { newAgents, newScope } = this.state
    await this.propose({
      workspaceKey: state.workspace.key,
      cli: state.cli.status === 'missing',
      copies: [],
      install: newAgents.length ? { scope: newScope, agentIds: newAgents } : null
    })
  }

  async reviewRetry(): Promise<void> {
    const current = this.state.operation
    if (!current) return
    this.set({ planError: null })
    try {
      const answer = await this.bridge.request('install.retry', { operationId: current.id }, 60_000)
      this.set(answer.ok ? { plan: answer.value, operation: null } : { planError: answer.error })
    } catch (error) {
      this.set({ planError: failure(error) })
    }
  }

  private async follow(operationId: string): Promise<void> {
    let revision = -1
    for (;;) {
      let answer: Result<{ operation: OperationState; revision: number }>
      try {
        answer = await this.bridge.request('install.wait', { operationId, revision }, 60_000)
      } catch (error) {
        this.set({ planError: failure(error) })
        break
      }
      if (!answer.ok) {
        this.set({ planError: answer.error })
        break
      }
      revision = answer.value.revision
      this.set({ operation: answer.value.operation })
      if (answer.value.operation.status !== 'running') break
    }
    this.set({ selected: [] })
    await this.loadInstall(false)
  }

  async runPlan(): Promise<void> {
    const confirmed = this.state.plan
    if (!confirmed) return
    this.set({ plan: null, planError: null })
    try {
      const answer = await this.bridge.request('install.run', { planId: confirmed.id }, 60_000)
      if (!answer.ok) {
        this.set({ planError: answer.error })
        return
      }
      this.set({ operation: answer.value })
      await this.follow(answer.value.id)
    } catch (error) {
      this.set({ planError: failure(error) })
    }
  }

  async cancelOperation(): Promise<void> {
    const current = this.state.operation
    if (!current) return
    try {
      await this.bridge.request('install.cancel', { operationId: current.id }, 60_000)
    } catch (error) {
      this.set({ planError: failure(error) })
    }
  }

  async loadCapabilities(): Promise<void> {
    try {
      this.set({ capabilities: await this.bridge.request('compass.capabilities', undefined, 30_000) })
    } catch {
      this.set({ capabilities: null })
    }
  }

  /** One status read at a time: a second caller waits for the one already on its way. */
  loadOverview(): Promise<void> {
    this.overviewFlight ??= this.readOverview().finally(() => {
      this.overviewFlight = null
    })
    return this.overviewFlight
  }

  private async readOverview(): Promise<void> {
    this.set({ overviewBusy: true, overviewError: null })
    try {
      const answer = await this.bridge.request('compass.overview', undefined, 120_000)
      this.set(answer.ok ? { overview: answer.value } : { overviewError: answer.error })
    } catch (error) {
      this.set({ overviewError: failure(error) })
    } finally {
      this.set({ overviewBusy: false })
    }
  }

  async loadHistory(): Promise<void> {
    if (this.state.historyBusy) return
    this.set({ historyBusy: true, historyError: null })
    try {
      const answer = await this.bridge.request('history.read', undefined, 90_000)
      this.set({ history: answer, ...(answer.entries.some((entry) => entry.key === this.state.workerFocus) ? {} : { workerFocus: null }) })
    } catch (error) {
      this.set({ historyError: failure(error) })
    } finally {
      this.set({ historyBusy: false })
    }
  }

  /** The Routing tab: the status first, because the history joins the routes it reports. */
  async loadRouting(): Promise<void> {
    await this.loadOverview()
    await this.loadHistory()
  }

  /** Opens a row of the history. Orca is asked for the model only when no route on record names it. */
  focusWorker(key: string | null): void {
    this.set({ workerFocus: key })
    const entry = key === null ? undefined : this.state.history?.entries.find((item) => item.key === key)
    if (!entry || !entry.dispatchId || entry.route?.model || this.state.workerDetails[entry.key]) return
    const store = (answer: Result<WorkerDetail>) => this.set({ workerDetails: { ...this.state.workerDetails, [entry.key]: answer } })
    void this.bridge.request('history.detail', { dispatchId: entry.dispatchId }, 30_000).then(store, (error: unknown) => store({ ok: false, error: failure(error) }))
  }

  private adopt(next: SettingsSnapshot): void {
    this.set({ snapshot: next, draft: cloneValues(next.values), settingsPreview: null, billingAccepted: false, confirmReset: false })
  }

  async loadSettings(): Promise<void> {
    this.set({ settingsBusy: 'Reading the settings…', settingsError: null, settingsNotes: [] })
    try {
      const answer = await this.bridge.request('settings.read', undefined, 120_000)
      if (answer.ok) this.adopt(answer.value)
      else this.set({ settingsError: answer.error })
    } catch (error) {
      this.set({ settingsError: failure(error) })
    } finally {
      this.set({ settingsBusy: null })
    }
  }

  editDraft(change: (current: SettingsDraft) => SettingsDraft): void {
    const current = this.state.draft
    if (!current) return
    // No key may be undefined: a request with one is refused by the host as not JSON.
    // A changed draft needs a fresh review before it can be saved.
    this.set({ draft: change(current), settingsPreview: null, billingAccepted: false })
  }

  discardDraft(): void {
    const current = this.state.snapshot
    if (current) this.adopt(current)
    this.set({ settingsError: null, settingsNotes: [] })
  }

  resetDraft(): void {
    const current = this.state.snapshot
    if (!current) return
    this.set({ draft: defaultDraft(current), settingsPreview: null, billingAccepted: false, confirmReset: false })
  }

  async reviewSettings(): Promise<void> {
    const current = this.state.draft
    if (!current) return
    this.set({ settingsBusy: 'Checking the changes…', settingsError: null })
    try {
      const answer = await this.bridge.request('settings.preview', { draft: current }, 120_000)
      this.set(answer.ok ? { settingsPreview: answer.value } : { settingsError: answer.error })
    } catch (error) {
      this.set({ settingsError: failure(error) })
    } finally {
      this.set({ settingsBusy: null })
    }
  }

  async saveSettings(): Promise<void> {
    const { draft, snapshot } = this.state
    if (!draft || !snapshot) return
    this.set({ settingsBusy: 'Saving through OrcaCompass…', settingsError: null })
    try {
      const answer = await this.bridge.request('settings.save', { draft, fingerprint: snapshot.fingerprint }, 120_000)
      if (answer.ok) {
        this.adopt(answer.value.snapshot)
        this.set({ settingsNotes: answer.value.notes })
      } else this.set({ settingsError: answer.error })
    } catch (error) {
      this.set({ settingsError: failure(error) })
    } finally {
      this.set({ settingsBusy: null })
    }
  }

  async previewRoute(label: string, request: RoutePreviewRequest): Promise<void> {
    this.set({ routeBusy: label })
    let answer: Result<RoutePreview>
    try {
      answer = await this.bridge.request('route.preview', request, 120_000)
    } catch (error) {
      answer = { ok: false, error: failure(error) }
    }
    this.set({ routes: { ...this.state.routes, [label]: answer }, routeBusy: null })
  }

  /** Opens a row of the routing table and asks for its dry run once. */
  focusRoute(label: string | null): void {
    this.set({ routeFocus: label })
    if (label === null || label === 'custom' || this.state.routes[label] || this.state.routeBusy !== null) return
    void this.previewRoute(label, { tier: label as Tier })
  }

  /** A dry run for needs the person picked, shown as its own row of the routing table. */
  previewCustom(): void {
    const { needCoding, needAgentic, needReasoning, needDemand } = this.state
    this.set({ routeFocus: 'custom' })
    void this.previewRoute('custom', { needs: { coding: needCoding, agentic: needAgentic, reasoning: needReasoning }, ...(needDemand === 'default' ? {} : { demand: needDemand }) })
  }
}
