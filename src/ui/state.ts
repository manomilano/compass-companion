// Panel state and the actions that change it. Components panels have no hooks: state lives in
// atoms, and every action that awaits the worker checks it is still wanted before storing.
import { atom, plugin, read, set, update } from 'orca'
import '../protocol.ts'
import { cloneValues, defaultDraft, type SettingsDraft } from '../shared/settings.ts'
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

export const TAB_IDS = ['install', 'overview', 'settings', 'routing'] as const
export type TabId = (typeof TAB_IDS)[number]

export const tab = atom<TabId>('tab', 'install', { persist: 'plugin' })
/** Identity of the focused workspace, as Orca last reported it. */
export const workspaceKey = atom<string>('unknown')

export const installState = atom<InstallState | null>(null)
export const installBusy = atom<string | null>(null)
export const installError = atom<string | null>(null)
export const selected = atom<string[]>([])
export const plan = atom<Plan | null>(null)
export const planError = atom<Failure | null>(null)
export const operation = atom<OperationState | null>(null)
export const newScope = atom<Scope>('global')
export const newAgents = atom<string[]>([])
export const confirmCheck = atom<boolean>(false)
/** Why the last Check for updates did not complete; kept across the reload that follows it. */
export const checkNote = atom<string | null>(null)

export const capabilities = atom<Capabilities | null>(null)
export const overviewData = atom<Overview | null>(null)
export const overviewBusy = atom<boolean>(false)
export const overviewError = atom<Failure | null>(null)

export const snapshot = atom<SettingsSnapshot | null>(null)
export const draft = atom<SettingsDraft | null>(null)
export const settingsBusy = atom<string | null>(null)
export const settingsError = atom<Failure | null>(null)
export const settingsNotes = atom<string[]>([])
export const settingsPreview = atom<SettingsPreview | null>(null)
export const billingAccepted = atom<boolean>(false)
export const confirmReset = atom<boolean>(false)
export const newBan = atom<string>('')

export const routes = atom<Record<string, Result<RoutePreview>>>({})
export const routeBusy = atom<string | null>(null)
export const needCoding = atom<Level>('mid')
export const needAgentic = atom<Level>('low')
export const needReasoning = atom<Level>('low')
export const needDemand = atom<Demand | 'default'>('default')

/** The row open in the routing table: a tier, or `custom`. */
export const routeFocus = atom<string | null>(null)
export const historyData = atom<WorkerHistory | null>(null)
export const historyBusy = atom<boolean>(false)
export const historyError = atom<Failure | null>(null)
/** The row open in the worker history. */
export const workerFocus = atom<string | null>(null)
/** What Orca said each opened worker ran with, by row key. */
export const workerDetails = atom<Record<string, Result<WorkerDetail>>>({})

/** The agent whose usage windows are open on the Agents tab. */
export const agentFocus = atom<string | null>(null)

export function keyOf(context: { workspaceId?: string } | null | undefined): string {
  return context?.workspaceId ?? 'none'
}

function failure(error: unknown): Failure {
  const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : ''
  if (code === 'timeout') return { code: 'timeout', message: 'The plugin’s worker did not answer in time. Try again.' }
  return { code: 'spawn_failed', message: `The plugin’s worker could not answer${code ? ` (${code})` : ''}. Try again.` }
}

let installTicket = 0

/** A workspace switch: nothing read for the old project may stay on screen. */
export function switchWorkspace(key: string): void {
  if (read(workspaceKey) === key) return
  installTicket += 1
  set(workspaceKey, key)
  set(installState, null)
  set(selected, [])
  set(plan, null)
  set(planError, null)
  set(newAgents, [])
  void loadInstall(false)
}

export async function loadInstall(inventory: boolean): Promise<void> {
  const ticket = ++installTicket
  set(installBusy, inventory ? 'Asking the Skill installer which agents use each copy…' : 'Reading what is installed…')
  set(installError, null)
  try {
    const state = await plugin.request('install.state', { inventory }, { timeoutMs: 120_000 })
    // A newer read started, or this answer is for a project that is no longer in front.
    if (ticket !== installTicket || state.workspace.key !== read(workspaceKey)) return
    set(installState, state)
    const rows = new Set(rowKeys(state))
    update(selected, (keys) => keys.filter((key) => rows.has(key)))
  } catch (error) {
    if (ticket === installTicket) set(installError, failure(error).message)
  } finally {
    if (ticket === installTicket) set(installBusy, null)
  }
}

/** Row keys of the components table: the CLI, then one per Skill copy. */
export function rowKeys(state: InstallState): string[] {
  return ['cli', ...state.skills.map((copy) => `copy|${copy.key}`)]
}

export async function checkForUpdates(): Promise<void> {
  set(confirmCheck, false)
  set(checkNote, null)
  set(installBusy, 'Asking npm for the latest release…')
  let note: string | null = null
  try {
    const answer = await plugin.request('install.check', undefined, { timeoutMs: 90_000 })
    if (!answer.ok) note = `The check did not complete: ${answer.error.message} Versions shown are from the last recorded check.`
  } catch (error) {
    note = failure(error).message
  }
  await loadInstall(false)
  set(checkNote, note)
}

/** A copy is refreshed for every agent that reads it, which is what the installer does anyway. */
function requestFrom(state: InstallState, keys: string[], withCli: boolean): PlanRequest {
  const copies = state.skills.filter((copy) => keys.includes(`copy|${copy.key}`))
  return {
    workspaceKey: state.workspace.key,
    cli: withCli,
    copies: copies.map((copy) => ({ key: copy.key, agentIds: [] })),
    install: null
  }
}

/** Skill steps name their agents, so the installer's inventory is read before a plan is built. */
async function withAgents(keys: string[]): Promise<InstallState | null> {
  const needs = keys.some((key) => key.startsWith('copy|'))
  if (needs && read(installState)?.knownAgents === null) await loadInstall(true)
  return read(installState)
}

async function propose(request: PlanRequest): Promise<void> {
  set(plan, null)
  set(planError, null)
  set(installBusy, 'Preparing the operation…')
  try {
    const answer = await plugin.request('install.plan', request, { timeoutMs: 120_000 })
    if (request.workspaceKey !== read(workspaceKey)) return
    if (answer.ok) set(plan, answer.value)
    else set(planError, answer.error)
  } catch (error) {
    set(planError, failure(error))
  } finally {
    set(installBusy, null)
  }
}

export async function reviewSelected(): Promise<void> {
  const keys = read(selected)
  const state = await withAgents(keys)
  if (!state) return
  await propose(requestFrom(state, keys, keys.includes('cli')))
}

/**
 * What Update all covers: the CLI when a newer release is known, and copies that are plainly
 * older. Edited, unversioned or newer copies are only ever replaced when selected by hand.
 */
export function outdatedKeys(state: InstallState): string[] {
  return [...(state.cli.status === 'stale' ? ['cli'] : []), ...state.skills.filter((copy) => copy.status === 'stale').map((copy) => `copy|${copy.key}`)]
}

export async function reviewAll(): Promise<void> {
  const before = read(installState)
  if (!before) return
  const state = await withAgents(outdatedKeys(before))
  if (!state) return
  const keys = outdatedKeys(state)
  await propose(requestFrom(state, keys, keys.includes('cli')))
}

export async function reviewInstall(): Promise<void> {
  const state = read(installState)
  if (!state) return
  await propose({
    workspaceKey: state.workspace.key,
    cli: state.cli.status === 'missing',
    copies: [],
    install: read(newAgents).length ? { scope: read(newScope), agentIds: read(newAgents) } : null
  })
}

export async function reviewRetry(): Promise<void> {
  const current = read(operation)
  if (!current) return
  set(planError, null)
  try {
    const answer = await plugin.request('install.retry', { operationId: current.id })
    if (answer.ok) {
      set(plan, answer.value)
      set(operation, null)
    } else set(planError, answer.error)
  } catch (error) {
    set(planError, failure(error))
  }
}

async function follow(operationId: string): Promise<void> {
  let revision = -1
  for (;;) {
    let answer: Result<{ operation: OperationState; revision: number }>
    try {
      answer = await plugin.request('install.wait', { operationId, revision }, { timeoutMs: 60_000 })
    } catch (error) {
      set(planError, failure(error))
      break
    }
    if (!answer.ok) {
      set(planError, answer.error)
      break
    }
    revision = answer.value.revision
    set(operation, answer.value.operation)
    if (answer.value.operation.status !== 'running') break
  }
  set(selected, [])
  await loadInstall(false)
}

export async function runPlan(): Promise<void> {
  const confirmed = read(plan)
  if (!confirmed) return
  set(plan, null)
  set(planError, null)
  try {
    const answer = await plugin.request('install.run', { planId: confirmed.id })
    if (!answer.ok) {
      set(planError, answer.error)
      return
    }
    set(operation, answer.value)
    await follow(answer.value.id)
  } catch (error) {
    set(planError, failure(error))
  }
}

export async function cancelOperation(): Promise<void> {
  const current = read(operation)
  if (!current) return
  try {
    await plugin.request('install.cancel', { operationId: current.id })
  } catch (error) {
    set(planError, failure(error))
  }
}

export async function loadCapabilities(): Promise<void> {
  try {
    set(capabilities, await plugin.request('compass.capabilities', undefined, { timeoutMs: 30_000 }))
  } catch {
    set(capabilities, null)
  }
}

let overviewFlight: Promise<void> | null = null

/** One status read at a time: a second caller waits for the one already on its way. */
export function loadOverview(): Promise<void> {
  overviewFlight ??= readOverview().finally(() => {
    overviewFlight = null
  })
  return overviewFlight
}

async function readOverview(): Promise<void> {
  set(overviewBusy, true)
  set(overviewError, null)
  try {
    const answer = await plugin.request('compass.overview', undefined, { timeoutMs: 120_000 })
    if (answer.ok) set(overviewData, answer.value)
    else set(overviewError, answer.error)
  } catch (error) {
    set(overviewError, failure(error))
  } finally {
    set(overviewBusy, false)
  }
}

export async function loadHistory(): Promise<void> {
  if (read(historyBusy)) return
  set(historyBusy, true)
  set(historyError, null)
  try {
    const answer = await plugin.request('history.read', undefined, { timeoutMs: 90_000 })
    set(historyData, answer)
    if (!answer.entries.some((entry) => entry.key === read(workerFocus))) set(workerFocus, null)
  } catch (error) {
    set(historyError, failure(error))
  } finally {
    set(historyBusy, false)
  }
}

/** The Routing tab: the status first, because the history joins the routes it reports. */
export async function loadRouting(): Promise<void> {
  await loadOverview()
  await loadHistory()
}

/** Opens a row of the history. Orca is asked for the model only when no route on record names it. */
export function focusWorker(key: string | null): void {
  set(workerFocus, key)
  const entry = key === null ? undefined : read(historyData)?.entries.find((item) => item.key === key)
  if (!entry || !entry.dispatchId || entry.route?.model || read(workerDetails)[entry.key]) return
  const store = (answer: Result<WorkerDetail>) => update(workerDetails, (current) => ({ ...current, [entry.key]: answer }))
  void plugin.request('history.detail', { dispatchId: entry.dispatchId }, { timeoutMs: 30_000 }).then(store, (error: unknown) => store({ ok: false, error: failure(error) }))
}

function adopt(next: SettingsSnapshot): void {
  set(snapshot, next)
  set(draft, cloneValues(next.values))
  set(settingsPreview, null)
  set(billingAccepted, false)
  set(confirmReset, false)
}

export async function loadSettings(): Promise<void> {
  set(settingsBusy, 'Reading the settings…')
  set(settingsError, null)
  set(settingsNotes, [])
  try {
    const answer = await plugin.request('settings.read', undefined, { timeoutMs: 120_000 })
    if (answer.ok) adopt(answer.value)
    else set(settingsError, answer.error)
  } catch (error) {
    set(settingsError, failure(error))
  } finally {
    set(settingsBusy, null)
  }
}

export function editDraft(change: (current: SettingsDraft) => SettingsDraft): void {
  // No key may be undefined: a request with one is refused by the host as not JSON.
  update(draft, (current) => (current ? change(current) : current))
  // A changed draft needs a fresh review before it can be saved.
  set(settingsPreview, null)
  set(billingAccepted, false)
}

export function discardDraft(): void {
  const current = read(snapshot)
  if (current) adopt(current)
  set(settingsError, null)
  set(settingsNotes, [])
}

export function resetDraft(): void {
  const current = read(snapshot)
  if (!current) return
  set(draft, defaultDraft(current))
  set(settingsPreview, null)
  set(billingAccepted, false)
  set(confirmReset, false)
}

export async function reviewSettings(): Promise<void> {
  const current = read(draft)
  if (!current) return
  set(settingsBusy, 'Checking the changes…')
  set(settingsError, null)
  try {
    const answer = await plugin.request('settings.preview', { draft: current }, { timeoutMs: 120_000 })
    if (answer.ok) set(settingsPreview, answer.value)
    else set(settingsError, answer.error)
  } catch (error) {
    set(settingsError, failure(error))
  } finally {
    set(settingsBusy, null)
  }
}

export async function saveSettings(): Promise<void> {
  const current = read(draft)
  const base = read(snapshot)
  if (!current || !base) return
  set(settingsBusy, 'Saving through OrcaCompass…')
  set(settingsError, null)
  try {
    const answer = await plugin.request('settings.save', { draft: current, fingerprint: base.fingerprint }, { timeoutMs: 120_000 })
    if (answer.ok) {
      adopt(answer.value.snapshot)
      set(settingsNotes, answer.value.notes)
    } else set(settingsError, answer.error)
  } catch (error) {
    set(settingsError, failure(error))
  } finally {
    set(settingsBusy, null)
  }
}

export async function previewRoute(label: string, request: RoutePreviewRequest): Promise<void> {
  set(routeBusy, label)
  try {
    const answer = await plugin.request('route.preview', request, { timeoutMs: 120_000 })
    update(routes, (current) => ({ ...current, [label]: answer }))
  } catch (error) {
    update(routes, (current) => ({ ...current, [label]: { ok: false as const, error: failure(error) } }))
  } finally {
    set(routeBusy, null)
  }
}

/** Opens a row of the routing table and asks for its dry run once. */
export function focusRoute(label: string | null): void {
  set(routeFocus, label)
  if (label === null || label === 'custom' || read(routes)[label] || read(routeBusy) !== null) return
  void previewRoute(label, { tier: label as Tier })
}
