// P2: what OrcaCompass would answer to a route request, asked the way an orchestrating agent asks.
// Every request here is a dry run: nothing can launch a worker or hold quota.
import { DEMANDS, LEVELS, type Demand, type Level, type RouteOption, type RoutePreview, type RoutePreviewRequest } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { orUnknown, percent, score, windowLabel } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { actions, badge, button, callout, costBars, costWord, disclosure, failureNote, keyValues, muted, relative, skeleton, table } from './parts.ts'

const WORD: Record<string, string> = { min: 'Min', low: 'Low', mid: 'Mid', high: 'High', top: 'Top', default: 'Auto' }
const LEVEL_CHOICES = LEVELS.map((level) => ({ value: level as string, label: WORD[level] ?? level }))
// Auto sends no effort at all, which leaves it to OrcaCompass.
const EFFORT_CHOICES = [{ value: 'default', label: WORD.default! }, ...DEMANDS.map((item) => ({ value: item as string, label: WORD[item] ?? item }))]

/** One rating of the request: its name, what it measures, and its levels side by side. */
function scale(label: string, hint: string, value: string, choices: { value: string; label: string }[], disabled: boolean, onPick: (value: string) => void): VNode {
  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'field-label between' }, h('span', null, label), h('span', { class: 'scale-hint' }, hint)),
    h(
      'div',
      { class: 'segments', role: 'radiogroup', 'aria-label': label },
      // Four groups hold a "High": each button is named with its group.
      choices.map((choice) => h('button', { type: 'button', role: 'radio', class: 'segment', 'aria-checked': String(choice.value === value), 'aria-label': `${label}: ${choice.label}`, disabled, onclick: () => onPick(choice.value) }, choice.label))
    )
  )
}

/** A request in the words the form uses, so an answer says what it answers. */
export function requestWords(request: RoutePreviewRequest): string {
  const needs = request.needs
  if (!needs) return request.tier ? `${request.tier} tier` : 'no needs'
  return `coding ${needs.coding} · agentic ${needs.agentic} · reasoning ${needs.reasoning} · effort ${request.demand ?? 'auto'}`
}

/**
 * The three best routes for the request: the one OrcaCompass picks, then its next two. A route whose
 * quota is used up cannot take the job, so it holds no place.
 */
export function podium(view: RoutePreview): RouteOption[] {
  if (!view.pick) return []
  return [view.pick, ...view.alternatives.filter((option) => !option.blocked)].slice(0, 3)
}

/** First, second and third as a short list in medal colours. Only the winner carries its effort. */
function places(options: RouteOption[]): VNode {
  return h(
    'ol',
    { class: 'podium', 'aria-label': 'Top routes' },
    options.map((option, index) =>
      h(
        'li',
        { class: `place place-${index + 1}` },
        h('span', { class: 'medal', 'aria-hidden': 'true' }, String(index + 1)),
        h('span', { class: 'place-name' }, [orUnknown(option.agent), orUnknown(option.model), ...(index === 0 && option.effort ? [option.effort] : [])].join(' · '))
      )
    )
  )
}

const AXIS_WORD: Record<string, string> = { coding: 'Coding', agentic: 'Agentic', reasoning: 'Reasoning' }

/**
 * Why the route won, as the few facts that decided it: its score against what the request needs,
 * how full its limit would be, its cost and its effort. OrcaCompass's own sentences carry the same
 * facts inside its quota arithmetic, which nobody reads; only a reason with no row here is quoted.
 */
function why(view: RoutePreview): VNode[] {
  const rule =
    view.how === 'automatic'
      ? 'OrcaCompass takes the limit with the most room left, then the cheapest model on it that is strong enough.'
      : view.how === 'preferred'
        ? 'You set this route as your preference for this kind of job.'
        : null
  const used = view.window?.prospective ?? view.pick?.prospective ?? null
  const rows = [
    ...view.scores
      .filter((item) => item.score !== null || item.cut !== null)
      .map((item) => {
        const short = item.score !== null && item.cut !== null && item.score < item.cut
        const value = item.score === null ? 'No score' : score(item.score)
        return {
          label: AXIS_WORD[item.axis] ?? item.axis,
          value: item.cut === null ? value : h('span', { class: short ? 'warn-text' : undefined }, `${value} · ${short ? 'below the' : 'needs'} ${score(item.cut)}${short ? ' needed' : ''}`),
          hint: 'The model’s score for this kind of work, and the lowest score the request accepts'
        }
      }),
    // Two short lines: one long one breaks in the middle of the window's name.
    ...(used !== null ? [{ label: 'Usage', value: [`${percent(used)} with this worker`, view.window ? h('span', { class: 'kv-sub' }, `of ${windowLabel(view.window, view.pick?.agent ?? undefined)}`) : null], hint: 'How full the limit it was ranked by would be once this worker is counted' }] : []),
    ...(view.costTier ? [{ label: 'Cost', value: [costBars(view.costTier), ' ', costWord(view.costTier)] }] : []),
    ...(view.effort ? [{ label: 'Effort', value: view.effort.charAt(0).toUpperCase() + view.effort.slice(1) }] : [])
  ]
  return [rule ? muted(rule) : null, rows.length ? keyValues(rows, 'Why this route') : null, ...view.notes.map((note) => muted(note))].filter((node): node is VNode => node !== null)
}

function answer(app: App, view: RoutePreview, asked: RoutePreviewRequest | null, changed: boolean): VNode {
  const pick = view.pick
  const top = podium(view)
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
      h('h3', { class: 'card-title' }, 'OrcaCompass answers'),
      badge(view.status === 'ok' ? 'success' : 'warning', view.status === 'ok' ? 'Would route' : view.status === 'decide' ? 'Would ask you' : view.status === 'none' ? 'No route' : orUnknown(view.status)),
      badge('neutral', 'Dry run')
    ),
    asked ? muted('For ', requestWords(asked), '.') : null,
    changed ? h('p', { class: 'warn-text', role: 'status' }, 'The request above changed since this answer. Ask again for a new one.') : null,
    top.length ? places(top) : null,
    muted('Answered ', relative(view.previewedAt, app.state.now), facts.length ? ` · ${facts.join(' · ')}` : null),
    view.unexpectedReservation ? callout('danger', 'This dry run reported a reservation', h('p', null, 'That should never happen. Check `orcacompass status` and report it to OrcaCompass.')) : null,
    view.warnings.map((warning) => callout('warning', null, h('p', null, warning))),
    view.options.map((option) => h('p', null, h('strong', null, option.kind), ' ', option.text)),
    view.pick && why(view).length ? disclosure(app, 'simulate.why', 'Why this route', () => why(view)) : null,
    view.skipped.length
      ? disclosure(app, 'simulate.out', 'Left out', () =>
          table({
            label: 'Left out and why',
            columns: [
              { key: 'what', label: 'Agent or model', class: 'mono' },
              { key: 'reason', label: 'Reason' }
            ],
            rows: view.skipped.map((item, index) => ({ key: String(index), cells: { what: [item.agent, item.model].filter(Boolean).join(' · ') || 'Unknown', reason: item.reason ?? 'No reason given' } })),
            scroll: true
          }),
          false,
          { text: String(view.skipped.length), tone: 'set' }
        )
      : null
  )
}

/** The body of the Models tab's simulator: the rating an orchestrator sends, and OrcaCompass's answer to it. */
export function routeSimulator(app: App): VNode {
  const { needCoding, needAgentic, needReasoning, needDemand, simulation, simulating, simulated, capabilities } = app.state
  if (!capabilities?.routeDryRun || !capabilities.routeNeeds) return muted('This CLI does not support dry runs for a request like this. Update OrcaCompass to simulate one.')
  const now: RoutePreviewRequest = app.simulationRequest()
  const changed = simulated !== null && requestWords(simulated) !== requestWords(now)
  return h(
    'div',
    { class: 'stack' },
    muted('Before it starts a worker, the orchestrating agent rates the job and sends that rating to OrcaCompass. Send the same rating from here to see the route it would get right now, with today’s usage. It is a dry run: nothing is launched or reserved.'),
    scale('Coding', 'how hard the code is', needCoding, LEVEL_CHOICES, simulating, (value) => app.set({ needCoding: value as Level })),
    scale('Agentic', 'how much it must do on its own', needAgentic, LEVEL_CHOICES, simulating, (value) => app.set({ needAgentic: value as Level })),
    scale('Reasoning', 'how hard the thinking is', needReasoning, LEVEL_CHOICES, simulating, (value) => app.set({ needReasoning: value as Level })),
    scale('Effort', 'how long it should think', needDemand, EFFORT_CHOICES, simulating, (value) => app.set({ needDemand: value as Demand | 'default' })),
    actions(button(simulation ? 'Ask again' : 'Ask OrcaCompass', { small: true, kind: simulation && !changed ? 'plain' : 'primary', disabled: simulating, onPress: () => app.simulate() })),
    simulating ? skeleton('Asking OrcaCompass for a route', 3) : simulation ? (simulation.ok ? answer(app, simulation.value, simulated, changed) : failureNote(simulation.error)) : null
  )
}
