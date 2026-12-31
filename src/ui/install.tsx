// P0: what is installed, and confirmed install, update and repair. One status line, one table,
// one primary action; paths and versions of the tools sit under Details.
import { Badge, Box, Button, Callout, Checkbox, Code, Collapsible, IconButton, KeyValue, read, RelativeTime, Row, Select, set, Skeleton, Spinner, Stack, Table, Text, update } from 'orca'
import type { InstallState, OperationState, Plan, SkillCopy } from '../shared/types.ts'
import { FailureNote } from './common.tsx'
import { orUnknown, OUTCOME_LABEL, OUTCOME_TONE, STATUS_LABEL, type Tone } from './format.ts'
import {
  cancelOperation,
  checkForUpdates,
  checkNote,
  confirmCheck,
  installBusy,
  installError,
  installState,
  loadInstall,
  newAgents,
  newScope,
  operation,
  outdatedKeys,
  plan,
  planError,
  reviewAll,
  reviewInstall,
  reviewRetry,
  reviewSelected,
  runPlan,
  selected
} from './state.ts'

const COLUMNS = [
  { key: 'component', label: 'Component', minWidth: 'sm' },
  { key: 'usedBy', label: 'Used by', minWidth: 'sm' },
  { key: 'state', label: 'State', minWidth: 'sm' }
] as const

/** The one-line answer to "is my installation fine?". */
function headline(state: InstallState): { tone: Tone; label: string } {
  const { cli, skills } = state
  if (cli.status === 'missing') return { tone: 'neutral', label: 'Not installed' }
  if (cli.status === 'conflict' || cli.status === 'unreadable') return { tone: 'danger', label: STATUS_LABEL[cli.status] }
  const outdated = outdatedKeys(state).length
  if (outdated) return { tone: 'warning', label: outdated === 1 ? '1 update' : `${outdated} updates` }
  if (skills.some((copy) => copy.status !== 'current')) return { tone: 'warning', label: 'Check Skills' }
  if (skills.length === 0) return { tone: 'warning', label: 'No Skill' }
  return state.update.latest === null ? { tone: 'neutral', label: 'Installed' } : { tone: 'success', label: 'Up to date' }
}

function versionState(version: string | null, label: string): string {
  return version === null ? label : `${version} · ${label}`
}

function copyRow(copy: SkillCopy) {
  // Up to two names fit the column, then a count; Details lists them all.
  const names = copy.agents === null ? copy.folders : copy.agents.map((agent) => agent.name)
  const users = names.length === 0 ? 'No agent' : names.length <= 2 ? names.join(', ') : `${names.length} ${copy.agents === null ? 'folders' : 'agents'}`
  return {
    key: `copy|${copy.key}`,
    cells: {
      component: copy.scope === 'global' ? 'Skill · global' : 'Skill · project',
      usedBy: users,
      state: versionState(copy.version, STATUS_LABEL[copy.status])
    }
  }
}

function PlanCard({ value }: { value: Plan }) {
  return (
    <Box border padding="sm" radius="md" gap="sm">
      <Text weight="semibold">{value.steps.length === 1 ? 'Confirm this step' : `Confirm these ${value.steps.length} steps`}</Text>
      {value.steps.map((step) => (
        <Stack gap="xs" key={step.id}>
          <Text weight="medium">{step.title}</Text>
          <Text size="xs" muted>
            {`${step.scope === 'shared' ? 'Shared by every project' : step.scope === 'global' ? 'Global' : 'This project only'} · target ${step.targetVersion ?? 'latest release'}`}
          </Text>
          <Code block>{step.command}</Code>
          {step.warnings.map((warning) => (
            <Text size="xs" tone="warning" key={warning}>
              {warning}
            </Text>
          ))}
        </Stack>
      ))}
      <Row gap="xs">
        <Button tone="accent" icon="play" onPress={runPlan}>
          Run
        </Button>
        <Button variant="ghost" onPress={() => set(plan, null)}>
          Cancel
        </Button>
      </Row>
      <Text size="xs" muted>
        {`Nothing has changed yet. ${value.notes.join(' ')}`}
      </Text>
    </Box>
  )
}

function OperationCard({ value }: { value: OperationState }) {
  const running = value.status === 'running'
  const unfinished = value.results.filter((result) => result.outcome !== 'verified')
  return (
    <Box border padding="sm" radius="md" gap="sm">
      {running ? <Spinner label="Running…" /> : <Text weight="semibold">{value.status === 'cancelled' ? 'Cancelled' : unfinished.length ? 'Finished with problems' : 'Done'}</Text>}
      {value.steps.map((step) => {
        const result = value.results.find((item) => item.stepId === step.id)
        const outcome = result?.outcome ?? 'pending'
        return (
          <Stack gap="xs" key={step.id}>
            <Row gap="xs" justify="between" align="center">
              <Text size="sm">{step.title}</Text>
              <Badge tone={OUTCOME_TONE[outcome]}>{OUTCOME_LABEL[outcome]}</Badge>
            </Row>
            {result?.detail && outcome !== 'verified' ? (
              <Text size="xs" muted>
                {result.detail}
              </Text>
            ) : null}
          </Stack>
        )
      })}
      <Row gap="xs">
        {running ? (
          <Button tone="danger" variant="outline" icon="stop" onPress={cancelOperation}>
            Cancel
          </Button>
        ) : null}
        {!running && unfinished.length ? (
          <Button icon="refresh" onPress={reviewRetry}>
            Retry failed
          </Button>
        ) : null}
        {!running ? (
          <Button variant="ghost" onPress={() => set(operation, null)}>
            Dismiss
          </Button>
        ) : null}
      </Row>
    </Box>
  )
}

/** Installing for an agent that has no copy yet; also the whole first install. */
function AddAgents({ state, locked }: { state: InstallState; locked: boolean }) {
  const agents = state.knownAgents
  const chosen = read(newAgents)
  const scope = read(newScope)
  const projectReady = state.workspace.location === 'local'
  const cliMissing = state.cli.status === 'missing'
  const ready = state.prerequisites.every((item) => item.ok)
  return (
    <Stack gap="sm">
      <Select
        label="Where"
        value={scope}
        options={[
          { value: 'global', label: 'Every project (global)' },
          { value: 'project', label: projectReady ? `Only ${state.workspace.name ?? 'this project'}` : 'This project (unavailable)', disabled: !projectReady }
        ]}
        onChange={(value) => set(newScope, value === 'project' ? 'project' : 'global')}
      />
      {!projectReady && state.workspace.note ? (
        <Text size="xs" muted>
          {state.workspace.note}
        </Text>
      ) : null}
      {agents === null ? (
        <Row gap="xs" align="center">
          <Button size="sm" variant="outline" icon="agent" disabled={locked || !ready} tooltip="Runs the Skill installer through npx, which may contact npm" onPress={() => loadInstall(true)}>
            List my agents
          </Button>
        </Row>
      ) : agents.length === 0 ? (
        <Stack gap="xs">
          <Text size="xs" muted>
            No agent is listed yet. Install once from a terminal, where the installer can ask:
          </Text>
          <Code block>{scope === 'global' ? 'npx orcacompass install --global' : 'npx orcacompass install'}</Code>
        </Stack>
      ) : (
        <Box columns={2} gap="xs">
          {agents.map((agent) => (
            <Checkbox
              key={agent.id}
              label={agent.name}
              checked={chosen.includes(agent.id)}
              onChange={(checked) => update(newAgents, (ids) => (checked ? [...ids.filter((id) => id !== agent.id), agent.id] : ids.filter((id) => id !== agent.id)))}
            />
          ))}
        </Box>
      )}
      <Row>
        <Button tone={cliMissing ? 'accent' : 'neutral'} icon="download" disabled={locked || !ready || (!cliMissing && chosen.length === 0)} onPress={reviewInstall}>
          {cliMissing ? (chosen.length ? 'Install CLI and Skill' : 'Install CLI') : 'Install Skill'}
        </Button>
      </Row>
    </Stack>
  )
}

function Details({ state }: { state: InstallState }) {
  const tools = state.prerequisites.map((item) => `${item.name === 'node' ? 'Node.js' : item.name} ${item.version ?? 'not found'}`).join(' · ')
  return (
    <Stack gap="sm">
      {state.cli.installs.map((install) => (
        <KeyValue
          key={install.location}
          label={install.active ? 'CLI' : 'Another CLI on the search path'}
          items={[
            { label: 'Location', value: install.location, code: true },
            { label: 'Version', value: orUnknown(install.version) }
          ]}
        />
      ))}
      {state.skills.map((copy) => (
        <KeyValue
          key={copy.key}
          label={`Skill · ${copy.scope}`}
          items={[
            { label: 'Location', value: copy.location, code: true },
            { label: 'Folders', value: copy.folders.join(', ') },
            ...(copy.agents?.length ? [{ label: 'Agents', value: copy.agents.map((agent) => agent.name).join(', ') }] : []),
            { label: 'State', value: copy.statusText },
            ...(copy.overlap ? [{ label: 'Note', value: 'Also installed in the other scope; which one the agent loads is not verified' }] : [])
          ]}
        />
      ))}
      <Text size="xs" muted>
        {tools} · Compass Companion {state.pluginVersion}
        {state.update.configuredMode ? ` · update checks: ${state.update.configuredMode}` : ''}
      </Text>
    </Stack>
  )
}

export function InstallTab() {
  const state = read(installState)
  const busy = read(installBusy)
  const error = read(installError)
  const note = read(checkNote)
  const proposal = read(plan)
  const proposalError = read(planError)
  const current = read(operation)
  const chosen = read(selected)
  const locked = busy !== null || current?.status === 'running'

  if (!state) {
    return error ? (
      <Stack gap="sm">
        <Callout tone="danger" title="Could not read what is installed">
          <Text>{error}</Text>
        </Callout>
        <Row>
          <Button icon="refresh" onPress={() => loadInstall(false)}>
            Try again
          </Button>
        </Row>
      </Stack>
    ) : (
      <Skeleton lines={4} label="Reading what is installed" />
    )
  }

  const { cli, update: release } = state
  const cliMissing = cli.status === 'missing'
  const status = headline(state)
  const version = cli.reportedVersion ?? cli.installedVersion
  const rows = cliMissing
    ? []
    : [
        {
          key: 'cli',
          disabled: cli.status !== 'stale',
          cells: {
            component: 'CLI',
            usedBy: 'Every project',
            state: cli.status === 'stale' ? `${version ?? '?'} → ${release.latest ?? '?'}` : versionState(version, cli.status === 'unknown' ? 'Installed' : STATUS_LABEL[cli.status])
          }
        },
        ...state.skills.map(copyRow)
      ]
  const outdated = outdatedKeys(state)
  const missingTools = state.prerequisites.filter((item) => !item.ok)
  const picked = chosen.filter((key) => rows.some((row) => row.key === key))
  const allCurrent = picked.every((key) => state.skills.find((copy) => `copy|${copy.key}` === key)?.status === 'current')
  const recorded = !cliMissing && release.latest !== null && release.source !== 'checked-now' && release.lastCheckAt !== null

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            <Text weight="semibold">{cliMissing ? 'OrcaCompass' : `OrcaCompass ${version ?? ''}`.trim()}</Text>
            <Badge tone={status.tone}>{status.label}</Badge>
          </Row>
          <IconButton icon="refresh" label="Recheck" tooltip="Read again what is installed" size="sm" variant="ghost" disabled={locked} onPress={() => loadInstall(false)} />
        </Row>
        <Text size="xs" muted>
          {cliMissing
            ? 'The CLI is installed once and shared by every project.'
            : release.latest === null
              ? 'Latest release not checked yet.'
              : `Latest release ${release.latest}, ${release.source === 'checked-now' ? 'checked just now' : 'as last checked'}`}
          {recorded ? ' ' : ''}
          {recorded ? <RelativeTime at={release.lastCheckAt!} muted /> : null}
        </Text>
      </Stack>

      {busy ? <Spinner label={busy} /> : null}
      {error ? (
        <Callout tone="warning">
          <Text>{error}</Text>
        </Callout>
      ) : null}
      {note ? (
        <Callout tone="warning">
          <Text>{note}</Text>
        </Callout>
      ) : null}
      {missingTools.length ? (
        <Callout tone="warning" title="Node.js is needed first">
          <Stack gap="xs">
            {missingTools.map((item) => (
              <Text key={item.name}>{item.note ?? `${item.name} was not found.`}</Text>
            ))}
            <Text size="xs" muted>
              Install Node.js 24, then press Recheck.
            </Text>
          </Stack>
        </Callout>
      ) : null}
      {state.workspace.location !== 'local' && state.workspace.note ? (
        <Text size="xs" muted>
          {state.workspace.note}
        </Text>
      ) : null}
      {state.warnings.map((warning) => (
        <Callout tone="warning" key={warning}>
          <Text>{warning}</Text>
        </Callout>
      ))}

      {cliMissing ? (
        <AddAgents state={state} locked={locked} />
      ) : (
        <Stack gap="sm">
          <Table label="Installed components" columns={COLUMNS} rows={rows} selectionMode="multiple" selected={picked} onSelectionChange={({ keys }) => set(selected, keys)} maxHeight="md" />
          {state.inventoryNote ? (
            <Text size="xs" muted>
              {state.inventoryNote}
            </Text>
          ) : null}
          {read(confirmCheck) ? (
            <Callout tone="warning" title="Update checks are off">
              <Stack gap="xs">
                <Text>Checking now asks npm once and leaves that setting as it is.</Text>
                <Row gap="xs">
                  <Button size="sm" onPress={checkForUpdates}>
                    Check once
                  </Button>
                  <Button size="sm" variant="ghost" onPress={() => set(confirmCheck, false)}>
                    Keep off
                  </Button>
                </Row>
              </Stack>
            </Callout>
          ) : (
            <Row gap="xs" wrap>
              {picked.length ? (
                <Button tone="accent" icon="upload" disabled={locked} onPress={reviewSelected}>
                  {`${allCurrent ? 'Reinstall' : 'Update'} selected (${picked.length})`}
                </Button>
              ) : outdated.length ? (
                <Button tone="accent" icon="upload" disabled={locked} onPress={reviewAll}>
                  {`Update all (${outdated.length})`}
                </Button>
              ) : null}
              <Button variant="outline" icon="cloud" disabled={locked} onPress={() => (release.configuredMode === 'off' ? set(confirmCheck, true) : checkForUpdates())}>
                Check for updates
              </Button>
            </Row>
          )}
        </Stack>
      )}

      {proposalError ? <FailureNote error={proposalError} /> : null}
      {proposal ? <PlanCard value={proposal} /> : null}
      {current ? <OperationCard value={current} /> : null}

      {cliMissing ? null : (
        <Stack gap="xs">
          <Collapsible title="Add the Skill for an agent" defaultOpen={state.skills.length === 0}>
            <AddAgents state={state} locked={locked} />
          </Collapsible>
          <Collapsible title="Details">
            <Details state={state} />
          </Collapsible>
        </Stack>
      )}
    </Stack>
  )
}
