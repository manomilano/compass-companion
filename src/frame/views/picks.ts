// P2: where each tier would go right now, with the dry run behind a row when it is selected.
// Every request here is a dry run: nothing can launch a worker or hold quota.
import { DEMANDS, LEVELS, type Demand, type Level, type Result, type RouteOption, type RoutePreview } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { orUnknown, percent } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { actions, badge, button, callout, disclosure, failureNote, muted, relative, routeChip, select, skeleton, table, unread } from './parts.ts'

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

/** The body of the Models tab's "picked now" section. */
export function routePicks(app: App): VNode {
  const { overview: data, overviewBusy: loading, overviewError: error, routes, routeBusy, routeFocus: focus } = app.state

  if (!data) {
    if (loading) return skeleton('Asking OrcaCompass where each tier would go', 4)
    return unread(error, 'The picks have not been read yet.', () => app.loadOverview())
  }

  const custom = routes.custom
  const rows = [
    ...data.tiers.map(({ tier, status, pick }) => ({
      key: tier, cells: { tier: TITLE[tier]!, ...routeCells(status, pick) }
    })),
    ...(custom?.ok ? [{ key: 'custom', cells: { tier: TITLE.custom!, ...routeCells(custom.value.status, custom.value.pick) } }] : [])
  ]
  const dryRun = app.state.capabilities?.routeDryRun

  return h(
    'div',
    { class: 'stack' },
    muted('The route a new worker of each tier would get, by strength and by the usage left right now. ', loading ? 'Refreshing…' : ['Read ', relative(data.fetchedAt, app.state.now), '.']),
    error ? failureNote(error) : null,
    table({
      label: 'Route per tier',
      columns: [
        { key: 'tier', label: 'Tier', class: 'tier' },
        { key: 'route', label: 'Agent / model' },
        { key: 'effort', label: 'Effort' }
      ],
      rows,
      mode: dryRun && !routeBusy ? 'single' : undefined,
      selected: focus ? [focus] : [],
      onSelect: (keys) => app.focusRoute(keys[0] ?? null),
      empty: 'OrcaCompass reported no tiers.'
    }),
    !dryRun ? muted('This CLI does not support dry runs.') : focus ? detail(app, focus, routeBusy === focus ? undefined : routes[focus]) : muted('Select a tier for a dry run. Nothing is launched or reserved.'),
    app.state.capabilities?.routeNeeds && dryRun ? disclosure(app, 'routing.custom', 'Try your own needs', () => customNeeds(app, routeBusy !== null)) : null
  )
}
