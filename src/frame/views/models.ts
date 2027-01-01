// P2: the models this computer can route to, strongest first on the axis a job leans on, with a
// search. Every score and the starting order are OrcaCompass's own; the panel narrows the list and
// can reorder it by a column, never changing what a row says.
import { AXES, type Axis, type AxisScore, type ModelRanking, type RankedModel } from '../../shared/types.ts'
import { SIMULATOR, type App, type ModelSort } from '../app.ts'
import { score } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { costBars, disclosure, failureNote, muted, relative, sectionLabel, skeleton, table, unread } from './parts.ts'
import { routeSimulator } from './simulate.ts'

const AXIS_LABEL: Record<Axis, string> = { coding: 'Coding', agentic: 'Agentic', reasoning: 'Reasoning' }
const AXIS_HINT: Record<Axis, string> = {
  coding: 'How hard the code is to write',
  agentic: 'How independently the agent must use tools',
  reasoning: 'How hard the problem is to think through'
}
const BAND_LABEL: Record<string, string> = { light: 'Light', daily: 'Daily', advanced: 'Advanced', frontier: 'Frontier' }

function band(value: string | null): string {
  return value === null ? 'Unranked' : (BAND_LABEL[value] ?? value)
}

/** Every word typed has to appear in the model, one of its agents, its tier or its cost tier. */
export function matches(model: RankedModel, axis: Axis, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const text = [model.id, ...model.agents, band(model.axes[axis].band), model.costTier ?? ''].join(' ').toLowerCase()
  return words.every((word) => text.includes(word))
}

const COST_ORDER = ['economy', 'standard', 'premium', 'xpremium']

/**
 * The list in the order asked for. Strongest first is OrcaCompass's order and is kept as given.
 * Otherwise rows keep that order among equals, and a model with no value for the column stays at
 * the end whichever way the column runs: unknown is neither the cheapest nor the weakest. The
 * tier follows from the score, so the score column already orders by it.
 */
export function ordered(models: RankedModel[], axis: Axis, sort: ModelSort): RankedModel[] {
  if (sort.by === 'score' && sort.direction === 'descending') return models
  const cost = (name: string | null): number | null => {
    const index = name === null ? -1 : COST_ORDER.indexOf(name.toLowerCase())
    return index === -1 ? null : index
  }
  const value = (model: RankedModel): number | null => (sort.by === 'score' ? model.axes[axis].score : cost(model.costTier))
  const turn = sort.direction === 'ascending' ? 1 : -1
  return models
    .map((model, index) => ({ model, index, value: value(model) }))
    .sort((a, b) => (a.value === null || b.value === null ? (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0) : (a.value - b.value) * turn) || a.index - b.index)
    .map((item) => item.model)
}

/** The order in words, for the line under the table. */
function orderWords(axis: Axis, sort: ModelSort): string {
  const up = sort.direction === 'ascending'
  if (sort.by === 'cost') return up ? 'cheapest first' : 'most expensive first'
  return up ? `lowest ${AXIS_LABEL[axis].toLowerCase()} score first` : `highest ${AXIS_LABEL[axis].toLowerCase()} score first`
}

/** A score as a bar. It is a position on OrcaCompass's 0 to 100 scale, not a health reading. */
function bar(label: string, value: number): VNode {
  return h('progress', { class: 'meter', max: '100', value: String(Math.max(0, Math.min(100, value))), 'aria-label': label })
}

/** Scores that are not fully measured say so beside the band. */
function firmness(axis: AxisScore): string | null {
  return axis.label && axis.label !== 'measured' ? axis.label : null
}

function axisLine(model: RankedModel, axis: Axis, current: Axis): VNode {
  const value = model.axes[axis]
  const words = value.score === null ? 'No score reported' : [score(value.score), band(value.band), firmness(value)].filter(Boolean).join(' · ')
  return h(
    'div',
    { class: 'pool' },
    h('div', { class: 'between' }, h('span', { class: axis === current ? 'strong' : undefined }, AXIS_LABEL[axis]), h('span', { class: 'muted' }, words)),
    value.score === null ? null : bar(`${model.id} ${AXIS_LABEL[axis]} score`, value.score)
  )
}

/** The benchmark data behind the scores, credited by name and licence as its licence asks. */
function credit(source: { label: string | null; license: string | null }): string {
  return `${source.label}${source.license ? ` (${source.license})` : ''}`
}

function modelCard(model: RankedModel, current: Axis, source: ModelRanking['source']): VNode {
  const facts = [model.class ? `${band(model.class)} overall` : 'Unranked', model.costTier ? `${model.costTier} cost` : null].filter(Boolean).join(' · ')
  return h(
    'section',
    { class: 'card model-detail' },
    h('div', { class: 'between' }, h('h3', { class: 'card-title' }, model.id), model.costTier ? costBars(model.costTier) : null),
    muted(model.agents.length ? `Runs on ${model.agents.join(', ')}` : 'No agent on this computer lists it', ` · ${facts}`),
    AXES.map((axis) => axisLine(model, axis, current)),
    source?.label ? muted(`Benchmark data: ${credit(source)}`) : null
  )
}

function axisPicker(app: App): VNode {
  const current = app.state.modelAxis
  return h(
    'div',
    { class: 'segments', role: 'radiogroup', 'aria-label': 'Rank models by' },
    AXES.map((axis) => h('button', { type: 'button', role: 'radio', class: 'segment', 'aria-checked': String(axis === current), title: AXIS_HINT[axis], onclick: () => app.chooseAxis(axis) }, AXIS_LABEL[axis]))
  )
}

function list(app: App, data: ModelRanking): (VNode | null)[] {
  const { modelAxis: axis, modelQuery: query, modelFocus, modelSort: sort, now } = app.state
  const shown = ordered(data.models.filter((model) => matches(model, axis, query)), axis, sort)
  const sortBy = (by: ModelSort['by'], hint: string) => ({ direction: sort.by === by ? sort.direction : null, hint, onSort: () => app.sortModels(by) })
  const open = shown.find((model) => model.id === modelFocus) ?? null
  const source = data.source
  return [
    table({
      label: 'Models',
      columns: [
        { key: 'model', label: 'Model' },
        // The same Light to Frontier names a job's tier uses in Setup and in the picks below.
        { key: 'band', label: 'Tier', class: 'band' },
        // The picker above says which kind of work; the column is always that work's score.
        { key: 'score', label: 'Score', class: 'num', sort: sortBy('score', `Order by ${AXIS_LABEL[axis].toLowerCase()} score`) },
        { key: 'cost', label: 'Cost', class: 'cost-col', sort: sortBy('cost', 'Order by cost') }
      ],
      rows: shown.map((model) => {
        const value = model.axes[axis]
        const note = firmness(value)
        return {
          key: model.id,
          quiet: value.score === null,
          cells: {
            model: [h('strong', null, model.id), h('span', { class: 'model' }, model.agents.join(', ') || 'No agent')],
            band: [band(value.band), note ? h('span', { class: 'model' }, note) : null],
            // No score is never a zero: a dash, and the row sits where OrcaCompass put it.
            score: value.score === null ? '—' : [h('span', { class: 'used' }, score(value.score)), bar(`${model.id} ${AXIS_LABEL[axis]} score`, value.score)],
            cost: costBars(model.costTier)
          }
        }
      }),
      mode: 'single',
      selected: open ? [open.id] : [],
      onSelect: (keys) => app.set({ modelFocus: keys[0] ?? null }),
      empty: query.trim() ? 'No model matches your search.' : 'OrcaCompass listed no models.',
      scroll: true
    }),
    open ? modelCard(open, axis, source) : null,
    muted(
      shown.length === data.models.length ? `${data.models.length} models` : `${shown.length} of ${data.models.length} models`,
      `, ${orderWords(axis, sort)}. `,
      source?.label ? ['Scored by OrcaCompass using ', h('span', { title: credit(source) }, 'public benchmarks'), source.dataDate !== null ? [' from ', relative(source.dataDate, now)] : null, '.'] : 'Scored by OrcaCompass.'
    )
  ]
}

export function modelsTab(app: App): VNode {
  const { rankings, rankingBusy, rankingError: error, modelAxis: axis, modelQuery: query, capabilities, installState } = app.state

  if (installState?.cli.status === 'missing') return muted('Install OrcaCompass to see how it ranks your models.')
  if (capabilities && !capabilities.ranking) return muted('This version of OrcaCompass has no model rankings. Update to see them.')

  const data = rankings[axis]
  return h(
    'div',
    { class: 'stack-lg' },
    h(
      'div',
      { class: 'stack' },
      h('div', { class: 'between' }, sectionLabel('Models on this computer'), data ? muted(rankingBusy ? 'Refreshing…' : ['Read ', relative(data.fetchedAt, app.state.now)]) : null),
      h('input', {
        type: 'search',
        class: 'search',
        placeholder: 'Search by model, agent or tier',
        'aria-label': 'Search models',
        spellcheck: 'false',
        autocomplete: 'off',
        value: query,
        oninput: (event: Event) => app.set({ modelQuery: (event.target as HTMLInputElement).value })
      }),
      axisPicker(app)
    ),
    error && data ? failureNote(error) : null,
    data ? list(app, data) : rankingBusy || !installState ? skeleton(`Asking OrcaCompass for its ${axis} ranking`, 6) : unread(error, 'The ranking has not loaded yet.', () => app.loadRanking(axis)),
    capabilities ? disclosure(app, SIMULATOR, 'Simulate a route request', () => routeSimulator(app)) : null
  )
}
