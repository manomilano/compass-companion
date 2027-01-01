// Runtime validation of OrcaCompass's JSON. Every field is optional here: a release that lacks
// one, renames one or changes its type yields null for it, never a guess and never a throw.
import {
  TIERS,
  type AgentView,
  type Axis,
  type AxisScore,
  type ModelRanking,
  type Overview,
  type Pin,
  type PoolView,
  type RankedModel,
  type ReservationView,
  type RouteLimit,
  type RouteOption,
  type RoutePreview,
  type SettingsSnapshot,
  type SettingsValues,
  type Tier,
  type TierPick,
  type UpdateInfo
} from '../shared/types.ts'

type Rec = Record<string, unknown>

export function rec(value: unknown): Rec | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null
}
export function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
export function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
export function strings(value: unknown): string[] {
  return list(value).filter((item): item is string => typeof item === 'string')
}

function pool(value: unknown): PoolView | null {
  const r = rec(value)
  if (!r) return null
  return {
    name: str(r.name) ?? str(r.pool) ?? 'quota',
    windowMinutes: num(r.windowMinutes),
    // `reported` is the current name; `usedPercent` is kept by the CLI for older readers.
    reported: num(r.reported) ?? num(r.usedPercent),
    reserved: num(r.reserved),
    effective: num(r.effective),
    remaining: num(r.remaining),
    status: str(r.status),
    resetsAt: num(r.resetsAt),
    snapshotAt: num(r.snapshotAt),
    stale: bool(r.stale) ?? false,
    workers: num(r.workers)
  }
}

function agent(value: unknown): AgentView | null {
  const r = rec(value)
  const id = r ? str(r.agent) : null
  if (!r || !id) return null
  const usage = rec(r.usage)
  return {
    id,
    installed: bool(r.installed),
    enabledInOrca: str(r.enabledInOrca) ?? (bool(r.enabledInOrca) === null ? null : bool(r.enabledInOrca) ? 'yes' : 'no'),
    models: num(r.models),
    note: str(r.note),
    skipped: str(r.skipped),
    usage: usage
      ? {
          status: str(usage.status),
          updatedAt: num(usage.updatedAt),
          retained: Boolean(usage.retained),
          error: str(usage.error),
          pools: list(usage.pools).map(pool).filter((item): item is PoolView => item !== null)
        }
      : null
  }
}

export function routeOption(value: unknown): RouteOption | null {
  const r = rec(value)
  if (!r) return null
  const quota = rec(r.quota)
  const cost = rec(rec(r.quality)?.cost)
  return {
    agent: str(r.agent),
    model: str(r.model),
    effort: str(r.effort),
    costTier: str(r.tier) ?? str(cost?.tier),
    confidence: str(r.confidence),
    blocked: bool(r.blocked),
    reason: str(r.reason),
    score: num(quota?.score),
    prospective: num(quota?.prospective) ?? num(r.usagePercent)
  }
}

function tierPick(tier: Tier, value: unknown): TierPick {
  const r = rec(value)
  return {
    tier,
    status: r ? str(r.status) : null,
    pick: r ? routeOption(r.pick) : null,
    alternatives: list(r?.alternatives ?? r?.options)
      .map(routeOption)
      .filter((item): item is RouteOption => item !== null),
    warnings: strings(r?.warnings)
  }
}

export function tierPicks(value: unknown): TierPick[] {
  const r = rec(value)
  return r ? TIERS.filter((tier) => tier in r).map((tier) => tierPick(tier, r[tier])) : []
}

export function updateInfo(value: unknown, source: UpdateInfo['source'] = 'last-recorded'): UpdateInfo {
  const r = rec(value)
  const latest = r ? str(r.latest) : null
  return {
    configuredMode: r ? (str(r.configured) ?? str(r.mode)) : null,
    automaticOn: r ? bool(rec(r.automatic)?.on) : null,
    latest,
    lastCheckAt: r ? (num(r.lastCheckAt) ?? num(r.checkedAt)) : null,
    lastError: r ? str(rec(r.lastError)?.message) : null,
    source: latest === null ? 'none' : source,
    available: Boolean(r && bool(r.available))
  }
}

function reservation(value: unknown): ReservationView | null {
  const r = rec(value)
  const id = r ? str(r.id) : null
  if (!r || !id) return null
  return {
    id,
    state: str(r.state),
    live: bool(r.live),
    agent: str(r.agent),
    model: str(r.model),
    effort: str(r.effort),
    costTier: str(r.tier),
    dispatchId: str(r.dispatchId),
    createdAt: num(r.createdAt) ?? num(r.reservedAt) ?? num(r.at),
    startedAt: num(r.startedAt),
    endedAt: num(r.endedAt)
  }
}

/** Only the top-level list covers all agents. quota.buckets describes the pick alone. */
export function bucketOrder(value: unknown): string[] {
  const ids = list(rec(value)?.buckets).map((bucket) => str(rec(bucket)?.agent))
  return [...new Set(ids.filter((id): id is string => !!id))]
}

export function overview(value: unknown, fetchedAt: number): Overview | null {
  const r = rec(value)
  if (!r) return null
  const evidence = rec(r.evidence)
  const placements = rec(r.placements)
  const orcaAgents = rec(r.orcaAgents)
  const thresholds = rec(r.riskThresholds)
  const warnings: string[] = []
  const evidenceWarning = str(r.evidenceWarning)
  if (evidenceWarning) warnings.push(evidenceWarning)
  if (str(r.ledgerError)) warnings.push(`The reservation ledger could not be written: ${str(r.ledgerError)}`)
  if (r.ledgerRecovered !== undefined && r.ledgerRecovered !== null) warnings.push('The reservation ledger was unreadable and has been rebuilt.')
  if (str(placements?.saveError)) warnings.push(`The placement table could not be saved: ${str(placements?.saveError)}`)
  return {
    fetchedAt,
    cliVersion: str(placements?.version),
    evidence: evidence ? { source: str(evidence.source), fetchedAt: num(evidence.fetchedAt), models: num(evidence.models) } : null,
    evidenceWarning,
    placements: placements ? { builtAt: num(placements.builtAt), version: str(placements.version) } : null,
    orcaAgents: orcaAgents ? { known: bool(orcaAgents.known), disabled: strings(orcaAgents.disabled) } : null,
    thresholds: { caution: num(thresholds?.cautionPercent), high: num(thresholds?.highPercent) },
    priority: bucketOrder(r),
    agents: list(r.agents)
      .map(agent)
      .filter((item): item is AgentView => item !== null),
    tiers: tierPicks(r.tiers),
    reservations: list(r.reservations)
      .map(reservation)
      .filter((item): item is ReservationView => item !== null),
    banned: Array.isArray(r.banned) ? r.banned.length : null,
    rejected: Array.isArray(r.rejected) ? r.rejected.length : null,
    update: updateInfo(r.update),
    warnings
  }
}

function pin(value: unknown): Pin | null {
  const r = rec(value)
  const agentId = r ? str(r.agent) : null
  return r && agentId ? { agent: agentId, model: str(r.model) } : null
}

export function settingsSnapshot(
  setup: unknown,
  extras: { updateMode: unknown; noQuota: unknown; automaticOn: boolean | null; fingerprint: string; fetchedAt: number; unsupported: string[] },
  redact: (text: string) => string
): SettingsSnapshot | null {
  const r = rec(setup)
  const config = rec(r?.config)
  if (!r || !config) return null
  const rows = list(r.agents)
    .map((item) => rec(item))
    .filter((item): item is Rec => item !== null && str(item.agent) !== null)
  const agents: Record<string, boolean> = {}
  for (const row of rows) agents[str(row.agent)!] = bool(row.chosen) ?? true
  const pinsRecord = rec(config.pins) ?? {}
  const tiers = rec(r.tiers) ?? {}
  const defaultLimit = num(r.defaultPreferRiskLimit) ?? 90
  const mode = rec(extras.updateMode)
  const values: SettingsValues = {
    agents,
    pins: Object.fromEntries(TIERS.map((tier) => [tier, pin(pinsRecord[tier])])) as Record<Tier, Pin | null>,
    banModels: strings(config.banModels),
    preferRiskLimit: num(config.preferRiskLimit) ?? defaultLimit,
    updateMode: mode ? (str(mode.configured) ?? str(mode.mode)) : null,
    noQuota: bool(rec(extras.noQuota)?.allowNoQuotaAgents)
  }
  const configPath = str(r.configPath)
  return {
    fetchedAt: extras.fetchedAt,
    fingerprint: extras.fingerprint,
    configExists: bool(r.configExists),
    configLocation: configPath ? redact(configPath) : null,
    values,
    defaultPreferRiskLimit: defaultLimit,
    agentRows: rows.map((row) => ({
      id: str(row.agent)!,
      installed: bool(row.installed),
      enabledInOrca: str(row.enabledInOrca),
      verdict: str(row.verdict),
      models: num(row.models)
    })),
    tierOptions: Object.fromEntries(
      TIERS.map((tier) => [
        tier,
        list(rec(tiers[tier])?.options)
          .map((item) => rec(item))
          .filter((item): item is Rec => item !== null && str(item.agent) !== null)
          .map((item) => ({ agent: str(item.agent)!, model: str(item.model), blocked: bool(item.blocked), usagePercent: num(item.usagePercent) }))
      ])
    ) as SettingsSnapshot['tierOptions'],
    families: list(r.families)
      .map((item) => rec(item))
      .filter((item): item is Rec => item !== null && str(item.family) !== null)
      .map((item) => ({ family: str(item.family)!, models: list(item.models).length, banned: bool(item.banned) })),
    updateModeSource: mode ? str(mode.source) : null,
    automaticOn: extras.automaticOn,
    unsupported: extras.unsupported
  }
}

/**
 * The reasons the panel already shows as rows of their own: the needs, cost, scores, effort, how
 * the route was selected, the runner-up and what was left out. OrcaCompass reports no field for how
 * a route was chosen, so its `selection:` and `preferred route` lines are the only sign of it.
 */
const SHOWN_REASON = /^(needs |cost: |effort: |selection: |next best: |skipped: |preferred route, |(coding|agentic|reasoning) )/

export function routePreview(value: unknown, requested: string, previewedAt: number): RoutePreview | null {
  const r = rec(value)
  if (!r) return null
  const route = rec(r.route)
  const quota = rec(r.quota)
  const reasons = strings(r.reasons)
  // The first reason is the quota arithmetic of the route itself, under its own name.
  const own = route && str(route.agent) ? `${str(route.agent)} ` : null
  const binding = str(quota?.binding)
  const limits = list(quota?.buckets)
    .map((item) => rec(item))
    .filter((item): item is Rec => item !== null && str(item.pool) !== null)
    .map((item): RouteLimit => ({
      name: str(item.pool)!,
      windowMinutes: num(item.windowMinutes),
      reported: num(item.reported),
      reserved: num(item.reserved),
      workers: num(item.workers),
      buffer: num(item.buffer),
      prospective: num(item.prospective),
      elapsed: num(item.elapsed),
      score: num(item.score),
      resetsAt: num(item.resetsAt),
      ranked: binding !== null && str(item.id) === binding
    }))
  const cost = rec(rec(r.quality)?.cost)
  const effort = rec(r.effort)
  const after = (lead: string) => reasons.find((reason) => reason.startsWith(lead))?.slice(lead.length).trim() || null
  const axes = rec(rec(r.quality)?.axes) ?? {}
  const options = rec(r.options)
  const optionLines: RoutePreview['options'] = []
  const wait = rec(options?.wait)
  if (wait && str(wait.reason)) optionLines.push({ kind: 'wait', text: str(wait.reason)! })
  for (const kind of ['use', 'lower'] as const) {
    for (const item of list(options?.[kind])) {
      const option = rec(item)
      if (option) optionLines.push({ kind, text: [str(option.agent), str(option.model), str(option.reason)].filter(Boolean).join(' · ') })
    }
  }
  return {
    preview: true,
    requested,
    previewedAt,
    status: str(r.status),
    pick: route
      ? {
          agent: str(route.agent),
          model: str(route.model),
          effort: str(route.effort),
          costTier: str(r.tier),
          confidence: str(r.confidence),
          blocked: null,
          reason: null,
          score: num(quota?.score),
          prospective: num(quota?.prospective)
        }
      : null,
    costTier: str(r.tier),
    reasons,
    warnings: strings(r.warnings),
    alternatives: list(r.alternatives)
      .map(routeOption)
      .filter((item): item is RouteOption => item !== null),
    skipped: list(r.skipped)
      .map((item) => rec(item))
      .filter((item): item is Rec => item !== null)
      .map((item) => ({ agent: str(item.agent), model: str(item.model), reason: str(item.reason) })),
    scores: Object.entries(axes).map(([axis, item]) => ({ axis, score: num(rec(item)?.score), band: str(rec(item)?.band), cut: num(rec(item)?.cut), evidence: str(rec(item)?.evidence) })),
    how: reasons.some((reason) => reason.startsWith('selection: ')) ? 'automatic' : reasons.some((reason) => reason.startsWith('preferred route')) ? 'preferred' : null,
    limits,
    price: cost && (num(cost.blended) !== null || str(cost.source) !== null) ? { blended: num(cost.blended), source: str(cost.source) } : null,
    effort: str(effort?.resolved) ?? (route ? str(route.effort) : null),
    effortFrom: effort ? { demand: str(effort.demand), policy: str(effort.policy), applied: str(effort.applied) } : null,
    said: { needs: after('needs '), selection: after('selection: '), next: after('next best: ') },
    notes: reasons.filter((reason, index) => !SHOWN_REASON.test(reason) && !(index === 0 && own !== null && reason.startsWith(own))),
    options: optionLines,
    evidenceSource: str(r.evidenceSource),
    unexpectedReservation: r.reservation !== undefined && r.reservation !== null
  }
}

function axisScore(value: unknown): AxisScore {
  const r = rec(value)
  return { score: num(r?.score), band: str(r?.band), label: str(r?.label), benchmarks: num(r?.benchmarks) }
}

/** `ranking --json`: the order is OrcaCompass's and is kept as given. */
export function ranking(value: unknown, axis: Axis, fetchedAt: number): ModelRanking | null {
  const r = rec(value)
  if (!r || !Array.isArray(r.models)) return null
  const models: RankedModel[] = []
  for (const item of r.models.slice(0, 500)) {
    const m = rec(item)
    const id = m ? str(m.id) : null
    if (!m || !id) continue
    const axes = rec(m.axes)
    models.push({
      id,
      class: str(m.class),
      costTier: str(rec(m.cost)?.tier),
      agents: strings(m.agents),
      axes: { coding: axisScore(axes?.coding), agentic: axisScore(axes?.agentic), reasoning: axisScore(axes?.reasoning) }
    })
  }
  const source = rec(list(r.sources)[0])
  const dated = source ? Date.parse(str(source.dataDate) ?? '') : NaN
  return {
    axis,
    models,
    source: source ? { label: str(source.label), license: str(source.license), dataDate: Number.isFinite(dated) ? dated : null } : null,
    fetchedAt
  }
}
