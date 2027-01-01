// P1: agents and their usage, from `status --json`. A table first; one agent's usage windows
// open when its row is selected. Numbers are OrcaCompass's own and unknown never reads as zero.
import type { AgentView, Overview, PoolView } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { orUnknown, percent, poolGroup, shortReason, windowLabel, yesNo } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { callout, countdown, disclosure, failureNote, keyValues, muted, relative, skeleton, table, unread } from './parts.ts'

function poolUsed(pool: PoolView): number | null {
  return pool.effective ?? pool.reported
}

/** One group of models with a limit of its own, and its fullest window. */
export interface UsageGroup {
  /** null: the windows that count every model of the agent. */
  name: string | null
  top: PoolView
}

/** The models an agent's maker builds, where the agent's own name does not already say so. */
const OWN_MODELS: Record<string, string> = { antigravity: 'gemini' }

/**
 * Where a group of models sits among an agent's limits: the windows for all models, then the
 * agent's own models, then the rest by name. OrcaCompass lists windows by how much room they
 * have, which changes between readings; a list a person reads again must not reorder itself.
 */
function groupRank(agent: AgentView, name: string | null): number {
  if (name === null) return 0
  const lower = name.toLowerCase()
  const own = OWN_MODELS[agent.id]
  return lower.includes(agent.id.toLowerCase()) || (own !== undefined && lower.includes(own)) ? 1 : 2
}

function byGroup(agent: AgentView, a: string | null, b: string | null): number {
  return groupRank(agent, a) - groupRank(agent, b) || (a ?? '').localeCompare(b ?? '')
}

/**
 * The fullest window of each group of models an agent holds a separate limit for. One figure for
 * the whole agent would show the fullest group as if it were all of them. Windows without a
 * number are left out.
 */
export function usageGroups(agent: AgentView): UsageGroup[] {
  const found = new Map<string | null, PoolView>()
  for (const pool of agent.usage?.pools ?? []) {
    const used = poolUsed(pool)
    if (used === null) continue
    const name = poolGroup(pool.name, agent.id)
    const top = found.get(name)
    if (top === undefined || used > (poolUsed(top) ?? -1)) found.set(name, pool)
  }
  return [...found].map(([name, top]) => ({ name, top })).sort((a, b) => byGroup(agent, a.name, b.name))
}

/** An agent's windows in the order of its groups, the shortest window of each group first. */
export function orderedPools(agent: AgentView): PoolView[] {
  const length = (pool: PoolView) => pool.windowMinutes ?? Number.MAX_SAFE_INTEGER
  return [...(agent.usage?.pools ?? [])].sort((a, b) => byGroup(agent, poolGroup(a.name, agent.id), poolGroup(b.name, agent.id)) || length(a) - length(b))
}

/** How full a window is against OrcaCompass's own thresholds; the words beside it say the same. */
function level(used: number, data: Overview): 'calm' | 'caution' | 'high' {
  const { caution, high } = data.thresholds
  return typeof high === 'number' && used >= high ? 'high' : typeof caution === 'number' && used >= caution ? 'caution' : 'calm'
}

function meter(label: string, used: number, data: Overview): VNode {
  return h('progress', { class: `meter meter-${level(used, data)}`, max: '100', value: String(Math.max(0, Math.min(100, used))), 'aria-label': label })
}

function poolView(pool: PoolView, agent: AgentView, data: Overview, now: number): VNode {
  const used = poolUsed(pool)
  const label = windowLabel(pool, agent.id)
  const held = typeof pool.reserved === 'number' && pool.reserved > 0
  return h(
    'div',
    { class: 'pool' },
    h('div', { class: 'between' }, h('span', null, label), h('span', { class: 'muted' }, used === null ? 'Unknown' : `${percent(used)} used`, pool.stale ? ' · old reading' : '')),
    used === null ? null : meter(`${label} used`, used, data),
    pool.resetsAt !== null || held
      ? // A reset time that has passed means the reading is older than the reset: say so, not "in".
        muted(pool.resetsAt !== null ? (countdown(pool.resetsAt, now) ? ['Resets in ', countdown(pool.resetsAt, now)] : ['Reset was due ', relative(pool.resetsAt, now)]) : null, held ? `${pool.resetsAt !== null ? ' · ' : ''}${percent(pool.reserved)} held for running workers` : null)
      : null
  )
}

function agentDetail(agent: AgentView, data: Overview, now: number): VNode {
  return h(
    'section',
    { class: 'card' },
    h('h3', { class: 'card-title' }, agent.id),
    agent.skipped ? muted(agent.skipped) : null,
    agent.usage === null || agent.usage.pools.length === 0 ? muted('Usage unknown: no usage window was reported for this agent.') : orderedPools(agent).map((pool) => poolView(pool, agent, data, now)),
    agent.usage?.error ? h('p', { class: 'warn-text' }, agent.usage.error) : null
  )
}

function more(data: Overview): VNode {
  return keyValues([
    { label: 'Model data', value: data.evidence ? `${orUnknown(data.evidence.models)} models (${orUnknown(data.evidence.source)})` : 'Unknown' },
    { label: 'Caution from', value: percent(data.thresholds.caution) },
    { label: 'Never auto-routed from', value: percent(data.thresholds.high) },
    { label: 'Blocked models', value: orUnknown(data.banned) },
    { label: 'Refused at launch', value: orUnknown(data.rejected) },
    { label: 'Off in Orca', value: data.orcaAgents?.known ? data.orcaAgents.disabled.join(', ') || 'None' : 'Unknown' },
    { label: 'Unattended updates', value: yesNo(data.update.automaticOn) }
  ])
}

function unavailable(agent: AgentView, data: Overview): string | null {
  if (agent.skipped) return shortReason(agent.skipped)
  if (agent.installed === false) return 'Not installed'
  if (agent.enabledInOrca === 'no' || data.orcaAgents?.disabled.includes(agent.id)) return 'Off in Orca'
  if (agent.usage?.status === 'not_signed_in') return 'Not signed in'
  return null
}

export function agentsTab(app: App): VNode {
  const { overview: data, overviewBusy: loading, overviewError: error, agentFocus, now } = app.state

  if (!data) {
    if (app.state.installState?.cli.status === 'missing') return muted('Install OrcaCompass to see agents and usage.')
    if (loading || !app.state.installState) return skeleton('Asking OrcaCompass for its status', 5)
    return unread(error, 'Agents and usage have not been read yet.', () => app.loadOverview())
  }

  const routing = data.agents.filter((agent) => !unavailable(agent, data))
  // Below the routing agents, the nearest to working comes first: one sign-in away, then switched
  // off by choice, then anything else, and last an agent that is not on this computer at all.
  const distance = (agent: AgentView): number => {
    const index = ['Not signed in', 'Off in settings', 'Off in Orca'].indexOf(unavailable(agent, data) ?? '')
    return unavailable(agent, data) === 'Not installed' ? 4 : index === -1 ? 3 : index
  }
  const inactive = data.agents.filter((agent) => unavailable(agent, data)).sort((a, b) => distance(a) - distance(b))
  const priority = data.priority.filter((id) => routing.some((agent) => agent.id === id))
  // Stable sort keeps unranked agents in status order, including when no order is reported.
  const rank = (agent: AgentView) => priority.includes(agent.id) ? priority.indexOf(agent.id) : priority.length
  routing.sort((a, b) => rank(a) - rank(b))
  const focus = data.agents.find((agent) => agent.id === agentFocus) ?? null
  let split = false
  const rows = [...routing, ...inactive].map((agent) => {
    const reason = unavailable(agent, data)
    const groups = usageGroups(agent)
    const single = groups.length === 1 ? groups[0]! : null
    if (groups.length > 1) split = true
    const reset = (pool: PoolView) => (pool.resetsAt !== null ? countdown(pool.resetsAt, now, true) ?? 'now' : '—')
    return {
      key: agent.id,
      quiet: !!reason,
      cells: {
        agent: agent.id,
        state: reason ?? h('span', { class: 'routing-status' }, 'Routing'),
        // No reading is never a zero: "Unknown" where the agent routes, a dash where it does not.
        used: single
          ? [h('span', { class: 'used' }, percent(poolUsed(single.top))), meter(`${agent.id} used`, poolUsed(single.top)!, data)]
          : groups.length
            ? // Separate limits for separate models each get a line: one being full says nothing about another.
              groups.map((group) => {
                const label = group.name ?? 'All models'
                return h('div', { class: 'use' }, h('div', { class: 'use-line' }, h('span', { class: 'use-name', title: windowLabel(group.top, agent.id) }, label), h('span', { class: 'used' }, percent(poolUsed(group.top)))), meter(`${agent.id} ${label} used`, poolUsed(group.top)!, data))
              })
            : !reason
              ? 'Unknown'
              : '—',
        resets: single ? reset(single.top) : groups.length ? groups.map((group) => h('div', { class: 'use use-reset' }, reset(group.top))) : '—'
      }
    }
  })

  return h(
    'div',
    { class: 'stack-lg' },
    h('div', { class: 'between' }, h('h2', { class: 'label' }, `${routing.length} of ${data.agents.length} agents routing`), muted(loading ? 'Refreshing…' : ['Read ', relative(data.fetchedAt, now)])),
    error ? failureNote(error) : null,
    data.warnings.map((warning) => callout('warning', null, h('p', null, warning))),
    table({
      label: 'Agents and usage',
      columns: [
        { key: 'agent', label: 'Agent', class: 'name' },
        { key: 'state', label: 'State' },
        { key: 'used', label: 'Used', class: 'num' },
        { key: 'resets', label: 'Resets in', class: 'wide' }
      ],
      rows,
      mode: 'single',
      selected: focus ? [focus.id] : [],
      onSelect: (keys) => app.set({ agentFocus: keys[0] ?? null }),
      empty: 'OrcaCompass listed no agents.'
    }),
    focus ? agentDetail(focus, data, now) : null,
    muted(
      priority.length ? 'OrcaCompass priority first.' : 'Priority unavailable. Routing agents follow status order.',
      split ? ' Used shows the fullest window of each group of models that has a limit of its own.' : ' Used shows the fullest window.'
    ),
    disclosure(app, 'agents.more', 'More', () => more(data))
  )
}
