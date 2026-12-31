// Orca's own record of the workers it launched: the workspace each ran in, the task it was
// given and who started it. Read-only: four fixed listing commands on this computer's Orca. Nothing here can start,
// stop or change a worker, and nothing read here is stored: it is asked again each time.
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Failure, ReservationView, Result, WorkerDetail, WorkerEntry, WorkerHistory } from '../shared/types.ts'
import { findOnPath } from './discover.ts'
import { displayCommand } from './exec.ts'
import { list, num, rec, str } from './model.ts'
import type { System } from './system.ts'
import type { Directory } from './workspace.ts'

/** How many of Orca's newest workers the history lists. */
export const HISTORY_ROWS = 40
/** Tasks are read per Run; rows of Runs past this many keep an unknown request. */
export const MAX_RUNS = 8
const TITLE_CHARS = 160
const DETAIL_CHARS = 280
/** The whole text of one task, read only for a row the person opened. */
export const TASK_CHARS = 20_000
/** The only form of id ever passed on a command line. */
const ID = /^[A-Za-z0-9_-]{4,64}$/
/** Variables that point Orca's command line at another machine: this reader stays on this one. */
const REMOTE_SELECTORS = new Set(['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE'])

export const ORCA_COMMANDS = {
  workers: ['orchestration', 'worker-list', '--limit', String(HISTORY_ROWS), '--full', '--json'],
  tasks: (runId: string) => ['orchestration', 'task-list', '--run', runId, '--full', '--json'],
  worker: (dispatchId: string) => ['orchestration', 'worker-show', '--dispatch', dispatchId, '--json'],
  dispatch: (taskId: string) => ['orchestration', 'dispatch-show', '--task', taskId, '--full', '--json']
} as const

interface OrcaWorker {
  dispatchId: string
  taskId: string | null
  runId: string | null
  outcome: string | null
  workspaceId: string | null
  host: string | null
  parentTask: string | null
  provider: string | null
  coordinator: string | null
}

interface TaskFacts {
  title: string | null
  detail: string | null
  createdAt: number | null
  endedAt: number | null
}

function fail(code: Failure['code'], message: string, extra: Partial<Failure> = {}): { ok: false; error: Failure } {
  return { ok: false, error: { code, message, ...extra } }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** One line of text, bounded; null when there is nothing to show. */
function line(value: string | null, max: number): string | null {
  const flat = value?.replace(/\s+/g, ' ').trim()
  if (!flat) return null
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/** Text of several lines as it was written, bounded; null when there is nothing to show. */
function block(value: string | null, max: number): { text: string | null; cut: boolean } {
  const text = value
    ?.replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim()
  if (!text) return { text: null, cut: false }
  return text.length > max ? { text: text.slice(0, max).trimEnd(), cut: true } : { text, cut: false }
}

/** Orca writes times as ISO text, or as `YYYY-MM-DD HH:MM:SS` in UTC. */
function time(value: unknown): number | null {
  const text = str(value)
  if (!text) return num(value)
  const at = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(text) ? `${text.replace(' ', 'T')}Z` : text)
  return Number.isFinite(at) ? at : null
}

function workerRow(value: unknown): OrcaWorker | null {
  const r = rec(value)
  const dispatchId = r ? str(r.dispatchId) : null
  if (!r || !dispatchId || !ID.test(dispatchId)) return null
  const projection = rec(r.projection)
  const host = rec(projection?.host)
  const hostKind = str(host?.kind) ?? str(r.host)
  const runId = str(r.runId) ?? str(projection?.runId)
  return {
    dispatchId,
    taskId: str(r.taskId) ?? str(projection?.taskId),
    runId: runId && ID.test(runId) ? runId : null,
    outcome: str(r.workerState) ?? str(r.state) ?? str(projection?.outcome),
    parentTask: str(rec(projection?.parent)?.taskId),
    provider: str(rec(projection?.provider)?.id),
    coordinator: line(str(r.coordinatedFrom), 80),
    workspaceId: str(rec(projection?.workspace)?.id) ?? str(r.workspace),
    host: hostKind === null || hostKind === 'local' ? null : (str(host?.id) ?? hostKind)
  }
}

function taskRow(value: unknown): [string, TaskFacts] | null {
  const r = rec(value)
  const id = r ? str(r.id) : null
  if (!r || !id) return null
  return [
    id,
    {
      title: line(str(r.task_title) ?? str(r.title) ?? str(r.display_name), TITLE_CHARS),
      detail: line(str(r.spec), DETAIL_CHARS),
      createdAt: time(r.created_at),
      endedAt: time(r.completed_at)
    }
  ]
}

/** The documented worktree id is <repo id>::<path>. A folder name is never a project. */
function place(workspaceId: string | null, known: Directory) {
  const cut = workspaceId?.indexOf('::') ?? -1
  const matches = known.workspaces.filter((item) => item.id === workspaceId)
  const match = matches.length === 1 ? matches[0] : undefined
  const projectId = str(match?.projectId) ?? (cut > 0 ? workspaceId!.slice(0, cut) : null)
  const projects = known.projects.filter((item) => item.id === projectId)
  const project = str(match?.project) ?? (projects.length === 1 ? projects[0]!.name : null)
  return {
    from: line(project, 100),
    workspace: line(match?.name ?? null, 100),
    location: match?.path ?? (cut > 0 ? workspaceId!.slice(cut + 2) : null)
  }
}

function routedOnly(route: ReservationView): WorkerEntry {
  return {
    key: `route:${route.id}`,
    dispatchId: route.dispatchId,
    request: null,
    requestDetail: null,
    from: null,
    workspace: null,
    startedBy: null,
    location: null,
    host: null,
    outcome: null,
    taskCreatedAt: null,
    taskEndedAt: null,
    route
  }
}

export class OrcaWorkers {
  private readonly sys: System
  private readonly redact: (text: string) => string
  private readonly workspaces: () => Promise<Directory>

  constructor(sys: System, redact: (text: string) => string, workspaces: () => Promise<Directory>) {
    this.sys = sys
    this.redact = redact
    this.workspaces = workspaces
  }

  /** The command line of the Orca this worker runs inside, else the first one on the search path. */
  private executable(): string | null {
    const named = this.sys.env.ORCA_CLI_COMMAND
    if (named && isAbsolute(named) && isFile(named)) return named
    return findOnPath('orca', this.sys)[0] ?? null
  }

  /** Runs one listing command and returns the `result` of Orca's answer. */
  private async read(args: readonly string[], signal?: AbortSignal): Promise<Result<Record<string, unknown>>> {
    const command = displayCommand('orca', args)
    const file = this.executable()
    if (!file) return fail('unsupported', 'Orca’s command line was not found.', { command })
    const env = Object.fromEntries(Object.entries(this.sys.env).filter(([key]) => !REMOTE_SELECTORS.has(key.toUpperCase())))
    const result = await this.sys.run(file, [...args], { env, cwd: this.sys.home, signal, timeoutMs: 20_000 })
    if (result.cancelled) return fail('cancelled', 'Cancelled.', { command })
    if (result.timedOut) return fail('timeout', `${command} did not finish in time.`, { command })
    if (result.truncated) return fail('too_large', `${command} printed more than this panel reads.`, { command })
    if (result.error) return fail('spawn_failed', `Could not start Orca’s command line: ${this.redact(result.error)}`, { command })
    let document: Record<string, unknown> | null = null
    try {
      document = rec(JSON.parse(result.stdout))
    } catch {
      document = null
    }
    if (result.code !== 0) {
      const said = line(str(rec(document?.error)?.message), 200)
      return fail('exit_nonzero', said ? this.redact(said) : `${command} exited with code ${result.code}.`, { command, exitCode: result.code })
    }
    const value = rec(document?.result)
    if (document?.ok !== true || !value) return fail('invalid_json', `Orca answered ${command} with an unexpected document.`, { command })
    return { ok: true, value }
  }

  /**
   * The newest workers Orca launched, each with OrcaCompass's record when it still has one.
   * Never fails: without Orca's part, OrcaCompass's records are listed alone with the reason.
   */
  async history(records: readonly ReservationView[], signal?: AbortSignal): Promise<WorkerHistory> {
    const fetchedAt = this.sys.now()
    const newestFirst = (items: ReservationView[]) => items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).map(routedOnly)
    const listed = await this.read(ORCA_COMMANDS.workers, signal)
    if (!listed.ok) {
      return { entries: newestFirst([...records]), note: `Orca did not list its workers, so where each one came from is not shown. ${listed.error.message}`, more: false, fetchedAt }
    }
    const rows = list(listed.value.workers)
      .map(workerRow)
      .filter((item): item is OrcaWorker => item !== null)
      .slice(0, HISTORY_ROWS)
    const runIds = [...new Set(rows.map((row) => row.runId).filter((id): id is string => id !== null))].slice(0, MAX_RUNS)
    const [known, ...taskLists] = await Promise.all([this.workspaces(), ...runIds.map((id) => this.read(ORCA_COMMANDS.tasks(id), signal))])

    const tasks = new Map<string, TaskFacts>()
    let unread = 0
    for (const answer of taskLists) {
      if (!answer.ok) {
        unread += 1
        continue
      }
      for (const item of list(answer.value.tasks)) {
        const parsed = taskRow(item)
        if (parsed) tasks.set(parsed[0], parsed[1])
      }
    }

    const routes = new Map<string, ReservationView>()
    for (const record of records) if (record.dispatchId) routes.set(record.dispatchId, record)
    const seen = new Set<string>()
    const entries: WorkerEntry[] = rows.map((row) => {
      seen.add(row.dispatchId)
      const parents = row.parentTask ? rows.filter((other) => other.taskId === row.parentTask && other.runId === row.runId) : []
      const task = row.taskId ? tasks.get(row.taskId) : undefined
      return {
        key: row.dispatchId,
        dispatchId: row.dispatchId,
        request: task?.title ?? null,
        requestDetail: task?.detail ?? null,
        ...place(row.workspaceId, known),
        host: row.host,
        startedBy: row.coordinator ?? (parents.length === 1 ? parents[0]!.provider : null),
        outcome: row.outcome,
        taskCreatedAt: task?.createdAt ?? null,
        taskEndedAt: task?.endedAt ?? null,
        route: routes.get(row.dispatchId) ?? null
      }
    })
    // Routed workers Orca did not list: not launched yet, or older than the rows read.
    const unlisted = newestFirst(records.filter((record) => !record.dispatchId || !seen.has(record.dispatchId)))

    const notes: string[] = []
    if (unread > 0) notes.push(`Orca did not return the tasks of ${unread === 1 ? 'one Run' : `${unread} Runs`}, so those requests are not shown.`)
    const scope = str(rec(listed.value.scope)?.source)
    if (scope !== null && scope !== 'all') notes.push('Orca listed the workers of one Run only.')
    const more = rec(listed.value.page)?.hasMore === true || (listed.value.nextCursor !== undefined && listed.value.nextCursor !== null)
    return { entries: [...unlisted, ...entries], note: notes.length ? notes.join(' ') : null, more, fetchedAt }
  }

  /**
   * What Orca says about one worker: the model and effort it ran with, the whole text of its task
   * and the session that started it. Asked only for a row the person opened. The task and the
   * starter are extras: when Orca does not give them they stay unknown and the rest still answers.
   */
  async detail(dispatchId: string, signal?: AbortSignal): Promise<Result<WorkerDetail>> {
    if (typeof dispatchId !== 'string' || !ID.test(dispatchId)) return fail('invalid_input', 'That is not a worker id Orca uses.')
    const shown = await this.read(ORCA_COMMANDS.worker(dispatchId), signal)
    if (!shown.ok) return shown
    const settings = rec(shown.value.settings)
    const ran = rec(settings?.runtime)
    const asked = rec(settings?.configured)
    const safe = (id: string | null): string | null => (id !== null && ID.test(id) ? id : null)
    const taskId = safe(str(shown.value.taskId))
    const runId = safe(str(shown.value.runId))
    const [tasks, dispatched] = await Promise.all([
      taskId && runId ? this.read(ORCA_COMMANDS.tasks(runId), signal) : null,
      taskId ? this.read(ORCA_COMMANDS.dispatch(taskId), signal) : null
    ])
    const task = tasks?.ok ? rec(list(tasks.value.tasks).find((item) => str(rec(item)?.id) === taskId)) : null
    const text = block(str(task?.spec), TASK_CHARS)
    // A task handed out again has a newer Dispatch; only this worker's own record names who started it.
    const dispatch = dispatched?.ok ? rec(dispatched.value.dispatch) : null
    const mine = dispatch && str(dispatch.id) === dispatchId ? dispatch : null
    return {
      ok: true,
      value: {
        dispatchId,
        model: str(ran?.model) ?? str(asked?.model),
        effort: str(ran?.effort) ?? str(asked?.effort),
        task: text.text,
        taskCut: text.cut,
        orchestrator: mine ? line(str(mine.creator_orca_session_id) ?? str(mine.creator_handle), 80) : null
      }
    }
  }
}
