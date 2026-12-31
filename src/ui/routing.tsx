// P2 and P3: where each tier would go right now, as a table, with the dry run behind a row when
// it is selected, and below it the workers Orca launched. Every routing request is a dry run and
// the history is read-only; nothing here can launch a worker or hold quota.
import { Badge, Box, Button, Callout, Collapsible, IconButton, KeyValue, read, RelativeTime, Row, Select, Separator, set, Skeleton, Stack, Table, Text } from 'orca'
import { DEMANDS, LEVELS, TIERS, type Demand, type Level, type Result, type RouteOption, type RoutePreview, type WorkerEntry } from '../shared/types.ts'
import { FailureNote } from './common.tsx'
import { orUnknown, percent, workerOutcome, workerTone } from './format.ts'
import { focusRoute, focusWorker, historyBusy, historyData, historyError, installState, loadRouting, needAgentic, needCoding, needDemand, needReasoning, overviewBusy, overviewData, overviewError, previewRoute, routeBusy, routeFocus, routes, workerDetails, workerFocus } from './state.ts'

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

/** When a worker was routed if OrcaCompass still says, else when Orca created its task. */
function happenedAt(entry: WorkerEntry): number | null {
  return entry.route?.startedAt ?? entry.route?.createdAt ?? entry.taskCreatedAt
}

function WorkerCard({ entry }: { entry: WorkerEntry }) {
  const route = entry.route
  const asked = read(workerDetails)[entry.key]
  const model = route?.model ?? (asked?.ok ? asked.value.model : null)
  const effort = route?.effort ?? (asked?.ok ? asked.value.effort : null)
  const waiting = !route?.model && entry.dispatchId !== null && asked === undefined
  const ran = [route?.agent, model, effort ? `${effort} effort` : null].filter(Boolean).join(' · ')
  const at = happenedAt(entry)
  const where = [entry.from, entry.host ? `on ${entry.host}` : null].filter(Boolean).join(' ')
  return (
    <Box border padding="sm" radius="md" gap="sm">
      <Row gap="xs" align="center" wrap>
        <Text weight="semibold">{entry.request ?? 'Unknown request'}</Text>
        <Badge tone={workerTone(entry)}>{workerOutcome(entry)}</Badge>
      </Row>
      {entry.requestDetail && entry.requestDetail !== entry.request ? (
        <Text size="sm" muted>
          {entry.requestDetail}
        </Text>
      ) : null}
      <KeyValue
        label="Worker facts"
        items={[
          { label: 'From', value: where || 'Unknown' },
          ...(entry.location ? [{ label: 'Folder', value: entry.location }] : []),
          ...(entry.run ? [{ label: 'Run', value: entry.run }] : []),
          { label: 'Ran with', value: waiting ? 'Asking Orca…' : ran || 'Unknown' },
          ...(route?.costTier ? [{ label: 'Cost tier', value: route.costTier }] : [])
        ]}
      />
      <Text size="xs" muted>
        {route ? 'Routed by OrcaCompass' : 'No OrcaCompass route on record'}
        {at !== null ? ' · ' : ''}
        {at !== null ? <RelativeTime at={at} muted /> : null}
        {route ? '' : '. It keeps one for about an hour after a worker ends, and only for workers it routed. The model is the one Orca recorded.'}
      </Text>
      {entry.request === null ? (
        <Text size="xs" muted>
          {entry.dispatchId ? 'Orca did not return this worker’s task, so its request is unknown.' : 'This route has no worker in Orca yet, so there is no request to show.'}
        </Text>
      ) : null}
      {asked && !asked.ok ? <FailureNote error={asked.error} /> : null}
    </Box>
  )
}

function History() {
  const data = read(historyData)
  const busy = read(historyBusy)
  const error = read(historyError)
  const focus = read(workerFocus)
  const open = data?.entries.find((entry) => entry.key === focus)
  return (
    <Stack gap="sm">
      <Stack gap="xs">
        <Text weight="semibold">Worker history</Text>
        <Text size="xs" muted>
          What each worker was asked and where it came from, newest first.
        </Text>
      </Stack>
      {error ? <FailureNote error={error} /> : null}
      {data?.note ? (
        <Callout tone="warning">
          <Text>{data.note}</Text>
        </Callout>
      ) : null}
      {data ? (
        <Table
          label="Worker history"
          columns={[
            { key: 'request', label: 'Request', minWidth: 'md' },
            { key: 'from', label: 'From', width: 'sm' },
            // A narrow sidebar keeps its room for the request; the result is on the opened row.
            { key: 'result', label: 'Result', width: 'xs', hideBelow: 'md' },
            { key: 'when', label: 'When', width: 'sm', hideBelow: 'md' }
          ]}
          rows={data.entries.map((entry) => {
            const at = happenedAt(entry)
            return {
              key: entry.key,
              cells: { request: entry.request ?? 'Unknown', from: entry.from ?? 'Unknown', result: workerOutcome(entry), when: at === null ? '—' : { type: 'relative' as const, at, format: 'short' as const } }
            }
          })}
          selectionMode="single"
          selected={open ? [open.key] : []}
          onSelectionChange={({ keys }) => focusWorker(keys[0] ?? null)}
          emptyText="Orca has not launched a worker yet."
          maxHeight="sm"
        />
      ) : busy ? (
        <Skeleton lines={3} label="Asking Orca for its recent workers" />
      ) : null}
      {open ? <WorkerCard entry={open} /> : null}
      {data && data.entries.length > 0 ? (
        <Text size="xs" muted>
          {open ? '' : 'Select a worker to see its request in full and what it ran with. '}
          {data.more ? `These are the newest ${data.entries.length}; Orca has older ones.` : ''}
        </Text>
      ) : null}
    </Stack>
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
          <Button icon="refresh" onPress={loadRouting}>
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
          <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={loading || read(historyBusy)} onPress={loadRouting} />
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
      <Collapsible title="Custom needs">
        <CustomNeeds busy={busy !== null} />
      </Collapsible>
      <Separator />
      <History />
    </Stack>
  )
}
