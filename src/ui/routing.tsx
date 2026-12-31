// P2 and P3: where each tier would go right now, as a table, with the dry run behind a row when
// it is selected. Every request is a dry run; nothing here can launch a worker or hold quota.
import { Badge, Box, Button, Callout, Collapsible, IconButton, read, Row, Select, set, Skeleton, Stack, Table, Text } from 'orca'
import { DEMANDS, LEVELS, TIERS, type Demand, type Level, type Overview, type Result, type RouteOption, type RoutePreview } from '../shared/types.ts'
import { FailureNote } from './common.tsx'
import { orUnknown, percent } from './format.ts'
import { focusRoute, installState, loadOverview, needAgentic, needCoding, needDemand, needReasoning, overviewBusy, overviewData, overviewError, previewRoute, routeBusy, routeFocus, routes } from './state.ts'

const LEVEL_OPTIONS = LEVELS.map((level) => ({ value: level, label: level }))
const TITLE: Record<string, string> = { light: 'Light', daily: 'Daily', advanced: 'Advanced', frontier: 'Frontier', custom: 'Custom' }

function routeCells(status: string | null, pick: RouteOption | null) {
  if (!pick) return { agent: status === 'decide' ? 'Asks you' : 'No route', model: '—', effort: '—' }
  return { agent: orUnknown(pick.agent), model: orUnknown(pick.model), effort: pick.effort ?? '—' }
}

function optionRows(options: readonly RouteOption[]) {
  return options.map((option, index) => ({
    key: String(index),
    cells: {
      agent: orUnknown(option.agent),
      model: orUnknown(option.model),
      effort: option.effort ?? '—',
      note: option.blocked ? 'Quota exhausted' : (option.reason ?? '')
    }
  }))
}

function Detail({ label, result }: { label: string; result: Result<RoutePreview> | undefined }) {
  if (!result) return <Skeleton lines={3} label={`Previewing ${label}`} />
  if (!result.ok) return <FailureNote error={result.error} />
  const view = result.value
  const pick = view.pick
  const facts = [
    view.costTier ? `${view.costTier} cost` : null,
    pick?.confidence ? `${pick.confidence} confidence` : null,
    typeof pick?.prospective === 'number' ? `${percent(pick.prospective)} used after this worker` : null
  ].filter(Boolean)
  return (
    <Stack gap="sm">
      <Row gap="xs" align="center" wrap>
        <Text weight="semibold">{TITLE[label] ?? label}</Text>
        <Badge tone={view.status === 'ok' ? 'success' : 'warning'}>{view.status === 'ok' ? 'Would route' : view.status === 'decide' ? 'Would ask you' : view.status === 'none' ? 'No route' : orUnknown(view.status)}</Badge>
        <Badge>Preview</Badge>
      </Row>
      {facts.length ? (
        <Text size="xs" muted>
          {facts.join(' · ')}
        </Text>
      ) : null}
      {view.unexpectedReservation ? (
        <Callout tone="danger" title="This dry run reported a reservation">
          <Text>That should never happen. Check `orcacompass status` and report it to OrcaCompass.</Text>
        </Callout>
      ) : null}
      {view.warnings.map((warning) => (
        <Callout tone="warning" key={warning}>
          <Text>{warning}</Text>
        </Callout>
      ))}
      {view.options.map((option, index) => (
        <Text size="sm" key={`${option.kind}-${index}`}>
          <Text weight="medium">{option.kind}</Text> {option.text}
        </Text>
      ))}
      {view.alternatives.length ? (
        <Table
          label="Next in line"
          columns={[
            { key: 'agent', label: 'Next in line', minWidth: 'xs' },
            { key: 'model', label: 'Model', minWidth: 'sm' },
            { key: 'effort', label: 'Effort', width: 'xs', hideBelow: 'sm' },
            { key: 'note', label: 'Note', minWidth: 'sm', hideBelow: 'md' }
          ]}
          rows={optionRows(view.alternatives)}
          maxHeight="sm"
        />
      ) : null}
      {view.reasons.length ? (
        <Collapsible title="Why this route">
          <Stack gap="xs">
            {view.reasons.map((reason, index) => (
              <Text size="xs" muted key={index}>
                {reason}
              </Text>
            ))}
          </Stack>
        </Collapsible>
      ) : null}
      {view.skipped.length ? (
        <Collapsible title={`Left out (${view.skipped.length})`}>
          <Table
            label="Left out and why"
            columns={[
              { key: 'what', label: 'Agent or model', minWidth: 'sm' },
              { key: 'reason', label: 'Reason', minWidth: 'md' }
            ]}
            rows={view.skipped.map((item, index) => ({ key: String(index), cells: { what: [item.agent, item.model].filter(Boolean).join(' · ') || 'Unknown', reason: item.reason ?? 'No reason given' } }))}
            maxHeight="md"
          />
        </Collapsible>
      ) : null}
    </Stack>
  )
}

function CustomNeeds({ busy }: { busy: boolean }) {
  const demand = read(needDemand)
  const run = () => {
    set(routeFocus, 'custom')
    void previewRoute('custom', {
      needs: { coding: read(needCoding), agentic: read(needAgentic), reasoning: read(needReasoning) },
      ...(demand === 'default' ? {} : { demand })
    })
  }
  return (
    <Stack gap="sm">
      <Box columns={3} gap="xs">
        <Select label="Coding" value={read(needCoding)} options={LEVEL_OPTIONS} onChange={(value) => set(needCoding, value as Level)} />
        <Select label="Agentic" value={read(needAgentic)} options={LEVEL_OPTIONS} onChange={(value) => set(needAgentic, value as Level)} />
        <Select label="Reasoning" value={read(needReasoning)} options={LEVEL_OPTIONS} onChange={(value) => set(needReasoning, value as Level)} />
      </Box>
      <Select
        label="Effort demand"
        value={demand}
        options={[{ value: 'default', label: 'Default' }, ...DEMANDS.map((item) => ({ value: item, label: item }))]}
        onChange={(value) => set(needDemand, value as Demand | 'default')}
      />
      <Row>
        <Button size="sm" variant="outline" disabled={busy} onPress={run}>
          Preview
        </Button>
      </Row>
    </Stack>
  )
}

function Reservations({ data }: { data: Overview }) {
  const held = data.reservations
  return (
    <Collapsible title={`Reservations (${held.length})`}>
      <Stack gap="sm">
        <Text size="xs" muted>
          Quota held for workers that are running now. Past decisions are not recorded by OrcaCompass yet, so there is no history to show.
        </Text>
        {held.length ? (
          <Table
            label="Reservations"
            columns={[
              { key: 'agent', label: 'Agent', minWidth: 'xs' },
              { key: 'model', label: 'Model', minWidth: 'sm' },
              { key: 'state', label: 'State', minWidth: 'xs' }
            ]}
            rows={held.map((item) => ({ key: item.id, cells: { agent: orUnknown(item.agent), model: orUnknown(item.model), state: `${orUnknown(item.state)}${item.live === false ? ' (not counted)' : ''}` } }))}
            maxHeight="md"
          />
        ) : null}
      </Stack>
    </Collapsible>
  )
}

export function RoutingTab() {
  const data = read(overviewData)
  const loading = read(overviewBusy)
  const error = read(overviewError)
  const results = read(routes)
  const busy = read(routeBusy)
  const focus = read(routeFocus)

  if (!data) {
    if (loading) return <Skeleton lines={5} label="Asking OrcaCompass where each tier would go" />
    return (
      <Stack gap="sm">
        {error ? <FailureNote error={error} /> : <Text muted>{read(installState)?.cli.status === 'missing' ? 'Install OrcaCompass to see its routing.' : 'Routing has not been read yet.'}</Text>}
        <Row>
          <Button icon="refresh" onPress={loadOverview}>
            {error ? 'Try again' : 'Load'}
          </Button>
        </Row>
      </Stack>
    )
  }

  const custom = results.custom
  const rows = [
    ...TIERS.map((tier) => {
      const row = data.tiers.find((item) => item.tier === tier)
      return { key: tier as string, cells: { tier: TITLE[tier]!, ...routeCells(row?.status ?? null, row?.pick ?? null) } }
    }),
    ...(custom?.ok ? [{ key: 'custom', cells: { tier: TITLE.custom!, ...routeCells(custom.value.status, custom.value.pick) } }] : [])
  ]

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Text weight="semibold">Where each tier goes now</Text>
          <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={loading} onPress={loadOverview} />
        </Row>
        <Text size="xs" muted>
          A preview with your saved settings. Nothing is launched or reserved.
        </Text>
      </Stack>
      <Table
        label="Route per tier"
        columns={[
          { key: 'tier', label: 'Tier', width: 'sm' },
          { key: 'agent', label: 'Agent', width: 'sm' },
          { key: 'model', label: 'Model', minWidth: 'sm' },
          { key: 'effort', label: 'Effort', width: 'xs', hideBelow: 'sm' }
        ]}
        rows={rows}
        selectionMode="single"
        selected={focus ? [focus] : []}
        onSelectionChange={({ keys }) => focusRoute(keys[0] ?? null)}
        emptyText="OrcaCompass reported no tiers."
      />
      {focus ? (
        <Detail label={focus} result={busy === focus ? undefined : results[focus]} />
      ) : (
        <Text size="xs" muted>
          Select a tier to see why and what comes next.
        </Text>
      )}
      <Stack gap="xs">
        <Collapsible title="Custom needs">
          <CustomNeeds busy={busy !== null} />
        </Collapsible>
        <Reservations data={data} />
      </Stack>
    </Stack>
  )
}
