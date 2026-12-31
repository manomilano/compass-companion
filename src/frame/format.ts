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

/** A shape drawn beside the word, so a status never rests on colour alone. */
export type WorkerMark = 'done' | 'failed' | 'live' | 'waiting' | 'halted' | 'unsure' | 'none'

export interface WorkerStatus {
  label: string
  tone: Tone
  mark: WorkerMark
  /** What the status means, in a sentence. */
  meaning: string
  /** Where it sits when statuses are listed: work in flight first, then what went wrong. */
  rank: number
}

const RUNNING: WorkerStatus = { label: 'Running', tone: 'accent', mark: 'live', rank: 0, meaning: 'Orca started this worker and it has not reported a result yet.' }
const DONE: WorkerStatus = { label: 'Done', tone: 'success', mark: 'done', rank: 4, meaning: 'The worker reported that it finished the task.' }

/** Every state Orca gives a worker. */
const ORCA_STATE: Record<string, WorkerStatus> = {
  starting: { label: 'Starting', tone: 'accent', mark: 'live', rank: 0, meaning: 'Orca is starting this worker.' },
  ready: RUNNING,
  running: RUNNING,
  in_progress: RUNNING,
  stopping: { label: 'Stopping', tone: 'accent', mark: 'live', rank: 0, meaning: 'Orca is stopping this worker.' },
  failed: { label: 'Failed', tone: 'danger', mark: 'failed', rank: 2, meaning: 'The worker reported that it could not finish the task, or it ended without reporting.' },
  start_unknown: { label: 'Start unconfirmed', tone: 'warning', mark: 'unsure', rank: 3, meaning: 'Orca could not confirm that this worker started.' },
  stop_unknown: { label: 'Stop unconfirmed', tone: 'warning', mark: 'unsure', rank: 3, meaning: 'Orca could not confirm that this worker stopped. It may still be running.' },
  abandoned: { label: 'Abandoned', tone: 'warning', mark: 'halted', rank: 3, meaning: 'The task was taken away from this worker without confirming that it stopped. It may still be running.' },
  succeeded: DONE,
  completed: DONE,
  stopped: { label: 'Stopped', tone: 'neutral', mark: 'halted', rank: 5, meaning: 'The worker was stopped before it reported a result.' },
  unsupervised: { label: 'Not tracked', tone: 'neutral', mark: 'none', rank: 6, meaning: 'The task was handed to an agent Orca does not supervise, so Orca has no result for it.' }
}

/** Every state OrcaCompass gives a route. It is read only when Orca gave the worker no state. */
const ROUTE_STATE: Record<string, WorkerStatus> = {
  pending: { label: 'Waiting', tone: 'neutral', mark: 'waiting', rank: 1, meaning: 'OrcaCompass reserved quota for this route and is waiting for its worker to start.' },
  running: { ...RUNNING, meaning: 'OrcaCompass counts this worker as running. Orca gave no state for it.' },
  // OrcaCompass closes a route as completed when the worker is gone too, so this is not a success.
  completed: { label: 'Ended', tone: 'neutral', mark: 'none', rank: 5, meaning: 'OrcaCompass closed this route as finished. Orca gave no result for the worker, so whether it succeeded is not known.' },
  cancelled_after_consumption: { label: 'Not finished', tone: 'neutral', mark: 'halted', rank: 5, meaning: 'OrcaCompass recorded that the worker ended without reporting success, or that its launch was never confirmed.' },
  failed_before_launch: { label: 'Not launched', tone: 'neutral', mark: 'halted', rank: 5, meaning: 'The route was given up before a worker started.' },
  released: { label: 'Released', tone: 'neutral', mark: 'none', rank: 6, meaning: 'The quota reserved for this route was given back after the worker ended. OrcaCompass no longer records how it ended.' }
}

/** How a worker stands: Orca's own state first, else the state of its route. */
export function workerStatus(entry: Pick<WorkerEntry, 'outcome' | 'route'>): WorkerStatus {
  const known = entry.outcome ? ORCA_STATE[entry.outcome] : entry.route?.state ? ROUTE_STATE[entry.route.state] : undefined
  if (known) return known
  const state = entry.outcome ?? entry.route?.state ?? null
  const words = state?.replace(/[_-]+/g, ' ').trim()
  if (!words) return { label: 'Unknown', tone: 'neutral', mark: 'unsure', rank: 6, meaning: entry.route ? 'Neither Orca nor OrcaCompass gave a state for this worker.' : 'Orca gave no state for this worker.' }
  // A state this panel has no words for is shown as it was reported, never guessed into another.
  return { label: words.charAt(0).toUpperCase() + words.slice(1), tone: 'neutral', mark: 'unsure', rank: 6, meaning: `${entry.outcome ? 'Orca' : 'OrcaCompass'} reports this state. This panel has no description for it.` }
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
