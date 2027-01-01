// P3: the workers Orca launched, running and ended, what each was asked and which project it
// worked in. The tab is called Workers because a worker still in progress is not history. Read-only:
// nothing here can start, stop or change a worker.
import type { WorkerEntry } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { workerStatus, type WorkerStatus } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { callout, failureNote, keyValues, muted, relative, sectionLabel, skeleton, table, unread } from './parts.ts'

/** When a worker was routed if OrcaCompass still says, else when Orca created its task. */
function happenedAt(entry: WorkerEntry): number | null {
  return entry.route?.startedAt ?? entry.route?.createdAt ?? entry.taskCreatedAt
}

/** The last part of a folder path, which is usually the project's own name. */
function folderName(path: string | null): string | null {
  return path?.split(/[\\/]/).filter(Boolean).at(-1) ?? null
}

/**
 * The project gets a row of its own only when the path does not already end in its name: a
 * worktree in a folder named after its branch, or a worker whose folder Orca did not give.
 */
export function namesProject(entry: Pick<WorkerEntry, 'from' | 'location'>): boolean {
  if (entry.location === null) return true
  return entry.from !== null && entry.from.toLowerCase() !== folderName(entry.location)?.toLowerCase()
}

/** The shape that goes with a status. The word beside it says the same, so it is hidden from readers. */
function mark(status: WorkerStatus): VNode {
  return h('span', { class: `mark mark-${status.mark} tone-${status.tone}`, 'aria-hidden': 'true' })
}

/** Every status in the list with how many workers have it, work in flight first. */
export function statusCounts(entries: WorkerEntry[]): { status: WorkerStatus; count: number }[] {
  const found = new Map<string, { status: WorkerStatus; count: number }>()
  for (const entry of entries) {
    const status = workerStatus(entry)
    const seen = found.get(status.label)
    if (seen) seen.count += 1
    else found.set(status.label, { status, count: 1 })
  }
  // Sorting is stable: statuses of one rank keep the order they first appear in.
  return [...found.values()].sort((a, b) => a.status.rank - b.status.rank)
}

function workerCard(app: App, entry: WorkerEntry): VNode {
  const route = entry.route
  const status = workerStatus(entry)
  const asked = app.state.workerDetails[entry.key]
  const model = route?.model ?? (asked?.ok ? asked.value.model : null)
  const effort = route?.effort ?? (asked?.ok ? asked.value.effort : null)
  const waiting = !route?.model && entry.dispatchId !== null && asked === undefined
  const at = happenedAt(entry)
  const answer = asked?.ok ? asked.value : null
  // Until Orca answers, the start of the task from the list stands in for the whole text.
  const text = answer?.task ?? entry.requestDetail
  return h(
    'section',
    { class: 'card worker-detail' },
    h('div', { class: 'between' }, h('h3', { class: 'card-title' }, entry.request ?? 'Unknown task'), h('span', { class: `badge badge-${status.tone} status` }, mark(status), status.label)),
    h('p', { class: 'muted status-meaning' }, status.meaning),
    // The whole text, as it was written, in a box that scrolls; a title alone would only be repeated.
    text && text !== entry.request
      ? [
          h('p', { class: 'kv-caption' }, 'What the worker was asked'),
          h('pre', { class: 'task-text', tabindex: '0', role: 'region', 'aria-label': 'What the worker was asked' }, text),
          answer?.taskCut ? muted('The text is longer than this. The panel stops reading there.') : null
        ]
      : null,
    // Rows Orca gave no answer for are left out, so every row shown says something.
    keyValues(
      [
        ...(route?.agent ? [{ label: 'Agent', value: route.agent, hint: 'The coding agent that ran this task' }] : []),
        { label: 'Model', value: waiting ? 'Asking Orca…' : model ?? 'Unknown', hint: 'The model the agent ran this task with' },
        ...(effort ? [{ label: 'Effort', value: effort, hint: 'How much the model was told to think before acting' }] : []),
        ...(namesProject(entry) ? [{ label: 'Project', value: entry.from ?? 'Unknown', hint: 'The Orca project the task belonged to' }] : []),
        ...(entry.location ? [{ label: 'Project path', value: entry.location, mono: true, hint: 'The project folder on this computer the worker did its work in' }] : []),
        ...(entry.workspace && entry.workspace !== entry.from ? [{ label: 'Workspace', value: entry.workspace, hint: 'The Orca workspace, usually a branch of the project, the worker ran in' }] : []),
        ...(entry.startedBy ? [{ label: 'Asked by', value: entry.startedBy, hint: 'The agent that handed this task to the worker' }] : []),
        ...(entry.host ? [{ label: 'Computer', value: entry.host, hint: 'The other computer this worker ran on' }] : []),
        ...(answer?.orchestrator ? [{ label: 'Orchestrator ID', value: answer.orchestrator, mono: true, hint: 'Orca’s id for the session that started this worker: the chat or terminal that orchestrated it' }] : []),
        ...(at !== null ? [{ label: 'Started', value: relative(at, app.state.now), hint: route ? 'When OrcaCompass routed the worker' : 'When Orca created the task' }] : [])
      ],
      'Worker facts'
    ),
    entry.request === null && !text ? muted(entry.dispatchId ? 'Orca did not return this worker’s task, so its request is unknown.' : 'This route has no worker in Orca yet, so there is no request to show.') : null,
    asked && !asked.ok ? failureNote(asked.error) : null
  )
}

export function historyTab(app: App): VNode {
  const { history: data, historyBusy, overviewBusy, historyError, workerFocus, workerFilter, now } = app.state
  const loading = historyBusy || overviewBusy

  if (!data && !historyError) {
    if (app.state.installState?.cli.status === 'missing') return muted('Install OrcaCompass to see the workers it routed.')
    if (loading || !app.state.installState) return skeleton('Asking Orca for its recent workers', 5)
    return unread(null, 'The workers have not been read yet.', () => app.loadWorkers())
  }

  const counts = data ? statusCounts(data.entries) : []
  // A filter for a status no worker has any more shows everything instead of an empty list.
  const only = counts.some((item) => item.status.label === workerFilter) ? workerFilter : null
  const shown = data ? data.entries.filter((entry) => only === null || workerStatus(entry).label === only) : []
  const open = shown.find((entry) => entry.key === workerFocus)
  // When Orca has more workers than the list holds, the heading says these are the latest ones.
  const count = data ? `${data.entries.length} ${data.entries.length === 1 ? 'worker' : 'workers'}` : ''
  const total = data ? (data.more ? `Latest ${count}` : count) : 'Workers'
  const chip = (label: string, count: number, value: string | null, status?: WorkerStatus): VNode =>
    h(
      'button',
      { type: 'button', class: 'chip', 'aria-pressed': String(only === value), 'aria-label': `${label}, ${count} ${count === 1 ? 'worker' : 'workers'}`, title: status?.meaning, onclick: () => app.filterWorkers(value) },
      status ? mark(status) : null,
      label,
      h('span', { class: 'count' }, String(count))
    )
  return h(
    'div',
    { class: 'stack-lg' },
    h('div', { class: 'between' }, sectionLabel(only === null ? total : `${shown.length} of ${data?.more ? `the latest ${count}` : count}`), data ? muted(loading ? 'Refreshing…' : ['Read ', relative(data.fetchedAt, now)]) : null),
    historyError ? failureNote(historyError) : null,
    data?.note ? callout('warning', null, h('p', null, data.note)) : null,
    // One kind of result needs no filter: every row already says it.
    data && counts.length > 1
      ? h('div', { class: 'filters', role: 'group', 'aria-label': 'Show workers by result' }, chip('All', data.entries.length, null), counts.map((item) => chip(item.status.label, item.count, item.status.label, item.status)))
      : null,
    data
      ? table({
          label: 'Worker history',
          columns: [
            { key: 'request', label: 'Task' },
            { key: 'from', label: 'Project' }
          ],
          rows: shown.map((entry) => {
            const at = happenedAt(entry)
            const status = workerStatus(entry)
            // The result sits under the task at every width, as a shape, a word and a colour.
            const result = h('span', { class: `row-status tone-${status.tone}`, title: status.meaning }, mark(status), h('span', { class: 'status-word' }, status.label), at === null ? null : h('span', { class: 'row-when' }, relative(at, now)))
            return { key: entry.key, cells: { request: [h('span', { class: 'request-text' }, entry.request ?? 'Unknown'), result], from: h('strong', null, entry.from ?? 'Unknown') } }
          }),
          mode: 'single',
          selected: open ? [open.key] : [],
          onSelect: (keys) => app.focusWorker(keys[0] ?? null),
          empty: 'Orca has not launched a worker yet.',
          scroll: true
        })
      : loading
        ? skeleton('Asking Orca for its recent workers', 3)
        : null,
    open ? workerCard(app, open) : null,
    shown.length > 0 && !open ? muted('Select a worker for details.') : null
  )
}

