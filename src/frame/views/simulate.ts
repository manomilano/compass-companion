// P2: what OrcaCompass would answer to a route request, asked the way an orchestrating agent asks.
// Every request here is a dry run: nothing can launch a worker or hold quota.
import { DEMANDS, LEVELS, type Demand, type Level, type RouteLimit, type RouteOption, type RoutePreview, type RoutePreviewRequest } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { orUnknown, percent, score, windowLabel } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { badge, button, callout, costBars, costWord, countdown, details, docLink, failureNote, keyValues, muted, relative, skeleton, table } from './parts.ts'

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

/**
 * A prize cup for the route OrcaCompass picks, a medal for each of the next two. Drawn here as
 * shapes in the place's colour; the order of the list says the place to a screen reader.
 */
function prize(place: number): VNode {
  const shape = { class: `medal ${place === 0 ? 'medal-cup' : 'medal-disc'}`, viewBox: '0 0 24 24', 'aria-hidden': 'true' }
  if (place === 0) {
    return h(
      'svg',
      shape,
      h('path', { class: 'solid', d: 'M7 3.5h10V9a5 5 0 0 1-10 0z' }),
      h('path', { d: 'M7 5.5H3.8V7a3.2 3.2 0 0 0 3.6 3.2M17 5.5h3.2V7a3.2 3.2 0 0 1-3.6 3.2M12 14v3.6M8 20.5h8' })
    )
  }
  // Two straps of ribbon meeting over a disc with a ring struck in it.
  return h('svg', shape, h('path', { class: 'ribbon', d: 'M5.6 1.6h4.3l3 6.6H8.6zM18.4 1.6h-4.3l-3 6.6h4.3z' }), h('circle', { class: 'solid', cx: '12', cy: '15.4', r: '6.6' }), h('circle', { class: 'inset', cx: '12', cy: '15.4', r: '3.5' }))
}

/** First, second and third as a short list in gold, silver and bronze. Only the winner carries its effort. */
function places(options: RouteOption[]): VNode {
  return h(
    'ol',
    { class: 'podium', 'aria-label': 'Top routes' },
    options.map((option, index) =>
      h(
        'li',
        { class: `place place-${index + 1}` },
        prize(index),
        h('span', { class: 'place-name' }, [orUnknown(option.agent), orUnknown(option.model), ...(index === 0 && option.effort ? [option.effort] : [])].join(' · '))
      )
    )
  )
}

const AXIS_WORD: Record<string, string> = { coding: 'Coding', agentic: 'Agentic', reasoning: 'Reasoning' }
const DOCS = 'https://manomilano.github.io/orca-compass/tiers-and-routing.html'
/** The parts of OrcaCompass's documentation that explain what this section shows. */
const DOC_LINKS = { ranking: `${DOCS}#ranking-covering-routes`, pace: `${DOCS}#pace-score`, preference: `${DOCS}#preferences-pins` }
const APPLIED: Record<string, string> = { flag: 'set with the effort flag', 'model-id': 'set through the model id', 'provider-default': 'left to the agent' }
const PRICE_SOURCE: Record<string, string> = { price: 'maker price', override: 'your override' }

const sub = (...kids: (string | VNode | null)[]): VNode => h('span', { class: 'kv-sub' }, ...kids)
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
const points = (value: number): string => `${score(value)}%`
const signed = (value: number): string => `${value >= 0 ? '+' : ''}${score(value)}`

/** One usage window the route draws on: the total first, then what it is made of, then its standing. */
function limitRow(limit: RouteLimit, view: RoutePreview, now: number) {
  const parts = [
    limit.reported !== null ? `${points(limit.reported)} reported` : null,
    limit.reserved ? `${points(limit.reserved)} held${limit.workers ? ` by ${limit.workers} ${limit.workers === 1 ? 'worker' : 'workers'}` : ''}` : null,
    limit.buffer !== null ? `${points(limit.buffer)} for this worker` : null
  ].filter((part): part is string => part !== null)
  const reset = limit.resetsAt !== null ? countdown(limit.resetsAt, now) : null
  const standing: (string | VNode)[] = [
    ...(limit.score !== null ? [`Pace score ${signed(limit.score)}`] : []),
    ...(limit.elapsed !== null ? [`${points(limit.elapsed)} of the window gone`] : []),
    ...(reset ? [h('span', null, 'resets in ', reset)] : []),
    ...(limit.ranked && view.limits.length > 1 ? ['ranked by this limit'] : [])
  ]
  return {
    label: windowLabel(limit, view.pick?.agent ?? undefined),
    value: [
      limit.prospective === null ? 'Usage unknown' : `${percent(limit.prospective)} with this worker`,
      parts.length > 1 ? sub(parts.join(' + ')) : null,
      standing.length ? sub(...standing.flatMap((part, index) => (index ? [' · ', part] : [part]))) : null
    ],
    hint: 'A limit this route draws on: how full it would be once this worker is counted, what that is made of, and where the limit stands'
  }
}

/**
 * Why the route won. Every figure OrcaCompass gives is here, under the name of what it measures:
 * its own reasons are single lines of quota arithmetic that carry the same figures unlabelled.
 * What it says in a sentence only is quoted under a label, and a reason with no row is quoted last.
 */
function why(app: App, view: RoutePreview): VNode[] {
  const rule =
    view.how === 'automatic'
      ? 'OrcaCompass takes the limit with the most room left, then the cheapest model on it that is strong enough.'
      : view.how === 'preferred'
        ? 'You set this route as your preference for this kind of job.'
        : null
  const usedAlone = view.limits.length === 0 ? (view.pick?.prospective ?? null) : null
  const price = view.price
  const from = view.effortFrom
  const effortWords = from ? [from.demand ? `from ${from.demand} demand` : null, from.policy ? `${from.policy} policy` : null, from.applied ? (APPLIED[from.applied] ?? from.applied) : null].filter(Boolean) : []
  const rows = [
    ...view.scores
      .filter((item) => item.score !== null || item.cut !== null)
      .map((item) => {
        const short = item.score !== null && item.cut !== null && item.score < item.cut
        const value = item.score === null ? 'No score' : score(item.score)
        const needed = item.cut === null ? value : `${value} · ${short ? 'below the' : 'needs'} ${score(item.cut)}${short ? ' needed' : ''}`
        return {
          label: AXIS_WORD[item.axis] ?? item.axis,
          value: h('span', { class: short ? 'warn-text' : undefined }, needed, item.evidence ? ` · ${item.evidence}` : null),
          hint: 'The model’s score for this kind of work, the lowest score the request accepts, and how firm the score is'
        }
      }),
    ...view.limits.map((limit) => limitRow(limit, view, app.state.now)),
    ...(usedAlone !== null ? [{ label: 'Usage', value: `${percent(usedAlone)} with this worker` }] : []),
    ...(view.costTier
      ? [
          {
            label: 'Cost',
            value: [
              costBars(view.costTier),
              ' ',
              costWord(view.costTier),
              price && (price.blended !== null || price.source) ? sub([price.blended !== null ? `$${price.blended.toFixed(2)} per million tokens, blended` : null, price.source ? (PRICE_SOURCE[price.source] ?? price.source) : null].filter(Boolean).join(' · ')) : null
            ]
          }
        ]
      : []),
    ...(view.effort ? [{ label: 'Effort', value: [capital(view.effort), effortWords.length ? sub(effortWords.join(' · ')) : null] }] : []),
    ...(view.said.needs ? [{ label: 'Request', value: view.said.needs, hint: 'The needs OrcaCompass read, and how many routes could take the job' }] : []),
    ...(view.said.selection ? [{ label: 'Selection', value: view.said.selection, hint: 'How OrcaCompass describes its choice' }] : []),
    ...(view.said.next ? [{ label: 'Next best', value: view.said.next, hint: 'The route OrcaCompass would take after this one' }] : [])
  ]
  const links = view.how === 'preferred' ? [docLink(app, 'Preferences', DOC_LINKS.preference)] : [docLink(app, 'How routes are ranked', DOC_LINKS.ranking), ...(view.limits.some((limit) => limit.score !== null) ? [docLink(app, 'Pace score', DOC_LINKS.pace)] : [])]
  return [
    rule ? muted(rule) : null,
    rows.length ? keyValues(rows, 'Why this route') : null,
    ...view.notes.map((note) => muted(note)),
    h('p', { class: 'links' }, 'OrcaCompass docs:', ...links)
  ].filter((node): node is VNode => node !== null)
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
      // The title says it is a simulation. A route needs no label: the list below is the answer.
      // Only an answer without a route is named, since then there is no list to read it from.
      h('h3', { class: 'card-title' }, 'Simulated answer'),
      view.status === 'ok' ? null : badge('warning', view.status === 'decide' ? 'Would ask you' : view.status === 'none' ? 'No route' : orUnknown(view.status))
    ),
    asked ? muted('For ', requestWords(asked), '.') : null,
    changed ? h('p', { class: 'warn-text', role: 'status' }, 'The request above changed since this answer. Run it again for a new one.') : null,
    top.length ? places(top) : null,
    muted('Answered ', relative(view.previewedAt, app.state.now), facts.length ? ` · ${facts.join(' · ')}` : null),
    view.unexpectedReservation ? callout('danger', 'This dry run reported a reservation', h('p', null, 'That should never happen. Check `orcacompass status` and report it to OrcaCompass.')) : null,
    view.warnings.map((warning) => callout('warning', null, h('p', null, warning))),
    view.options.map((option) => h('p', null, h('strong', null, option.kind), ' ', option.text)),
    // More detail, for whoever wants it: two small labels, not two more sections.
    details(app, [
      view.pick ? { id: 'simulate.why', title: 'Why this route', body: () => why(app, view) } : null,
      view.skipped.length
        ? {
            id: 'simulate.out',
            title: 'Left out',
            count: view.skipped.length,
            body: () =>
              table({
                label: 'Left out and why',
                columns: [
                  { key: 'what', label: 'Agent or model', class: 'mono' },
                  { key: 'reason', label: 'Reason' }
                ],
                rows: view.skipped.map((item, index) => ({ key: String(index), cells: { what: [item.agent, item.model].filter(Boolean).join(' · ') || 'Unknown', reason: item.reason ?? 'No reason given' } })),
                scroll: true
              })
          }
        : null
    ])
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
    // One action for the four ratings above it. It stands out until there is an answer to them.
    button(simulating ? 'Running…' : simulation ? 'Run again' : 'Run simulation', { block: true, kind: simulation && !changed ? 'plain' : 'primary', disabled: simulating, onPress: () => app.simulate() }),
    simulating ? skeleton('Asking OrcaCompass for a route', 3) : simulation ? (simulation.ok ? answer(app, simulation.value, simulated, changed) : failureNote(simulation.error)) : null
  )
}
