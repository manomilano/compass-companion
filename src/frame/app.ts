// Panel state and the actions that change it. The panel only draws and asks: everything it
// knows comes from the plugin's worker through `bridge`, and every action that awaits the worker
// checks it is still wanted before storing the answer.
import type { PluginRequests } from 'orca'
import { cloneValues, defaultDraft, describeChanges, type SettingsDraft } from '../shared/settings.ts'
import type {
  Axis,
  Capabilities,
  Demand,
  Failure,
  InstallState,
  Level,
  ModelRanking,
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
  SkillCopy,
  WorkerDetail,
  WorkerHistory
} from '../shared/types.ts'
import { workerStatus } from './format.ts'

export const STATUS_INTERVAL = 5 * 60_000
/**
 * How old the worker list may get while a worker is still in progress. The page's clock ticks
 * every 30 seconds, so a list this old is read again at the next tick: about twice a minute.
 */
export const WORKERS_INTERVAL = 20_000
/** What the Models table is ordered by. `score` strongest first is OrcaCompass's own order. */
export type ModelSort = { by: 'score' | 'cost'; direction: 'ascending' | 'descending' }
/** In the order people reach for them: what is running, what could run it, who has room, and the settings. */
export const TAB_IDS = ['history', 'models', 'overview', 'setup'] as const
/** The section of the Models tab that simulates a route request. */
export const SIMULATOR = 'models.simulate'
/** The section of Setup where models are blocked; its list of models is the ranking's. */
export const BLOCKED = 'settings.blocked'
/** The list of changes inside the bar that holds Save and Discard. */
export const PENDING = 'settings.pending'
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
  /** Puts text on the clipboard; false when the page is not allowed to. Absent where there is none. */
  copy?(text: string): Promise<boolean>
  /**
   * Opens a web page in the person's browser, from their own press. Orca may ask them first, and
   * they may say no. Absent where Orca has no browser to hand the page to.
   */
  open?(url: string): Promise<'opened' | 'cancelled' | 'failed'>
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
  /** What became of the last press on a Copy button. */
  copyNote: string | null
  /** A documentation page the browser could not be opened for. */
  linkFailed: string | null
  checkedAt: number | null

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
  /** The settings file changed outside the panel while an edit was open; the edit can no longer be saved. */
  settingsOutside: boolean
  /** When a change made outside the panel was last picked up without anyone pressing anything. */
  settingsSyncedAt: number | null
  settingsPreview: SettingsPreview | null
  billingAccepted: boolean
  confirmReset: boolean
  newBan: string

  /** The model ranking per axis, as far as each was asked for. */
  rankings: Partial<Record<Axis, ModelRanking>>
  rankingBusy: boolean
  rankingError: Failure | null
  modelAxis: Axis
  /** What the person typed to narrow the model list. */
  modelQuery: string
  modelSort: ModelSort
  /** The row open in the model list. */
  modelFocus: string | null

  /** The rating the simulator sends, as an orchestrating agent would rate a job. */
  needCoding: Level
  needAgentic: Level
  needReasoning: Level
  needDemand: Demand | 'default'
  /** OrcaCompass's answer to the last simulated request, and the request it answered. */
  simulation: Result<RoutePreview> | null
  simulated: RoutePreviewRequest | null
  simulating: boolean

  history: WorkerHistory | null
  historyBusy: boolean
  historyError: Failure | null
  /** The row open in the worker history. */
  workerFocus: string | null
  /** The one result the worker history is narrowed to, by its word; null shows every worker. */
  workerFilter: string | null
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

/** Selection keys: the CLI, then one per Skill copy. */
export function rowKeys(state: InstallState): string[] {
  return [...(state.cli.status === 'stale' ? ['cli'] : []), ...state.skills.map((copy) => `copy|${copy.key}`)]
}

/**
 * Skill copies the panel's own update never reaches: edited, unversioned, newer than the CLI or
 * unreadable. An agent that reads such a folder follows a different Skill than the others, so
 * these are raised, not tucked away.
 */
export function strayCopies(state: InstallState): SkillCopy[] {
  return state.skills.filter((copy) => copy.status !== 'current' && copy.status !== 'stale')
}

/**
 * What Update covers: the CLI when a newer release is known, and the Skill copies that follow it.
 * A release carries its own Skill, so a copy that matches today's CLI is updated with it instead
 * of being left one release behind. Edited, unversioned or newer copies are only ever replaced
 * when selected by hand.
 */
export function outdatedKeys(state: InstallState): string[] {
  const cli = state.cli.status === 'stale'
  const follows = state.skills.filter((copy) => copy.status === 'stale' || (cli && copy.status === 'current'))
  return [...(cli ? ['cli'] : []), ...follows.map((copy) => `copy|${copy.key}`)]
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
  private initial = true
  private requests = 0
  private lastRead = 0
  private installTicket = 0
  private overviewFlight: Promise<void> | null = null
  private rankingLoads = 0
  /** The settings file's fingerprint before any settings were read here, and the last one acted on. */
  private markBase: string | null = null
  private markActed: string | null = null
  private markFlight = false

  constructor(bridge: Bridge, now: number) {
    this.bridge = bridge
    this.state = {
      tab: 'history',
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
      copyNote: null,
      linkFailed: null,
      checkedAt: null,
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
      settingsOutside: false,
      settingsSyncedAt: null,
      settingsPreview: null,
      billingAccepted: false,
      confirmReset: false,
      newBan: '',
      rankings: {},
      rankingBusy: false,
      rankingError: null,
      modelAxis: 'coding',
      modelQuery: '',
      modelSort: { by: 'score', direction: 'descending' },
      modelFocus: null,
      simulation: null,
      simulated: null,
      simulating: false,
      needCoding: 'mid',
      needAgentic: 'low',
      needReasoning: 'low',
      needDemand: 'default',
      history: null,
      historyBusy: false,
      historyError: null,
      workerFocus: null,
      workerFilter: null,
      workerDetails: {}
    }
  }

  private async request<N extends RequestName>(name: N, input: RequestInput<N>, timeoutMs: number): Promise<RequestOutput<N>> {
    this.requests++
    try {
      return await this.bridge.request(name, input, timeoutMs)
    } finally {
      this.requests--
    }
  }

  /** The page's clock only moves twice a minute; an answer read after that is not from the future. */
  private atLeast(at: number): number {
    return Math.max(this.state.now, at)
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
  }

  /** Only refresh a visible view of things that move, never on top of another worker request. */
  tick(now: number, visible: boolean): void {
    if (!visible) return
    this.set({ now })
    const { tab, installState, operation, history } = this.state
    // Usage and workers move; the model ranking and the settings are read when asked for.
    if (tab !== 'overview' && tab !== 'history') return
    if (!installState || installState.cli.status === 'missing' || operation?.status === 'running') return
    if (this.requests || this.overviewFlight) return
    const statusDue = now - this.lastRead >= STATUS_INTERVAL
    if (tab === 'overview') {
      if (statusDue) void this.loadOverview()
      return
    }
    // The worker list follows a worker in progress closely, and is otherwise as patient as the status.
    if (!history) return
    const live = history.entries.some((entry) => workerStatus(entry).mark === 'live')
    if (now - history.fetchedAt < (live ? WORKERS_INTERVAL : STATUS_INTERVAL)) return
    // The routes come from the status, which is read again only when it is due itself.
    void (statusDue ? this.loadWorkers() : this.loadHistory())
  }

  /** Opening a tab loads its data once. */
  openTab(next: TabId): void {
    this.initial = false
    this.set({ tab: next, confirmCheck: false })
    const state = this.state
    // Without the CLI there is nothing to ask: every tab says so and Setup offers the install.
    if (state.installState?.cli.status === 'missing') return
    if (next === 'overview' && state.overview === null) void this.loadOverview()
    if (next === 'models') {
      // A release known not to rank models is not asked; the tab says so instead.
      if (!state.rankings[state.modelAxis] && state.capabilities?.ranking !== false) void this.loadRanking(state.modelAxis)
    }
    if (next === 'history') {
      // The history joins the routes of the last status read, so that comes first.
      if (state.overview === null) void this.loadWorkers()
      else if (state.history === null) void this.loadHistory()
    }
    if (next === 'setup' && state.installState && state.draft === null) void this.loadSettings()
  }

  isOpen(id: string, byDefault = false): boolean {
    return this.state.open[id] ?? byDefault
  }

  toggle(id: string, byDefault = false): void {
    this.set({ open: { ...this.state.open, [id]: !this.isOpen(id, byDefault) } })
    // Blocking picks from the models OrcaCompass lists, so nothing has to be typed.
    const { rankings, rankingBusy, capabilities, modelAxis } = this.state
    if (id === BLOCKED && this.isOpen(id) && !Object.keys(rankings).length && !rankingBusy && capabilities?.ranking !== false) void this.loadRanking(modelAxis)
  }

  /** A heading pressed again turns its order round; a new one starts where that column reads best. */
  sortModels(by: ModelSort['by']): void {
    const current = this.state.modelSort
    const first = by === 'cost' ? 'ascending' : 'descending'
    this.set({ modelSort: { by, direction: current.by === by ? (current.direction === 'ascending' ? 'descending' : 'ascending') : first } })
  }

  /** Whether the settings draft differs from what was read. */
  settingsDirty(): boolean {
    const { snapshot, draft } = this.state
    return snapshot !== null && draft !== null && describeChanges(snapshot.values, draft).length > 0
  }

  /** What Refresh reads again on the open tab, and when it has to wait. */
  refreshFor(): { tooltip: string; disabled: boolean; run: () => void } {
    const state = this.state
    if (state.tab === 'overview') return { tooltip: 'Refresh agents and usage', disabled: state.overviewBusy, run: () => void this.loadOverview() }
    if (state.tab === 'models') {
      return {
        tooltip: 'Refresh the model ranking',
        disabled: state.rankingBusy || state.overviewBusy,
        run: () => {
          this.set({ rankings: {} })
          void this.loadRanking(state.modelAxis)
        }
      }
    }
    if (state.tab === 'history') return { tooltip: 'Refresh the worker list', disabled: state.overviewBusy || state.historyBusy, run: () => void this.loadWorkers() }
    // Unsaved settings are the person's work: Refresh then reads only what is installed.
    const dirty = this.settingsDirty()
    return {
      tooltip: dirty ? 'Refresh installation only. Save or discard edits to refresh settings' : 'Refresh installation and settings',
      disabled: state.installBusy !== null || state.settingsBusy !== null || state.operation?.status === 'running',
      run: () => {
        void this.loadInstall(false)
        if (!dirty && state.installState?.cli.status !== 'missing') void this.loadSettings()
      }
    }
  }

  /** A workspace switch: nothing read for the old project may stay on screen. */
  switchWorkspace(key: string): void {
    if (this.state.workspaceKey === key) return
    this.installTicket += 1
    this.set({ workspaceKey: key, newScope: 'global', confirmCheck: false, installState: null, selected: [], plan: null, planError: null, newAgents: [] })
    void this.loadInstall(false)
  }

  async loadInstall(inventory: boolean): Promise<void> {
    const ticket = ++this.installTicket
    this.set({ installBusy: inventory ? 'Asking the Skill installer which agents use each copy…' : 'Reading what is installed…', installError: null, copyNote: null })
    try {
      const state = await this.request('install.state', { inventory }, 120_000)
      // A newer read started: after a workspace switch, or a second Refresh.
      if (ticket !== this.installTicket) return
      const rows = new Set(rowKeys(state))
      this.set({ installState: state, selected: this.state.selected.filter((key) => rows.has(key)) })
      if (this.state.capabilities?.cliVersion !== state.cli.installedVersion && !this.initial) void this.loadCapabilities()
      if (this.initial) this.openTab(state.cli.status === 'missing' ? 'setup' : 'history')
      // Setup was opened before this answer, or the CLI has just been installed.
      else if (this.state.tab === 'setup' && this.state.draft === null && !this.state.settingsBusy && state.cli.status !== 'missing') void this.loadSettings()
    } catch (error) {
      if (ticket === this.installTicket) {
        if (this.initial) this.openTab('setup')
        this.set({ installError: failure(error).message })
      }
    } finally {
      if (ticket === this.installTicket) this.set({ installBusy: null })
    }
  }

  /** Copies a ready-made request; the text stays on the page to select when copying is refused. */
  async copyText(text: string): Promise<void> {
    let done = false
    try {
      done = (await this.bridge.copy?.(text)) === true
    } catch {
      done = false
    }
    this.set({ copyNote: done ? 'Copied. Paste it into your coding agent’s chat.' : 'Could not copy from here. Select the text above and copy it.' })
  }

  /** Whether a link can be handed to the person's browser from here. */
  get opensLinks(): boolean {
    return this.bridge.open !== undefined
  }

  /** Opens a documentation page. A page that could not be opened is kept, to be shown as text. */
  async openLink(url: string): Promise<void> {
    let result: 'opened' | 'cancelled' | 'failed' = 'failed'
    try {
      result = (await this.bridge.open?.(url)) ?? 'failed'
    } catch {
      result = 'failed'
    }
    // Saying no to Orca's question is an answer, not a failure.
    this.set({ linkFailed: result === 'failed' ? url : null })
  }

  /** Opens the by-hand controls where the Skill can be reinstalled for one agent. */
  openReinstall(): void {
    this.set({ open: { ...this.state.open, 'install.details': true, 'install.add': true } })
  }

  requestCheck(): void {
    const mode = this.state.installState?.update.configuredMode
    if (mode !== 'notify' && mode !== 'auto') this.set({ confirmCheck: true })
    else void this.checkForUpdates()
  }

  async checkForUpdates(): Promise<void> {
    const confirmed = this.state.confirmCheck
    this.set({ confirmCheck: false, checkNote: null, checkedAt: null, installBusy: 'Asking npm for the latest release…' })
    let note: string | null = null
    try {
      const answer = await this.request('install.check', { confirmed }, 90_000)
      if ('confirm' in answer) {
        await this.loadInstall(false)
        this.set({ confirmCheck: true })
        return
      }
      if (!answer.ok) note = `The check did not complete: ${answer.error.message} Versions shown are from the last recorded check.`
    } catch (error) {
      note = failure(error).message
    }
    await this.loadInstall(false)
    this.set({ checkNote: note, checkedAt: note ? null : this.state.now })
  }

  /** Skill steps name their agents, so the installer's inventory is read before a plan is built. */
  private async withAgents(keys: string[]): Promise<InstallState | null> {
    const needs = keys.some((key) => key.startsWith('copy|'))
    const before = this.state.workspaceKey
    if (needs && this.state.installState?.knownAgents === null) await this.loadInstall(true)
    if (before !== this.state.workspaceKey || this.state.installError) return null
    return this.state.installState
  }

  private async propose(request: PlanRequest): Promise<void> {
    this.set({ plan: null, planError: null, installBusy: 'Preparing the operation…' })
    const focused = this.state.workspaceKey
    try {
      const answer = await this.request('install.plan', request, 120_000)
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

  updateKeys(state: InstallState): string[] {
    return outdatedKeys(state).filter((key) => key === 'cli' || this.state.capabilities?.skillOnlyInstall)
  }

  async reviewAll(): Promise<void> {
    const before = this.state.installState
    if (!before) return
    this.openTab('setup')
    const state = await this.withAgents(this.updateKeys(before))
    if (!state) return
    const keys = this.updateKeys(state)
    if (!keys.length) return
    await this.propose(requestFrom(state, keys, keys.includes('cli')))
  }

  async reviewInstall(includeAgents = true): Promise<void> {
    const state = this.state.installState
    if (!state) return
    const { newAgents, newScope } = this.state
    await this.propose({
      workspaceKey: state.workspace.key,
      cli: state.cli.status === 'missing',
      copies: [],
      install: includeAgents && newAgents.length ? { scope: newScope, agentIds: newAgents } : null
    })
  }

  async reviewRetry(): Promise<void> {
    const current = this.state.operation
    if (!current) return
    this.set({ planError: null })
    try {
      const answer = await this.request('install.retry', { operationId: current.id }, 60_000)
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
        answer = await this.request('install.wait', { operationId, revision }, 60_000)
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
    this.set({ selected: [], newAgents: [], overview: null, rankings: {}, simulation: null, simulated: null, checkedAt: null })
    await this.loadInstall(false)
    if (this.state.tab === 'overview') await this.loadOverview()
  }

  async runPlan(): Promise<void> {
    const confirmed = this.state.plan
    if (!confirmed) return
    this.set({ plan: null, planError: null, installBusy: 'Starting…' })
    try {
      const answer = await this.request('install.run', { planId: confirmed.id }, 60_000)
      if (!answer.ok) {
        this.set({ planError: answer.error, installBusy: null })
        return
      }
      this.set({ operation: answer.value, installBusy: null })
      await this.follow(answer.value.id)
    } catch (error) {
      this.set({ planError: failure(error) })
    }
    this.set({ installBusy: null })
  }

  async cancelOperation(): Promise<void> {
    const current = this.state.operation
    if (!current) return
    try {
      await this.request('install.cancel', { operationId: current.id }, 60_000)
    } catch (error) {
      this.set({ planError: failure(error) })
    }
  }

  async loadCapabilities(): Promise<void> {
    try {
      this.set({ capabilities: await this.request('compass.capabilities', undefined, 30_000) })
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
      const answer = await this.request('compass.overview', undefined, 120_000)
      if (!answer.ok) this.set({ overviewError: answer.error })
      else {
        const { installState, installBusy } = this.state
        this.set({ overview: answer.value, now: this.atLeast(answer.value.fetchedAt) })
        // A status read can reveal a cached release. Let the worker compare it with disk.
        const update = answer.value.update
        if (installState && !installBusy && update.latest && update.latest !== installState.update.latest) await this.loadInstall(false)
      }
    } catch (error) {
      this.set({ overviewError: failure(error) })
    } finally {
      this.lastRead = this.state.now
      this.set({ overviewBusy: false })
    }
  }

  async loadHistory(): Promise<void> {
    if (this.state.historyBusy) return
    this.set({ historyBusy: true, historyError: null })
    try {
      const answer = await this.request('history.read', undefined, 90_000)
      this.set({ history: answer, now: this.atLeast(answer.fetchedAt), ...(answer.entries.some((entry) => entry.key === this.state.workerFocus) ? {} : { workerFocus: null }) })
    } catch (error) {
      this.set({ historyError: failure(error) })
    } finally {
      this.set({ historyBusy: false })
    }
  }

  /** One axis of the model ranking. Each axis is OrcaCompass's own order, so each is asked for. */
  async loadRanking(axis: Axis): Promise<void> {
    this.rankingLoads += 1
    this.set({ rankingBusy: true, rankingError: null })
    // An answer for an axis the person has since left is kept, but its error is not shown.
    const shown = () => this.state.modelAxis === axis
    try {
      const answer = await this.request('models.read', { axis }, 60_000)
      if (answer.ok) this.set({ rankings: { ...this.state.rankings, [axis]: answer.value }, now: this.atLeast(answer.value.fetchedAt) })
      else if (shown()) this.set({ rankingError: answer.error })
    } catch (error) {
      if (shown()) this.set({ rankingError: failure(error) })
    } finally {
      this.rankingLoads -= 1
      this.set({ rankingBusy: this.rankingLoads > 0 })
    }
  }

  chooseAxis(axis: Axis): void {
    this.set({ modelAxis: axis, rankingError: null })
    if (!this.state.rankings[axis]) void this.loadRanking(axis)
  }

  /** The Workers tab: the status first, because the list joins the routes it reports. */
  async loadWorkers(): Promise<void> {
    await this.loadOverview()
    await this.loadHistory()
  }

  /** Narrows the history to one result, or shows every worker again. The same result twice clears it. */
  filterWorkers(label: string | null): void {
    const next = label === this.state.workerFilter ? null : label
    const open = this.state.history?.entries.find((entry) => entry.key === this.state.workerFocus)
    // A card for a row that is no longer listed would have nothing above it to belong to.
    this.set({ workerFilter: next, ...(open && next !== null && workerStatus(open).label !== next ? { workerFocus: null } : {}) })
  }

  /** Opens a row of the history. Orca is asked once per worker for its whole task and who started it. */
  focusWorker(key: string | null): void {
    this.set({ workerFocus: key })
    const entry = key === null ? undefined : this.state.history?.entries.find((item) => item.key === key)
    if (!entry || !entry.dispatchId || this.state.workerDetails[entry.key]) return
    const store = (answer: Result<WorkerDetail>) => this.set({ workerDetails: { ...this.state.workerDetails, [entry.key]: answer } })
    void this.request('history.detail', { dispatchId: entry.dispatchId }, 30_000).then(store, (error: unknown) => store({ ok: false, error: failure(error) }))
  }

  private adopt(next: SettingsSnapshot): void {
    this.set({ snapshot: next, draft: cloneValues(next.values), settingsPreview: null, billingAccepted: false, confirmReset: false, settingsOutside: false })
  }

  /**
   * Notices a settings change made by an agent or in a terminal, and brings the panel in line
   * with no button pressed. The page calls this every few seconds while it is in view; the look is
   * one small file read in the worker. An edit in progress is never thrown away: the person is
   * told and chooses.
   */
  async watchSettings(visible: boolean): Promise<void> {
    const before = this.state
    if (!visible || this.markFlight || !before.installState || before.installState.cli.status === 'missing') return
    if (before.settingsBusy || before.installBusy || before.plan || before.operation?.status === 'running') return
    this.markFlight = true
    let mark: string | null = null
    try {
      mark = (await this.bridge.request('settings.mark', undefined, 100_000)).mark
    } catch {
      mark = null
    } finally {
      this.markFlight = false
    }
    // A read or save that began meanwhile brings its own fingerprint; the next look compares again.
    if (mark === null || this.state.settingsBusy) return
    const known = this.state.snapshot?.fingerprint ?? this.markBase
    if (known === null) {
      this.markBase = mark
      return
    }
    if (mark === known) {
      // Changed back to what the panel shows: the edit in progress can be saved again.
      this.markActed = null
      if (this.state.settingsOutside) this.set({ settingsOutside: false })
      return
    }
    if (mark === this.markActed) return
    this.markActed = mark
    this.markBase = mark
    await this.settingsChangedOutside()
  }

  private async settingsChangedOutside(): Promise<void> {
    const { tab, snapshot, modelAxis } = this.state
    const routing = tab === 'overview'
    // What was worked out from the old settings is read again where it shows, and dropped elsewhere.
    this.set({ simulation: null, simulated: null, ...(routing || tab === 'history' ? {} : { overview: null }), ...(tab === 'models' ? {} : { rankings: {} }) })
    if (routing) void this.loadOverview()
    if (tab === 'models' && this.state.capabilities?.ranking !== false) void this.loadRanking(modelAxis)
    if (!snapshot) return
    if (this.settingsDirty()) {
      this.set({ settingsOutside: true })
      return
    }
    await this.loadSettings('The settings changed outside this panel. Reading them…')
    if (!this.state.settingsError) this.set({ settingsSyncedAt: this.state.now })
  }

  async loadSettings(busy = 'Reading the settings…'): Promise<void> {
    if (this.state.settingsBusy) return
    this.set({ settingsBusy: busy, settingsError: null, settingsNotes: [], settingsSyncedAt: null })
    try {
      const answer = await this.request('settings.read', undefined, 120_000)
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
    if (!current || this.state.settingsBusy) return
    // No key may be undefined: a request with one is refused by the host as not JSON.
    // A changed draft needs a fresh review before it can be saved.
    this.set({ draft: change(current), settingsPreview: null, billingAccepted: false, settingsNotes: [] })
  }

  discardDraft(): void {
    // What the panel read is out of date once the file changed outside: the saved settings are read again.
    if (this.state.settingsOutside) {
      this.set({ draft: this.state.snapshot ? cloneValues(this.state.snapshot.values) : null })
      void this.loadSettings()
      return
    }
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
      const answer = await this.request('settings.preview', { draft: current }, 120_000)
      this.set(answer.ok ? { settingsPreview: answer.value } : { settingsError: answer.error })
    } catch (error) {
      this.set({ settingsError: failure(error) })
    } finally {
      this.set({ settingsBusy: null })
    }
  }

  async saveSettings(): Promise<void> {
    const { draft, snapshot } = this.state
    if (!draft || !snapshot || this.state.settingsBusy) return
    if (!this.state.billingAccepted && describeChanges(snapshot.values, draft).some((change) => change.billing)) return
    this.set({ settingsBusy: 'Saving through OrcaCompass…', settingsError: null })
    try {
      const answer = await this.request('settings.save', { draft, fingerprint: snapshot.fingerprint }, 120_000)
      if (answer.ok) {
        this.adopt(answer.value.snapshot)
        this.set({ settingsNotes: answer.value.notes, overview: null, rankings: {}, simulation: null, simulated: null })
        if (snapshot.values.updateMode !== answer.value.snapshot.values.updateMode) await this.loadInstall(false)
      } else this.set({ settingsError: answer.error })
    } catch (error) {
      this.set({ settingsError: failure(error) })
    } finally {
      this.set({ settingsBusy: null })
    }
  }

  /** The request the simulator would send now: the needs and, unless left to OrcaCompass, the effort. */
  simulationRequest(): RoutePreviewRequest {
    const { needCoding, needAgentic, needReasoning, needDemand } = this.state
    return { needs: { coding: needCoding, agentic: needAgentic, reasoning: needReasoning }, ...(needDemand === 'default' ? {} : { demand: needDemand }) }
  }

  /** Sends OrcaCompass the rating an orchestrating agent would send, as a dry run, and keeps what it was for. */
  async simulate(): Promise<void> {
    if (this.state.simulating || !this.state.capabilities?.routeDryRun || !this.state.capabilities.routeNeeds) return
    const request = this.simulationRequest()
    this.set({ simulating: true })
    let answer: Result<RoutePreview>
    try {
      answer = await this.request('route.preview', request, 120_000)
    } catch (error) {
      answer = { ok: false, error: failure(error) }
    }
    this.set({ simulation: answer, simulated: request, simulating: false, ...(answer.ok ? { now: this.atLeast(answer.value.previewedAt) } : {}) })
  }
}
