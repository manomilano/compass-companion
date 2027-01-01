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

const WINDOW_WORD = /^(weekly|session|daily|monthly|hourly|\d+[hdm])$/i

function windowLength(minutes: number): string {
  if (minutes === 10_080) return 'Weekly'
  if (minutes === 1_440) return 'Daily'
  if (minutes >= 40_320 && minutes <= 44_640) return 'Monthly'
  return minutes % 1_440 === 0 ? `${minutes / 1_440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
}

/**
 * Which models a usage window counts, read from its name: null when it counts all of the agent's
 * models. An agent can hold separate limits for separate models ("bucket:Gemini Models 5h",
 * "fableWeekly"), and one of them being full says nothing about the others. This only names what
 * OrcaCompass reported; it computes nothing. `agent` is the agent that holds the window.
 */
export function poolGroup(name: string, agent?: string): string | null {
  const bucket = /^bucket:\s*(.+)$/i.exec(name)
  const words = (bucket ? bucket[1]! : name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')).trim().split(/\s+/)
  let rest = words.filter((word) => !WINDOW_WORD.test(word))
  // A plain name such as "quota" names a window, not a set of models.
  if (!bucket && rest.length === words.length) return null
  if (rest.length > 1 && /^models?$/i.test(rest.at(-1)!)) {
    const lead = rest.slice(0, -1)
    // "Gemini models" is as clear as "Gemini". Alone, "Other" or the agent's own name says nothing.
    const bare = lead.length === 1 && (/^(other|all|rest|remaining)$/i.test(lead[0]!) || lead[0]!.toLowerCase() === agent?.toLowerCase())
    rest = bare ? [lead[0]!, 'models'] : lead
  }
  const text = rest.join(' ').replace(/\s+and\s+/gi, '/')
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : null
}

/** A window's name for a person: its models when it has its own, then how long it runs. */
export function windowLabel(pool: { name: string; windowMinutes: number | null }, agent?: string): string {
  const group = poolGroup(pool.name, agent)
  if (group === null) return poolLabel(pool.name)
  const named = pool.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_:-]+/).find((word) => WINDOW_WORD.test(word))
  const length = pool.windowMinutes !== null && pool.windowMinutes > 0 ? windowLength(pool.windowMinutes) : named ? poolLabel(named) : null
  return length ? `${group} · ${length}` : group
}

/** A shape drawn beside the word, so a status never rests on colour alone. */
export type WorkerMark = 'live' | 'done' | 'failed' | 'halted' | 'unsure'

export interface WorkerStatus {
  /** One of five words. Orca and OrcaCompass report sixteen states between them: too many to scan. */
  label: string
  tone: Tone
  mark: WorkerMark
  /** What exactly was reported, in a sentence: the detail the word leaves out. */
  meaning: string
  /** Where it sits when statuses are listed: work in flight first, then what went wrong. */
  rank: number
}

type Kind = Omit<WorkerStatus, 'meaning'>
const IN_PROGRESS: Kind = { label: 'In progress', tone: 'accent', mark: 'live', rank: 0 }
const FAILED: Kind = { label: 'Failed', tone: 'danger', mark: 'failed', rank: 1 }
const DONE: Kind = { label: 'Done', tone: 'success', mark: 'done', rank: 2 }
const STOPPED: Kind = { label: 'Stopped', tone: 'neutral', mark: 'halted', rank: 3 }
const UNKNOWN: Kind = { label: 'Unknown', tone: 'neutral', mark: 'unsure', rank: 4 }

/** Every state Orca gives a worker. */
const ORCA_STATE: Record<string, WorkerStatus> = {
  starting: { ...IN_PROGRESS, meaning: 'Orca is starting this worker.' },
  ready: { ...IN_PROGRESS, meaning: 'Orca started this worker and it has not reported a result yet.' },
  running: { ...IN_PROGRESS, meaning: 'Orca started this worker and it has not reported a result yet.' },
  in_progress: { ...IN_PROGRESS, meaning: 'Orca started this worker and it has not reported a result yet.' },
  stopping: { ...IN_PROGRESS, meaning: 'Orca is stopping this worker.' },
  failed: { ...FAILED, meaning: 'The worker reported that it could not finish the task, or it ended without reporting.' },
  succeeded: { ...DONE, meaning: 'The worker reported that it finished the task.' },
  completed: { ...DONE, meaning: 'The worker reported that it finished the task.' },
  stopped: { ...STOPPED, meaning: 'The worker was stopped before it reported a result.' },
  abandoned: { ...STOPPED, meaning: 'The task was taken away from this worker without confirming that it stopped. It may still be running.' },
  start_unknown: { ...UNKNOWN, meaning: 'Orca could not confirm that this worker started.' },
  stop_unknown: { ...UNKNOWN, meaning: 'Orca could not confirm that this worker stopped. It may still be running.' },
  unsupervised: { ...UNKNOWN, meaning: 'The task was handed to an agent Orca does not supervise, so Orca has no result for it.' }
}

/** Every state OrcaCompass gives a route. It is read only when Orca gave the worker no state. */
const ROUTE_STATE: Record<string, WorkerStatus> = {
  pending: { ...IN_PROGRESS, meaning: 'OrcaCompass reserved quota for this route and is waiting for its worker to start.' },
  running: { ...IN_PROGRESS, meaning: 'OrcaCompass counts this worker as running. Orca gave no state for it.' },
  cancelled_after_consumption: { ...STOPPED, meaning: 'OrcaCompass recorded that the worker ended without reporting success, or that its launch was never confirmed.' },
  failed_before_launch: { ...STOPPED, meaning: 'The route was given up before a worker started.' },
  // OrcaCompass closes a route as completed when the worker is gone too, so this is not a success.
  completed: { ...UNKNOWN, meaning: 'OrcaCompass closed this route as finished. Orca gave no result for the worker, so whether it succeeded is not known.' },
  released: { ...UNKNOWN, meaning: 'The quota reserved for this route was given back after the worker ended. OrcaCompass no longer records how it ended.' }
}

/** How a worker stands: Orca's own state first, else the state of its route. */
export function workerStatus(entry: Pick<WorkerEntry, 'outcome' | 'route'>): WorkerStatus {
  const known = entry.outcome ? ORCA_STATE[entry.outcome] : entry.route?.state ? ROUTE_STATE[entry.route.state] : undefined
  if (known) return known
  const state = (entry.outcome ?? entry.route?.state ?? '').replace(/[_-]+/g, ' ').trim()
  if (!state) return { ...UNKNOWN, meaning: entry.route ? 'Neither Orca nor OrcaCompass gave a state for this worker.' : 'Orca gave no state for this worker.' }
  // A state this panel has no words for is quoted as it was reported, never guessed into another.
  return { ...UNKNOWN, meaning: `${entry.outcome ? 'Orca' : 'OrcaCompass'} reports this worker as “${state}”. This panel has no description for that state.` }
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

/**
 * The time left until a moment, in its two largest units: "1 d 19 h", "4 h 40 min", "25 min".
 * A countdown rounded to one unit hides most of a day ("43 h") or most of an hour. `short` is the
 * same for a narrow table cell: "1d 19h". Null once the moment has come.
 */
export function timeLeft(at: number, now: number, short = false): string | null {
  const minutes = Math.round((at - now) / 60_000)
  if (minutes < 1) return null
  const hours = Math.round(minutes / 60)
  const parts: [number, string][] = minutes >= 1_440 ? [[Math.floor(hours / 24), 'd'], [hours % 24, 'h']] : [[Math.floor(minutes / 60), 'h'], [minutes % 60, short ? 'm' : 'min']]
  return parts.filter(([count]) => count > 0).map(([count, unit]) => (short ? `${count}${unit}` : `${count} ${unit}`)).join(' ')
}
