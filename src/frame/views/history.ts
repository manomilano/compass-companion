// P3: the workers Orca launched, what each was asked and which project it worked in. Read-only:
// nothing here can start, stop or change a worker.
import type { WorkerEntry } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { workerOutcome, workerTone } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { badge, callout, failureNote, keyValues, muted, relative, routeChip, sectionLabel, skeleton, table, unread } from './parts.ts'

/** When a worker was routed if OrcaCompass still says, else when Orca created its task. */
function happenedAt(entry: WorkerEntry): number | null {
  return entry.route?.startedAt ?? entry.route?.createdAt ?? entry.taskCreatedAt
}

function workerCard(app: App, entry: WorkerEntry): VNode {
  const route = entry.route
  const asked = app.state.workerDetails[entry.key]
  const model = route?.model ?? (asked?.ok ? asked.value.model : null)
  const effort = route?.effort ?? (asked?.ok ? asked.value.effort : null)
  const waiting = !route?.model && entry.dispatchId !== null && asked === undefined
  const at = happenedAt(entry)
  return h(
    'section',
    { class: 'card worker-detail' },
    h('h3', { class: 'card-title' }, entry.request ?? 'Unknown request'),
    h(
      'div',
      { class: 'between' },
      waiting ? h('span', { class: 'muted' }, 'Asking Orca what it ran with…') : model || route?.agent ? routeChip(route?.agent, model, effort) : h('span', { class: 'muted' }, 'Model unknown'),
      badge(workerTone(entry), workerOutcome(entry))
    ),
    entry.requestDetail && entry.requestDetail !== entry.request ? h('p', { class: 'quote' }, entry.requestDetail) : null,
    keyValues(
      [
        { label: 'From', value: entry.from ?? 'Unknown' },
        { label: 'Workspace', value: entry.workspace ?? 'Unknown' },
        { label: 'Started by', value: entry.startedBy ?? 'Unknown' },
        ...(entry.host ? [{ label: 'Host', value: entry.host }] : []),
        ...(entry.location ? [{ label: 'Folder', value: entry.location, mono: true }] : []),
        ...(entry.run ? [{ label: 'Run', value: entry.run }] : []),
        ...(route?.costTier ? [{ label: 'Cost tier', value: route.costTier }] : [])
      ],
      'Worker facts'
    ),
    muted(
      route ? 'Routed by OrcaCompass' : 'No OrcaCompass route on record',
      at !== null ? [' · ', relative(at, app.state.now)] : null,
      route ? null : '. It keeps one for about an hour after a worker ends, and only for workers it routed. The model is the one Orca recorded.'
    ),
    entry.request === null ? muted(entry.dispatchId ? 'Orca did not return this worker’s task, so its request is unknown.' : 'This route has no worker in Orca yet, so there is no request to show.') : null,
    asked && !asked.ok ? failureNote(asked.error) : null
  )
}

export function historyTab(app: App): VNode {
  const { history: data, historyBusy, overviewBusy, historyError, workerFocus, now } = app.state
  const loading = historyBusy || overviewBusy

  if (!data && !historyError) {
    if (app.state.installState?.cli.status === 'missing') return muted('Install OrcaCompass to see the workers it routed.')
    if (loading || !app.state.installState) return skeleton('Asking Orca for its recent workers', 5)
    return unread(null, 'The workers have not been read yet.', () => app.loadWorkers())
  }

  const open = data?.entries.find((entry) => entry.key === workerFocus)
  return h(
    'div',
    { class: 'stack-lg' },
    h('div', { class: 'between' }, sectionLabel(data ? `${data.entries.length}${data.more ? ' newest' : ''} ${data.entries.length === 1 ? 'worker' : 'workers'}` : 'Workers'), data ? muted(loading ? 'Refreshing…' : ['Read ', relative(data.fetchedAt, now)]) : null),
    historyError ? failureNote(historyError) : null,
    data?.note ? callout('warning', null, h('p', null, data.note)) : null,
    data
      ? table({
          label: 'Worker history',
          columns: [
            { key: 'request', label: 'Request' },
            { key: 'from', label: 'From' },
            // A narrow sidebar keeps its room for the request; the result is on the opened row.
            { key: 'result', label: 'Result', class: 'wide' },
            { key: 'when', label: 'When', class: 'wide' }
          ],
          rows: data.entries.map((entry) => {
            const at = happenedAt(entry)
            return { key: entry.key, cells: { request: h('span', { class: 'request-text' }, entry.request ?? 'Unknown'), from: h('strong', null, entry.from ?? 'Unknown'), result: workerOutcome(entry), when: at === null ? '—' : relative(at, now, true) } }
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
    data && data.entries.length > 0 && !open ? muted('Select a worker for details.') : null
  )
}

