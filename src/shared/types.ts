// View models the worker sends to the panel. Everything here is already validated, normalized
// and redacted by the worker: the panel never sees raw CLI output or absolute home paths.

export type Scope = 'global' | 'project'

export type ComponentStatus =
  | 'current'
  | 'stale'
  | 'missing'
  | 'incompatible'
  | 'modified'
  | 'unknown'
  | 'unreadable'
  | 'conflict'

export const TIERS = ['light', 'daily', 'advanced', 'frontier'] as const
export type Tier = (typeof TIERS)[number]
export const LEVELS = ['min', 'low', 'mid', 'high', 'top'] as const
export type Level = (typeof LEVELS)[number]
export const DEMANDS = ['low', 'mid', 'high', 'top'] as const
export type Demand = (typeof DEMANDS)[number]
/** What a job can ask of a model; OrcaCompass scores every model on each. */
export const AXES = ['coding', 'agentic', 'reasoning'] as const
export type Axis = (typeof AXES)[number]

/** A failure the panel can show as it is. `code` is stable; `message` is already redacted. */
export interface Failure {
  code:
    | 'not_installed'
    | 'unsupported'
    | 'timeout'
    | 'cancelled'
    | 'exit_nonzero'
    | 'invalid_json'
    | 'too_large'
    | 'spawn_failed'
    | 'remote_workspace'
    | 'busy'
    | 'stale_plan'
    | 'changed_externally'
    | 'invalid_input'
    | 'config_error'
  message: string
  /** A reviewed command the person can run themselves, when the plugin could not. */
  command?: string
  exitCode?: number | null
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: Failure }

export interface WorkspaceInfo {
  /** Identity of the focused workspace; results computed for another key must be dropped. */
  key: string
  name: string | null
  /** `local` runs on this computer. Anything else is never given local commands. */
  location: 'local' | 'remote' | 'none'
  /** Why project actions are unavailable, when they are. */
  note: string | null
}

export interface Prerequisite {
  name: 'node' | 'npm'
  found: boolean
  version: string | null
  ok: boolean
  note: string | null
}

export interface CliInstall {
  location: string
  version: string | null
  active: boolean
  kind: 'global' | 'transient' | 'unresolved'
}

export interface CliState {
  status: ComponentStatus
  statusText: string
  installs: CliInstall[]
  /** Version in the active installation's own package metadata. */
  installedVersion: string | null
  /** Version the active executable printed for `--version`, or null when it could not run. */
  reportedVersion: string | null
  /** Version stamped in the Skill bundled with the active CLI. */
  bundledSkillVersion: string | null
}

export interface SkillCopy {
  /** Stable id of the real folder behind this copy. */
  key: string
  scope: Scope
  location: string
  /** Agent folders that hold or link to this copy, such as `.claude`. */
  folders: string[]
  /** Agents the Skill installer says use this copy; null until its inventory was loaded. */
  agents: { id: string; name: string }[] | null
  version: string | null
  status: ComponentStatus
  statusText: string
  /** A copy for the same agent folder exists in the other scope; precedence is not verified. */
  overlap: boolean
}

export interface UpdateInfo {
  /** Saved mode in the OrcaCompass config, or null when it could not be read. */
  configuredMode: string | null
  /** Whether OrcaCompass's unattended CLI updates are on, or null when not known. */
  automaticOn: boolean | null
  latest: string | null
  /** When npm last answered a lookup (epoch ms), from OrcaCompass's own state. */
  lastCheckAt: number | null
  lastError: string | null
  /** Source of `latest`: a lookup made now, or the last one OrcaCompass recorded. */
  source: 'checked-now' | 'last-recorded' | 'none'
  available: boolean
}

export interface InstallState {
  generatedAt: number
  workspace: WorkspaceInfo
  prerequisites: Prerequisite[]
  cli: CliState
  skills: SkillCopy[]
  /** Agents the Skill installer knows on this machine; null until its inventory was loaded. */
  knownAgents: { id: string; name: string }[] | null
  inventoryNote: string | null
  update: UpdateInfo
  pluginVersion: string
  warnings: string[]
}

export type StepKind = 'cli' | 'skill'

export interface PlanStep {
  id: string
  kind: StepKind
  title: string
  scope: Scope | 'shared'
  agent: { id: string; name: string } | null
  targetVersion: string | null
  /** The exact operation, as a copyable command line. */
  command: string
  /** Where it runs, in words. */
  runsIn: string
  warnings: string[]
}

export interface Plan {
  id: string
  workspaceKey: string
  createdAt: number
  steps: PlanStep[]
  notes: string[]
}

export type StepOutcome = 'pending' | 'running' | 'verified' | 'failed' | 'unverified' | 'cancelled' | 'skipped'

export interface StepResult {
  stepId: string
  outcome: StepOutcome
  detail: string
}

export interface OperationState {
  id: string
  planId: string
  status: 'running' | 'done' | 'cancelled'
  startedAt: number
  finishedAt: number | null
  steps: PlanStep[]
  results: StepResult[]
}

export interface PlanRequest {
  workspaceKey: string
  /** Update the shared CLI to the release the last check found. */
  cli: boolean
  /** Refresh these existing copies, by key, for the agents listed (all of the copy's when empty). */
  copies: { key: string; agentIds: string[] }[]
  /** Install the Skill for agents that do not have it yet. */
  install: { scope: Scope; agentIds: string[] } | null
}

export interface PoolView {
  name: string
  /** How long the window runs, when OrcaCompass says: 300 for five hours, 10080 for a week. */
  windowMinutes: number | null
  reported: number | null
  reserved: number | null
  effective: number | null
  remaining: number | null
  status: string | null
  resetsAt: number | null
  snapshotAt: number | null
  stale: boolean
  workers: number | null
}

export interface AgentView {
  id: string
  installed: boolean | null
  enabledInOrca: string | null
  models: number | null
  note: string | null
  skipped: string | null
  /** null: OrcaCompass reported no usage object at all for this agent. */
  usage: {
    status: string | null
    updatedAt: number | null
    retained: boolean
    error: string | null
    pools: PoolView[]
  } | null
}

/** OrcaCompass's own record of one routed worker. It keeps ended ones for about an hour. */
export interface ReservationView {
  id: string
  state: string | null
  live: boolean | null
  agent: string | null
  model: string | null
  effort: string | null
  /** The cost tier of the route taken. The tier that was asked for is not recorded. */
  costTier: string | null
  /** Orca's id for the worker, once OrcaCompass knows it. */
  dispatchId: string | null
  createdAt: number | null
  startedAt: number | null
  endedAt: number | null
}

/**
 * One worker in the history: what Orca recorded about it (where it ran, what it was asked) and,
 * when OrcaCompass still has it, the route it was given. Read live each time; nothing is stored.
 */
export interface WorkerEntry {
  key: string
  dispatchId: string | null
  /** The title of the worker's task in Orca. */
  request: string | null
  /** The start of the task's own text. */
  requestDetail: string | null
  /** The project Orca associates with this workspace. */
  from: string | null
  workspace: string | null
  startedBy: string | null
  /** That workspace's folder, with the home folder shown as `~`. */
  location: string | null
  /** Set when the worker ran on another host. */
  host: string | null
  /** Orca's word for how the worker ended, or that it is still running. */
  outcome: string | null
  /** When the worker's task was created. */
  taskCreatedAt: number | null
  taskEndedAt: number | null
  route: ReservationView | null
}

export interface WorkerHistory {
  entries: WorkerEntry[]
  /** Why Orca's part is missing or partial, in words; null when Orca answered in full. */
  note: string | null
  /** Orca has older workers than the ones listed. */
  more: boolean
  fetchedAt: number
}

/** What Orca says about one worker when its row is opened: what it ran with, its whole task and who started it. */
export interface WorkerDetail {
  dispatchId: string
  model: string | null
  effort: string | null
  /** The task's own text as it was written, line breaks kept. */
  task: string | null
  /** The text was longer than the panel reads, and stops early. */
  taskCut: boolean
  /** Orca's id for the session that started the worker: a chat's session id, else a terminal handle. */
  orchestrator: string | null
}

export interface RouteOption {
  agent: string | null
  model: string | null
  effort: string | null
  costTier: string | null
  confidence: string | null
  blocked: boolean | null
  reason: string | null
  score: number | null
  prospective: number | null
}

export interface TierPick {
  tier: Tier
  status: string | null
  pick: RouteOption | null
  alternatives: RouteOption[]
  warnings: string[]
}

export interface Overview {
  fetchedAt: number
  cliVersion: string | null
  evidence: { source: string | null; fetchedAt: number | null; models: number | null } | null
  evidenceWarning: string | null
  placements: { builtAt: number | null; version: string | null } | null
  orcaAgents: { known: boolean | null; disabled: string[] } | null
  thresholds: { caution: number | null; high: number | null }
  agents: AgentView[]
  /** First appearance in OrcaCompass’s ordered quota buckets. */
  priority: string[]
  tiers: TierPick[]
  reservations: ReservationView[]
  banned: number | null
  rejected: number | null
  update: UpdateInfo
  warnings: string[]
}

export interface Pin {
  agent: string
  model: string | null
}

export interface SettingsValues {
  /** Agent id to whether routing may use it. */
  agents: Record<string, boolean>
  pins: Record<Tier, Pin | null>
  banModels: string[]
  preferRiskLimit: number
  updateMode: string | null
  noQuota: boolean | null
}

export interface SettingsSnapshot {
  fetchedAt: number
  /** Hash of the config file as it was read; a save is refused when it no longer matches. */
  fingerprint: string
  configExists: boolean | null
  configLocation: string | null
  values: SettingsValues
  defaultPreferRiskLimit: number
  agentRows: { id: string; installed: boolean | null; enabledInOrca: string | null; verdict: string | null; models: number | null }[]
  tierOptions: Record<Tier, { agent: string; model: string | null; blocked: boolean | null; usagePercent: number | null }[]>
  families: { family: string; models: number; banned: boolean | null }[]
  updateModeSource: string | null
  automaticOn: boolean | null
  /** Settings this CLI version cannot read or write through a supported command. */
  unsupported: string[]
}

export interface SettingsChange {
  label: string
  before: string
  after: string
  /** The change could start billed usage; the panel asks again before saving it. */
  billing: boolean
}

export interface SettingsPreview {
  changes: SettingsChange[]
  /** What the CLI's own read-only preview answered for the patch, per tier. */
  tiers: TierPick[] | null
  warnings: string[]
}

/** One usage window a route draws on. Every number is OrcaCompass's; null is unknown, never zero. */
export interface RouteLimit {
  name: string
  windowMinutes: number | null
  /** Percent used as Orca reported it. */
  reported: number | null
  /** Percent points held for workers already running, and how many of them. */
  reserved: number | null
  workers: number | null
  /** Percent points this worker would hold. */
  buffer: number | null
  /** Percent used once this worker is counted. */
  prospective: number | null
  /** Percent of the window that has passed; null for a short window, which is scored on the room left. */
  elapsed: number | null
  /** The pace score OrcaCompass ranks windows by. */
  score: number | null
  resetsAt: number | null
  /** True for the window the route was ranked by. */
  ranked: boolean
}

export interface RoutePreviewRequest {
  tier?: Tier
  needs?: { coding: Level; agentic: Level; reasoning: Level }
  demand?: Demand
}

export interface RoutePreview {
  /** Always true: this plugin only ever asks for dry runs. */
  preview: true
  requested: string
  previewedAt: number
  status: string | null
  pick: RouteOption | null
  costTier: string | null
  /** Every reason as OrcaCompass wrote it. The panel shows `scores`, `window` and `notes` instead. */
  reasons: string[]
  warnings: string[]
  alternatives: RouteOption[]
  skipped: { agent: string | null; model: string | null; reason: string | null }[]
  /**
   * The route's score on each kind of work, beside the lowest score the request accepts (`cut`)
   * and how firm the score is (`evidence`: measured, partial, estimated, assumed or unranked).
   */
  scores: { axis: string; score: number | null; band: string | null; cut: number | null; evidence: string | null }[]
  /** How the route was chosen, when the answer says: by OrcaCompass's own rule, or by the person's preference. */
  how: 'automatic' | 'preferred' | null
  /** Every usage window the route draws on, in OrcaCompass's order. */
  limits: RouteLimit[]
  /** The price behind the cost tier, in dollars per million tokens, and where it comes from. */
  price: { blended: number | null; source: string | null } | null
  /** The effort the worker would run at. */
  effort: string | null
  /** What the effort follows from: the demand asked, OrcaCompass's policy, and how it reaches the worker. */
  effortFrom: { demand: string | null; policy: string | null; applied: string | null } | null
  /** What OrcaCompass says in sentences only, without its leading word: about the request, its selection and the runner-up. */
  said: { needs: string | null; selection: string | null; next: string | null }
  /** Reasons the panel has no row for, in OrcaCompass's words. */
  notes: string[]
  options: { kind: string; text: string }[]
  evidenceSource: string | null
  /** True when the CLI answered with a reservation, which a dry run must never do. */
  unexpectedReservation: boolean
}

/** One model's standing on one axis, as OrcaCompass reports it. Null is unknown, never zero. */
export interface AxisScore {
  score: number | null
  /** light, daily, advanced or frontier. */
  band: string | null
  /** How firm the score is: measured, partial, estimated, assumed or unranked. */
  label: string | null
  benchmarks: number | null
}

export interface RankedModel {
  id: string
  /** The model's strength overall: its highest band. */
  class: string | null
  costTier: string | null
  /** The agents on this computer that can run it. */
  agents: string[]
  axes: Record<Axis, AxisScore>
}

/** `ranking --axis <axis> --json`: the models this computer can route to, in OrcaCompass's order. */
export interface ModelRanking {
  axis: Axis
  models: RankedModel[]
  /** Where the scores come from, for the credit line. */
  source: { label: string | null; license: string | null; dataDate: number | null } | null
  fetchedAt: number
}

export interface Capabilities {
  cliVersion: string | null
  /** Command forms the installed CLI's own help lists. */
  status: boolean
  setupJson: boolean
  setupPreview: boolean
  setupApply: boolean
  updateCheck: boolean
  updateMode: boolean
  noQuota: boolean
  routeDryRun: boolean
  routeNeeds: boolean
  skillOnlyInstall: boolean
  ranking: boolean
  /** Not offered by any known release: decision history and statistics. */
  history: false
}
