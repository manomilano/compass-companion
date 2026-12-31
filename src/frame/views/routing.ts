// P2 and P3: where each tier would go right now, as a table, with the dry run behind a row when
// it is selected, and below it the workers Orca launched. Every routing request is a dry run and
// the history is read-only; nothing here can launch a worker or hold quota.
import { DEMANDS, LEVELS, type Demand, type Level, type Result, type RouteOption, type RoutePreview, type WorkerEntry } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { orUnknown, percent, workerOutcome, workerTone } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { actions, badge, button, callout, disclosure, failureNote, keyValues, muted, relative, routeChip, sectionLabel, select, skeleton, table, unread } from './parts.ts'

const LEVEL_OPTIONS = LEVELS.map((level) => ({ value: level as string, label: level as string }))
const TITLE: Record<string, string> = { light: 'Light', daily: 'Daily', advanced: 'Advanced', frontier: 'Frontier', custom: 'Custom' }

function routeCells(status: string | null, pick: RouteOption | null) {
  if (!pick) return { route: status === 'decide' ? 'Asks you' : 'No route', effort: '—' }
  return {
    route: [h('strong', null, orUnknown(pick.agent)), ' ', h('span', { class: 'model' }, orUnknown(pick.model))],
    effort: pick.effort ?? '—'
  }
}

function detail(app: App, label: string, result: Result<RoutePreview> | undefined): VNode {
  if (!result) return skeleton(`Previewing ${label}`, 3)
  if (!result.ok) return failureNote(result.error)
  const view = result.value
  const pick = view.pick
  const facts = [
    view.costTier ? `${view.costTier} cost` : null,
    pick?.confidence ? `${pick.confidence} confidence` : null,
    typeof pick?.prospective === 'number' ? `${percent(pick.prospective)} used after this worker` : null
  ].filter(Boolean)
  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'row' },
      h('h3', { class: 'card-title' }, TITLE[label] ?? label),
      badge(view.status === 'ok' ? 'success' : 'warning', view.status === 'ok' ? 'Would route' : view.status === 'decide' ? 'Would ask you' : view.status === 'none' ? 'No route' : orUnknown(view.status)),
      badge('neutral', 'Preview')
    ),
    pick ? h('div', null, routeChip(pick.agent, pick.model, pick.effort)) : null,
    muted('Previewed ', relative(view.previewedAt, app.state.now), facts.length ? ` · ${facts.join(' · ')}` : null),
    view.unexpectedReservation ? callout('danger', 'This dry run reported a reservation', h('p', null, 'That should never happen. Check `orcacompass status` and report it to OrcaCompass.')) : null,
    view.warnings.map((warning) => callout('warning', null, h('p', null, warning))),
    view.options.map((option) => h('p', null, h('strong', null, option.kind), ' ', option.text)),
    view.alternatives.length
      ? table({
          label: 'Next in line',
          columns: [
            { key: 'route', label: 'Next in line' },
            { key: 'effort', label: 'Effort' },
            { key: 'note', label: 'Note', class: 'wide' }
          ],
          rows: view.alternatives.map((option, index) => ({
            key: String(index),
            cells: { ...routeCells(null, option), note: option.blocked ? 'Quota exhausted' : (option.reason ?? '') }
          }))
        })
      : null,
    view.reasons.length ? disclosure(app, `route.why.${label}`, 'Why this route', () => view.reasons.map((reason) => muted(reason))) : null,
    view.skipped.length
      ? disclosure(app, `route.out.${label}`, `Left out (${view.skipped.length})`, () =>
          table({
            label: 'Left out and why',
            columns: [
              { key: 'what', label: 'Agent or model', class: 'mono' },
              { key: 'reason', label: 'Reason' }
            ],
            rows: view.skipped.map((item, index) => ({ key: String(index), cells: { what: [item.agent, item.model].filter(Boolean).join(' · ') || 'Unknown', reason: item.reason ?? 'No reason given' } })),
            scroll: true
          })
        )
      : null
  )
}

function customNeeds(app: App, locked: boolean): VNode {
  const { needCoding, needAgentic, needReasoning, needDemand } = app.state
  return h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: 'grid-3' },
      select('Coding', needCoding, LEVEL_OPTIONS, (value) => app.set({ needCoding: value as Level })),
      select('Agentic', needAgentic, LEVEL_OPTIONS, (value) => app.set({ needAgentic: value as Level })),
      select('Reasoning', needReasoning, LEVEL_OPTIONS, (value) => app.set({ needReasoning: value as Level }))
    ),
    select('Effort demand', needDemand, [{ value: 'default', label: 'Default' }, ...DEMANDS.map((item) => ({ value: item as string, label: item as string }))], (value) => app.set({ needDemand: value as Demand | 'default' })),
    actions(button('Preview', { small: true, disabled: locked, onPress: () => app.previewCustom() }))
  )
}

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

function history(app: App): VNode {
  const { history: data, historyBusy, historyError, workerFocus, now } = app.state
  const open = data?.entries.find((entry) => entry.key === workerFocus)
  return h(
    'div',
    { class: 'stack' },
    sectionLabel('Worker history'),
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
      : historyBusy
        ? skeleton('Asking Orca for its recent workers', 3)
        : null,
    open ? workerCard(app, open) : null,
    data && data.entries.length > 0 ? muted(open ? null : 'Select a worker for details. ', data.more ? `Showing the newest ${data.entries.length} workers.` : null) : null
  )
}

export function routingTab(app: App): VNode {
  const { overview: data, overviewBusy: loading, overviewError: error, routes, routeBusy, routeFocus: focus } = app.state

  if (!data) {
    if (loading) return skeleton('Asking OrcaCompass where each tier would go', 5)
    if (app.state.installState?.cli.status === 'missing') return muted('Install OrcaCompass to see its routing.')
    return unread(error, 'Routing has not been read yet.', () => app.loadRouting())
  }

  const custom = routes.custom
  const rows = [
    ...data.tiers.map(({ tier, status, pick }) => ({
      key: tier, cells: { tier: TITLE[tier]!, ...routeCells(status, pick) }
    })),
    ...(custom?.ok ? [{ key: 'custom', cells: { tier: TITLE.custom!, ...routeCells(custom.value.status, custom.value.pick) } }] : [])
  ]

  return h(
    'div',
    { class: 'stack-lg' },
    h('div', { class: 'between' }, sectionLabel('Route preview'), muted(loading ? 'Refreshing…' : ['Read ', relative(data.fetchedAt, app.state.now)])),
    error ? failureNote(error) : null,
    table({
      label: 'Route per tier',
      columns: [
        { key: 'tier', label: 'Tier', class: 'tier' },
        { key: 'route', label: 'Agent / model' },
        { key: 'effort', label: 'Effort' }
      ],
      rows,
      mode: app.state.capabilities?.routeDryRun && !routeBusy ? 'single' : undefined,
      selected: focus ? [focus] : [],
      onSelect: (keys) => app.focusRoute(keys[0] ?? null),
      empty: 'OrcaCompass reported no tiers.'
    }),
    !app.state.capabilities?.routeDryRun ? muted('This CLI does not support dry runs.') : focus ? detail(app, focus, routeBusy === focus ? undefined : routes[focus]) : muted('Select a tier for a dry run. Nothing is launched or reserved.'),
    app.state.capabilities?.routeNeeds && app.state.capabilities.routeDryRun ? disclosure(app, 'routing.custom', 'Custom needs', () => customNeeds(app, routeBusy !== null)) : muted('Custom needs are unavailable in this CLI.'),
    h('hr', { class: 'route-line' }),
    history(app)
  )
}
