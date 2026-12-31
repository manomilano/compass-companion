// Pure settings logic shared by the panel (draft and diff) and the worker (patch and verify).
import { TIERS, type Pin, type SettingsChange, type SettingsSnapshot, type SettingsValues, type Tier } from './types.ts'

export type SettingsDraft = SettingsValues & {
  /** Clear the agent allow and deny lists, so routing follows Orca's switches again. */
  agentsReset?: boolean
}

/** The JSON patch `orcacompass setup --apply --stdin` accepts. Omitted keys keep their value. */
export interface SetupPatch {
  agents?: { enable?: string[]; disable?: string[]; reset?: true }
  pins?: Partial<Record<Tier, { agent: string; model?: string } | null>>
  banModels?: { add?: string[]; remove?: string[] }
  preferRiskLimit?: number
}

function samePin(a: Pin | null, b: Pin | null): boolean {
  return (a === null && b === null) || (a !== null && b !== null && a.agent === b.agent && (a.model ?? null) === (b.model ?? null))
}

function pinText(pin: Pin | null): string {
  return pin === null ? 'automatic' : pin.model ? `${pin.agent} · ${pin.model}` : `${pin.agent} (its best model)`
}

export function cloneValues(values: SettingsValues): SettingsDraft {
  return {
    agents: { ...values.agents },
    pins: Object.fromEntries(TIERS.map((tier) => [tier, values.pins[tier] ? { ...values.pins[tier]! } : null])) as Record<Tier, Pin | null>,
    banModels: [...values.banModels],
    preferRiskLimit: values.preferRiskLimit,
    updateMode: values.updateMode,
    noQuota: values.noQuota
  }
}

/** The values a confirmed Reset proposes: every routing preference back to its default. */
export function defaultDraft(snapshot: SettingsSnapshot): SettingsDraft {
  return {
    agents: Object.fromEntries(Object.keys(snapshot.values.agents).map((id) => [id, true])),
    agentsReset: true,
    pins: Object.fromEntries(TIERS.map((tier) => [tier, null])) as Record<Tier, Pin | null>,
    banModels: [],
    preferRiskLimit: snapshot.defaultPreferRiskLimit,
    updateMode: snapshot.values.updateMode,
    noQuota: snapshot.values.noQuota === null ? null : false
  }
}

export function buildPatch(base: SettingsValues, draft: SettingsDraft): SetupPatch {
  const patch: SetupPatch = {}
  if (draft.agentsReset) {
    patch.agents = { reset: true }
  } else {
    const enable = Object.keys(draft.agents).filter((id) => draft.agents[id] === true && base.agents[id] === false)
    const disable = Object.keys(draft.agents).filter((id) => draft.agents[id] === false && base.agents[id] !== false)
    if (enable.length || disable.length) patch.agents = { ...(enable.length ? { enable } : {}), ...(disable.length ? { disable } : {}) }
  }
  const pins: SetupPatch['pins'] = {}
  for (const tier of TIERS) {
    const next = draft.pins[tier]
    if (!samePin(base.pins[tier], next)) pins[tier] = next === null ? null : next.model ? { agent: next.agent, model: next.model } : { agent: next.agent }
  }
  if (Object.keys(pins).length) patch.pins = pins
  const baseBans = new Set(base.banModels.map((entry) => entry.toLowerCase()))
  const draftBans = new Set(draft.banModels.map((entry) => entry.toLowerCase()))
  const add = [...draftBans].filter((entry) => !baseBans.has(entry))
  const remove = [...baseBans].filter((entry) => !draftBans.has(entry))
  if (add.length || remove.length) patch.banModels = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) }
  if (draft.preferRiskLimit !== base.preferRiskLimit) patch.preferRiskLimit = draft.preferRiskLimit
  return patch
}

export function isEmptyPatch(patch: SetupPatch): boolean {
  return Object.keys(patch).length === 0
}

export function validateDraft(draft: SettingsDraft): string | null {
  if (!Number.isFinite(draft.preferRiskLimit) || draft.preferRiskLimit < 0) return 'The favorite usage threshold must be a number from 0 upward.'
  if (draft.updateMode !== null && !['notify', 'off', 'auto'].includes(draft.updateMode)) return 'Unknown update mode.'
  for (const entry of draft.banModels) if (!/^[a-z0-9][a-z0-9._:\/-]{0,127}$/i.test(entry)) return `“${entry}” is not a model or family id.`
  return null
}

/** An update mode in the words the panel uses for it. A mode with no words is shown as it is. */
function updateModeWords(mode: string | null): string {
  if (mode === null) return 'unknown'
  return { notify: 'checked about once a day', off: 'never checked', auto: 'checked and installed unattended' }[mode] ?? mode
}

export function describeChanges(base: SettingsValues, draft: SettingsDraft): SettingsChange[] {
  const changes: SettingsChange[] = []
  if (draft.agentsReset) {
    changes.push({ label: 'Agents', before: 'explicit selection', after: 'follow the agents enabled in Orca', billing: false })
  } else {
    for (const id of Object.keys(draft.agents)) {
      if (draft.agents[id] !== base.agents[id]) {
        changes.push({ label: `Agent ${id}`, before: base.agents[id] ? 'used' : 'not used', after: draft.agents[id] ? 'used' : 'not used', billing: false })
      }
    }
  }
  for (const tier of TIERS) {
    if (!samePin(base.pins[tier], draft.pins[tier])) {
      changes.push({ label: `Favorite for ${tier}`, before: pinText(base.pins[tier]), after: pinText(draft.pins[tier]), billing: false })
    }
  }
  const patch = buildPatch(base, draft)
  for (const entry of patch.banModels?.add ?? []) changes.push({ label: 'Blocked models', before: 'allowed', after: `${entry} blocked`, billing: false })
  for (const entry of patch.banModels?.remove ?? []) changes.push({ label: 'Blocked models', before: `${entry} blocked`, after: 'allowed', billing: false })
  if (draft.preferRiskLimit !== base.preferRiskLimit) {
    changes.push({ label: 'Favorite usage threshold', before: `${base.preferRiskLimit}%`, after: `${draft.preferRiskLimit}%`, billing: false })
  }
  if (draft.updateMode !== base.updateMode) {
    changes.push({
      label: 'Update checks',
      before: updateModeWords(base.updateMode),
      after: `${updateModeWords(draft.updateMode)}${base.updateMode === 'auto' ? ' (turns unattended updates off)' : ''}`,
      billing: false
    })
  }
  if (draft.noQuota !== base.noQuota) {
    changes.push({
      label: 'Accounts without quota data',
      before: base.noQuota ? 'may run when named' : 'never run',
      after: draft.noQuota ? 'may run when named (may be billed per use)' : 'never run',
      billing: draft.noQuota === true
    })
  }
  return changes
}
