// P1: agents and their usage, from `status --json`. A table first; one agent's usage windows
// open when its row is selected. Numbers are OrcaCompass's own and unknown never reads as zero.
import { Button, Callout, Collapsible, IconButton, KeyValue, Progress, read, RelativeTime, Row, set, Skeleton, Stack, Table, Text } from 'orca'
import type { AgentView, Overview, PoolView } from '../shared/types.ts'
import { FailureNote } from './common.tsx'
import { orUnknown, percent, poolLabel, shortReason, yesNo } from './format.ts'
import { agentFocus, loadOverview, overviewBusy, overviewData, overviewError } from './state.ts'

function poolUsed(pool: PoolView): number | null {
  return pool.effective ?? pool.reported
}

/** The fullest usage window of an agent, or null when no window reports a number. */
function fullest(agent: AgentView): PoolView | null {
  let top: PoolView | null = null
  for (const pool of agent.usage?.pools ?? []) {
    const used = poolUsed(pool)
    if (used === null) continue
    if (top === null || used > (poolUsed(top) ?? -1)) top = pool
  }
  return top
}

function Pool({ pool }: { pool: PoolView }) {
  const used = poolUsed(pool)
  return (
    <Stack gap="xs">
      <Row justify="between" gap="xs">
        <Text size="sm">{poolLabel(pool.name)}</Text>
        <Text size="sm" muted>
          {used === null ? 'Unknown' : `${percent(used)} used`}
          {pool.stale ? ' · old reading' : ''}
        </Text>
      </Row>
      {used === null ? null : <Progress label={`${poolLabel(pool.name)} used`} labelHidden value={Math.max(0, Math.min(100, used))} />}
      {pool.resetsAt !== null || (typeof pool.reserved === 'number' && pool.reserved > 0) ? (
        <Text size="xs" muted>
          {pool.resetsAt !== null ? 'Resets ' : ''}
          {pool.resetsAt !== null ? <RelativeTime at={pool.resetsAt} muted /> : null}
          {typeof pool.reserved === 'number' && pool.reserved > 0 ? `${pool.resetsAt !== null ? ' · ' : ''}${percent(pool.reserved)} held for running workers` : ''}
        </Text>
      ) : null}
    </Stack>
  )
}

function AgentDetail({ agent }: { agent: AgentView }) {
  const reason = agent.skipped
  return (
    <Stack gap="sm">
      <Text weight="semibold">{agent.id}</Text>
      {reason ? (
        <Text size="xs" muted>
          {reason}
        </Text>
      ) : null}
      {agent.usage === null || agent.usage.pools.length === 0 ? (
        <Text size="sm" muted>
          Usage unknown: no usage window was reported for this agent.
        </Text>
      ) : (
        agent.usage.pools.map((pool) => <Pool key={pool.name} pool={pool} />)
      )}
      {agent.usage?.error ? (
        <Text size="xs" tone="warning">
          {agent.usage.error}
        </Text>
      ) : null}
    </Stack>
  )
}

function More({ data }: { data: Overview }) {
  return (
    <KeyValue
      items={[
        { label: 'Model data', value: data.evidence ? `${orUnknown(data.evidence.models)} models (${orUnknown(data.evidence.source)})` : 'Unknown' },
        { label: 'Caution from', value: percent(data.thresholds.caution) },
        { label: 'Never auto-routed from', value: percent(data.thresholds.high) },
        { label: 'Blocked models', value: orUnknown(data.banned) },
        { label: 'Refused at launch', value: orUnknown(data.rejected) },
        { label: 'Off in Orca', value: data.orcaAgents?.known ? data.orcaAgents.disabled.join(', ') || 'None' : 'Unknown' },
        { label: 'Unattended updates', value: yesNo(data.update.automaticOn) }
      ]}
    />
  )
}

export function OverviewTab() {
  const data = read(overviewData)
  const busy = read(overviewBusy)
  const error = read(overviewError)

  if (!data) {
    if (busy) return <Skeleton lines={5} label="Asking OrcaCompass for its status" />
    return (
      <Stack gap="sm">
        {error ? <FailureNote error={error} /> : <Text muted>Agents and usage have not been read yet.</Text>}
        <Row>
          <Button icon="refresh" onPress={loadOverview}>
            {error ? 'Try again' : 'Load'}
          </Button>
        </Row>
      </Stack>
    )
  }

  const routing = data.agents.filter((agent) => agent.skipped === null)
  const focus = data.agents.find((agent) => agent.id === read(agentFocus)) ?? null
  const rows = data.agents.map((agent) => {
    const top = fullest(agent)
    return {
      key: agent.id,
      cells: {
        agent: agent.id,
        state: agent.skipped === null ? 'Routing' : shortReason(agent.skipped),
        // No reading is never a zero: "Unknown" where the agent routes, a dash where it does not.
        used: top ? percent(poolUsed(top)) : agent.skipped === null ? 'Unknown' : '—',
        resets: top && top.resetsAt !== null ? ({ type: 'relative', at: top.resetsAt, format: 'short' } as const) : '—'
      }
    }
  })

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Text weight="semibold">
            {`${routing.length} of ${data.agents.length} agents routing`}
          </Text>
          <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={busy} onPress={loadOverview} />
        </Row>
        <Text size="xs" muted>
          {busy ? 'Refreshing… ' : 'Read '}
          {busy ? null : <RelativeTime at={data.fetchedAt} muted />}
        </Text>
      </Stack>
      {error ? <FailureNote error={error} /> : null}
      {data.warnings.map((warning) => (
        <Callout tone="warning" key={warning}>
          <Text>{warning}</Text>
        </Callout>
      ))}
      <Table
        label="Agents and usage"
        columns={[
          { key: 'agent', label: 'Agent', width: 'sm' },
          { key: 'state', label: 'State', minWidth: 'sm' },
          { key: 'used', label: 'Used', width: 'sm', align: 'end' },
          { key: 'resets', label: 'Resets', width: 'xs', hideBelow: 'sm' }
        ]}
        rows={rows}
        selectionMode="single"
        selected={focus ? [focus.id] : []}
        onSelectionChange={({ keys }) => set(agentFocus, keys[0] ?? null)}
        emptyText="OrcaCompass listed no agents."
      />
      {focus ? (
        <AgentDetail agent={focus} />
      ) : (
        <Text size="xs" muted>
          Used is the fullest usage window. Select an agent for all of its windows.
        </Text>
      )}
      <Collapsible title="More">
        <More data={data} />
      </Collapsible>
    </Stack>
  )
}
