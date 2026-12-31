// Words for values. Status is always written out: colour alone never carries it.
import type { ComponentStatus, Failure, StepOutcome, WorkerEntry } from '../shared/types.ts'

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export const STATUS_LABEL: Record<ComponentStatus, string> = {
  current: 'Current',
  stale: 'Outdated',
  missing: 'Not installed',
  incompatible: 'Newer than CLI',
  modified: 'Edited',
  unknown: 'Unknown',
  unreadable: 'Unreadable',
  conflict: 'Conflict'
}

export const STATUS_TONE: Record<ComponentStatus, Tone> = {
  current: 'success',
  stale: 'warning',
  missing: 'neutral',
  incompatible: 'warning',
  modified: 'warning',
  unknown: 'neutral',
  unreadable: 'danger',
  conflict: 'danger'
}

export const OUTCOME_LABEL: Record<StepOutcome, string> = {
  pending: 'Waiting',
  running: 'Running',
  verified: 'Done and verified',
  failed: 'Failed',
  unverified: 'Not verified',
  cancelled: 'Cancelled',
  skipped: 'Not started'
}

export const OUTCOME_TONE: Record<StepOutcome, Tone> = {
  pending: 'neutral',
  running: 'accent',
  verified: 'success',
  failed: 'danger',
  unverified: 'warning',
  cancelled: 'warning',
  skipped: 'neutral'
}

/** A percentage, or the word Unknown: an unknown quota is never shown as zero. */
export function percent(value: number | null | undefined): string {
  return typeof value === 'number' ? `${Math.round(value * 10) / 10}%` : 'Unknown'
}

/** A score to one decimal, as OrcaCompass prints it; never a guessed zero. */
export function score(value: number | null | undefined, missing = 'Not reported'): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(Math.round(value * 10) / 10) : missing
}

export function orUnknown(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === '' ? 'Unknown' : String(value)
}

/**
 * The first clause of a reason OrcaCompass gives, as a short label: "not used: not installed:
 * the CLI was not found" becomes "Not installed". The full text stays available beside it.
 */
export function shortReason(text: string | null | undefined, fallback = 'Unavailable'): string {
  if (!text) return fallback
  if (/excluded by config/i.test(text)) return 'Off in settings'
  if (/not installed/i.test(text)) return 'Not installed'
  if (/not signed in/i.test(text)) return 'Not signed in'
  if (/(disabled|off|not enabled) in orca/i.test(text)) return 'Off in Orca'
  const clause = text.replace(/^not used:\s*/i, '').split(/[:.]/)[0]!.trim()
  if (!clause) return fallback
  const short = clause.length > 22 ? `${clause.slice(0, 21).trimEnd()}…` : clause
  return short.charAt(0).toUpperCase() + short.slice(1)
}

/** A usage window's name as words: `fableWeekly` reads "Fable weekly". */
export function poolLabel(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name
}

const WORKER_OUTCOME: Record<string, string> = {
  succeeded: 'Done',
  completed: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  running: 'Running',
  pending: 'Waiting',
  released: 'Released',
  failed_before_launch: 'Not launched',
  cancelled_after_consumption: 'Cancelled'
}

/** How a worker ended, in a word: Orca's own outcome first, else the state of its route. */
export function workerOutcome(entry: Pick<WorkerEntry, 'outcome' | 'route'>): string {
  const state = entry.outcome ?? entry.route?.state ?? null
  if (!state) return 'Unknown'
  const words = state.replace(/[_-]+/g, ' ').trim()
  return WORKER_OUTCOME[state] ?? (words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Unknown')
}

export function workerTone(entry: Pick<WorkerEntry, 'outcome' | 'route'>): Tone {
  const label = workerOutcome(entry)
  return label === 'Done' ? 'success' : label === 'Failed' || label === 'Not launched' ? 'danger' : label === 'Running' ? 'accent' : 'neutral'
}

export function yesNo(value: boolean | null | undefined): string {
  return value === null || value === undefined ? 'Unknown' : value ? 'Yes' : 'No'
}

export function failureTitle(error: Failure): string {
  switch (error.code) {
    case 'not_installed':
      return 'OrcaCompass is not installed'
    case 'unsupported':
      return 'Not available in the installed version'
    case 'timeout':
      return 'No answer in time'
    case 'cancelled':
      return 'Cancelled'
    case 'remote_workspace':
      return 'This project is not on this computer'
    case 'changed_externally':
      return 'Settings changed outside this panel'
    case 'busy':
      return 'Busy'
    case 'stale_plan':
      return 'Out of date'
    case 'config_error':
      return 'OrcaCompass cannot read its config'
    case 'invalid_input':
      return 'Check your selection'
    default:
      return 'OrcaCompass did not answer as expected'
  }
}

function span(ms: number): { count: number; unit: 'min' | 'h' | 'd' } {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return { count: minutes, unit: 'min' }
  const hours = Math.round(minutes / 60)
  if (hours < 48) return { count: hours, unit: 'h' }
  return { count: Math.round(hours / 24), unit: 'd' }
}

/** A moment against now, in words: "5 min ago", "in 3 h". */
export function relativeLong(at: number, now: number): string {
  const delta = at - now
  if (Math.abs(delta) < 45_000) return delta > 0 ? 'in a moment' : 'just now'
  const { count, unit } = span(Math.abs(delta))
  return delta > 0 ? `in ${count} ${unit}` : `${count} ${unit} ago`
}

/** The same moment for a narrow table cell: "5m", "in 3h". */
export function relativeShort(at: number, now: number): string {
  const delta = at - now
  if (Math.abs(delta) < 45_000) return 'now'
  const { count, unit } = span(Math.abs(delta))
  const text = `${count}${unit === 'min' ? 'm' : unit}`
  return delta > 0 ? `in ${text}` : text
}
