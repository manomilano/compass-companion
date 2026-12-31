// P1: configuration. A draft over the saved settings; the changes show as a diff as soon as
// there are any, with Save and Discard. Every write goes through OrcaCompass's own commands,
// which keep the keys this panel does not know.
import { Box, Button, Callout, Checkbox, Code, Collapsible, IconButton, Input, read, Row, Select, set, Skeleton, Slider, Spinner, Stack, Switch, Text, type OrcaNode } from 'orca'
import { describeChanges, type SettingsDraft } from '../shared/settings.ts'
import { TIERS, type SettingsSnapshot, type Tier } from '../shared/types.ts'
import { FailureNote } from './common.tsx'
import { shortReason } from './format.ts'
import {
  billingAccepted,
  confirmReset,
  discardDraft,
  draft,
  editDraft,
  loadSettings,
  newBan,
  resetDraft,
  reviewSettings,
  saveSettings,
  settingsBusy,
  settingsError,
  settingsNotes,
  settingsPreview,
  snapshot
} from './state.ts'

const AUTOMATIC = '__automatic__'
const BEST = '__best__'
const TIER_LABEL: Record<Tier, string> = { light: 'Light', daily: 'Daily', advanced: 'Advanced', frontier: 'Frontier' }

function Section({ title, hint, children }: { title: string; hint?: string; children?: OrcaNode }) {
  return (
    <Stack gap="sm">
      <Stack gap="xs">
        <Text weight="semibold">{title}</Text>
        {hint ? (
          <Text size="xs" muted>
            {hint}
          </Text>
        ) : null}
      </Stack>
      {children}
    </Stack>
  )
}

function Agents({ base, values }: { base: SettingsSnapshot; values: SettingsDraft }) {
  // An agent that cannot run whatever the switch says is listed apart, with the reason.
  const blocked = (verdict: string | null) => verdict !== null && !/^used\b/i.test(verdict) && !/excluded by config/i.test(verdict)
  const usable = base.agentRows.filter((row) => !blocked(row.verdict))
  const unusable = base.agentRows.filter((row) => blocked(row.verdict))
  return (
    <Section title="Agents" hint={values.agentsReset ? 'Will follow the agents enabled in Orca.' : 'Routing only uses the agents switched on here.'}>
      <Box columns={2} gap="xs">
        {usable.map((row) => (
          <Switch
            key={row.id}
            label={row.id}
            checked={values.agents[row.id] !== false}
            onChange={(checked) => editDraft((current) => ({ ...current, agentsReset: false, agents: { ...current.agents, [row.id]: checked } }))}
          />
        ))}
      </Box>
      {unusable.length ? (
        <Text size="xs" muted>
          Not available: {unusable.map((row) => `${row.id} (${shortReason(row.verdict).toLowerCase()})`).join(', ')}
        </Text>
      ) : null}
    </Section>
  )
}

function Favorite({ tier, base, values }: { tier: Tier; base: SettingsSnapshot; values: SettingsDraft }) {
  const pin = values.pins[tier]
  const agents = base.agentRows.filter((row) => values.agents[row.id] !== false).map((row) => row.id)
  if (pin && !agents.includes(pin.agent)) agents.push(pin.agent)
  const models = [...new Set(base.tierOptions[tier].filter((option) => option.agent === pin?.agent && option.model).map((option) => option.model as string))]
  if (pin?.model && !models.includes(pin.model)) models.push(pin.model)
  return (
    <Stack gap="xs">
      <Select
        label={TIER_LABEL[tier]}
        value={pin?.agent ?? AUTOMATIC}
        options={[{ value: AUTOMATIC, label: 'Automatic' }, ...agents.map((agent) => ({ value: agent, label: agent }))]}
        onChange={(value) => editDraft((current) => ({ ...current, pins: { ...current.pins, [tier]: value === AUTOMATIC ? null : { agent: value, model: null } } }))}
      />
      {pin ? (
        <Select
          label={`${TIER_LABEL[tier]} model`}
          labelHidden
          value={pin.model ?? BEST}
          options={[{ value: BEST, label: 'Best model' }, ...models.map((model) => ({ value: model, label: model }))]}
          onChange={(value) => editDraft((current) => ({ ...current, pins: { ...current.pins, [tier]: { agent: pin.agent, model: value === BEST ? null : value } } }))}
        />
      ) : null}
    </Stack>
  )
}

function Blocked({ base, values }: { base: SettingsSnapshot; values: SettingsDraft }) {
  const families = new Set(base.families.map((family) => family.family.toLowerCase()))
  const others = values.banModels.filter((entry) => !families.has(entry.toLowerCase()))
  const toggle = (entry: string, blocked: boolean) =>
    editDraft((current) => ({ ...current, banModels: blocked ? [...current.banModels.filter((item) => item !== entry), entry] : current.banModels.filter((item) => item.toLowerCase() !== entry.toLowerCase()) }))
  const pending = read(newBan).trim().toLowerCase()
  return (
    <Collapsible title={`Blocked models (${values.banModels.length})`} defaultOpen={values.banModels.length > 0}>
      <Stack gap="sm">
        <Box columns={2} gap="xs">
          {base.families.map((family) => (
            <Checkbox key={family.family} label={family.family} checked={values.banModels.some((entry) => entry.toLowerCase() === family.family.toLowerCase())} onChange={(checked) => toggle(family.family, checked)} />
          ))}
          {others.map((entry) => (
            <Checkbox key={entry} label={entry} checked onChange={(checked) => toggle(entry, checked)} />
          ))}
        </Box>
        <Row gap="xs" align="end">
          <Input label="Block one model" placeholder="model id" value={read(newBan)} onChange={(value) => set(newBan, value)} />
          <Button
            size="sm"
            variant="outline"
            disabled={!/^[a-z0-9][a-z0-9._:\/-]{0,127}$/.test(pending)}
            onPress={() => {
              toggle(pending, true)
              set(newBan, '')
            }}
          >
            Block
          </Button>
        </Row>
      </Stack>
    </Collapsible>
  )
}

/** The unsaved changes and what to do with them; drawn only while there are any. */
function Pending({ base, values, busy }: { base: SettingsSnapshot; values: SettingsDraft; busy: string | null }) {
  const changes = describeChanges(base.values, values)
  const preview = read(settingsPreview)
  const needsBilling = changes.some((change) => change.billing)
  const cannotSave = base.unsupported.includes('Saving from this panel')
  const canSave = busy === null && !cannotSave && (!needsBilling || read(billingAccepted))
  return (
    <Box border padding="sm" radius="md" gap="sm">
      <Text weight="semibold">{changes.length === 1 ? '1 unsaved change' : `${changes.length} unsaved changes`}</Text>
      {changes.map((change, index) => (
        <Stack gap="none" key={index}>
          <Text size="sm">{change.label}</Text>
          <Text size="xs" muted>
            {`${change.before} → ${change.after}`}
          </Text>
        </Stack>
      ))}
      {needsBilling ? (
        <Callout tone="warning" title="This can lead to billed usage">
          <Checkbox label="I understand an account without quota data may be charged per use" checked={read(billingAccepted)} onChange={(checked) => set(billingAccepted, checked)} />
        </Callout>
      ) : null}
      {preview ? (
        <Stack gap="xs">
          {preview.warnings.map((warning) => (
            <Callout tone="warning" key={warning}>
              <Text>{warning}</Text>
            </Callout>
          ))}
          <Text size="xs" muted>
            {preview.tiers?.length
              ? `With these changes: ${preview.tiers.map((tier) => `${tier.tier} → ${tier.pick ? [tier.pick.agent, tier.pick.model].filter(Boolean).join(' · ') : 'no route'}`).join('; ')}.`
              : 'OrcaCompass accepts these changes. They do not change where tiers go.'}
          </Text>
        </Stack>
      ) : null}
      <Row gap="xs" wrap>
        <Button tone="accent" icon="check" disabled={!canSave} tooltip={cannotSave ? 'The installed OrcaCompass cannot save from here' : undefined} onPress={saveSettings}>
          Save
        </Button>
        <Button variant="ghost" disabled={busy !== null} onPress={discardDraft}>
          Discard
        </Button>
        {preview ? null : (
          <Button variant="ghost" disabled={busy !== null} onPress={reviewSettings}>
            Preview effect
          </Button>
        )}
      </Row>
    </Box>
  )
}

export function SettingsTab() {
  const base = read(snapshot)
  const values = read(draft)
  const busy = read(settingsBusy)
  const error = read(settingsError)
  const notes = read(settingsNotes)

  if (!base || !values) {
    if (busy) return <Skeleton lines={5} label="Reading the settings" />
    return (
      <Stack gap="sm">
        {error ? <FailureNote error={error} /> : <Text muted>Settings have not been read yet.</Text>}
        <Row>
          <Button icon="refresh" onPress={loadSettings}>
            {error ? 'Try again' : 'Load'}
          </Button>
        </Row>
      </Stack>
    )
  }

  const dirty = describeChanges(base.values, values).length > 0
  const limit = Number.isFinite(values.preferRiskLimit) ? Math.max(0, Math.min(100, values.preferRiskLimit)) : base.defaultPreferRiskLimit

  return (
    <Stack gap="lg">
      {busy ? <Spinner label={busy} /> : null}
      {error ? <FailureNote error={error} /> : null}
      {error?.code === 'changed_externally' ? (
        <Row>
          <Button icon="refresh" onPress={loadSettings}>
            Reload
          </Button>
        </Row>
      ) : null}
      {notes.map((note) => (
        <Callout tone={note.startsWith('Not saved') || note.includes('not changed') ? 'warning' : 'success'} key={note}>
          <Text>{note}</Text>
        </Callout>
      ))}
      {base.unsupported.length ? (
        <Callout tone="warning" title="Needs a newer OrcaCompass">
          <Text>{base.unsupported.join(', ')}.</Text>
        </Callout>
      ) : null}

      <Agents base={base} values={values} />

      <Section title="Favorites" hint="A favorite takes its tier until its usage reaches the limit below.">
        <Box columns={2} gap="sm">
          {TIERS.map((tier) => (
            <Favorite key={tier} tier={tier} base={base} values={values} />
          ))}
        </Box>
        <Slider label="Favorite usage limit (%)" value={limit} min={0} max={100} step={5} showValue onChange={(value) => editDraft((current) => ({ ...current, preferRiskLimit: value }))} />
      </Section>

      <Section title="More">
        <Blocked base={base} values={values} />
        <Switch
          label="Allow accounts without quota data"
          checked={values.noQuota === true}
          disabled={values.noQuota === null}
          onChange={(checked) => editDraft((current) => ({ ...current, noQuota: checked }))}
        />
        {values.updateMode === null ? null : (
          <Select
            label="Look for new releases"
            value={values.updateMode}
            options={[
              { value: 'notify', label: 'About once a day' },
              { value: 'off', label: 'Never' },
              ...(base.values.updateMode === 'auto' ? [{ value: 'auto', label: 'Unattended updates (current)' }] : [])
            ]}
            onChange={(value) => editDraft((current) => ({ ...current, updateMode: value }))}
          />
        )}
      </Section>

      {/* Below the controls, so appearing never moves the one being edited. */}
      {dirty ? <Pending base={base} values={values} busy={busy} /> : null}

      <Stack gap="sm">
        {read(confirmReset) ? (
          <Callout tone="warning" title="Reset routing preferences?">
            <Stack gap="xs">
              <Text>All agents on, no favorites, nothing blocked. You still save it yourself.</Text>
              <Row gap="xs">
                <Button size="sm" tone="danger" onPress={resetDraft}>
                  Reset
                </Button>
                <Button size="sm" variant="ghost" onPress={() => set(confirmReset, false)}>
                  Keep
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : (
          <Row gap="xs" align="center" justify="between">
            <Button size="sm" variant="ghost" tone="danger" disabled={busy !== null} onPress={() => set(confirmReset, true)}>
              Reset to defaults…
            </Button>
            <IconButton icon="refresh" label="Reload settings" tooltip={dirty ? 'Save or discard your changes first' : 'Read the settings again'} size="sm" variant="ghost" disabled={busy !== null || dirty} onPress={loadSettings} />
          </Row>
        )}
        <Text size="xs" muted>
          Saved through OrcaCompass; anything else in its config file is left as it is. Unattended updates are turned on in a terminal: <Code>orcacompass auto-update enable</Code>
        </Text>
      </Stack>
    </Stack>
  )
}
