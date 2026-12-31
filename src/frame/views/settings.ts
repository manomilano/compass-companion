// P1: configuration. A draft over the saved settings; the changes show as a diff as soon as
// there are any, with Save and Discard. Every write goes through OrcaCompass's own commands,
// which keep the keys this panel does not know.
import { describeChanges, type SettingsDraft } from '../../shared/settings.ts'
import { TIERS, type SettingsSnapshot, type Tier } from '../../shared/types.ts'
import { BLOCKED, type App } from '../app.ts'
import { shortReason } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { actions, busy, button, callout, checkbox, disclosure, failureNote, muted, sectionLabel, select, skeleton, unread } from './parts.ts'

const AUTOMATIC = '__automatic__'
const BEST = '__best__'
const NONE = ''
const TIER_LABEL: Record<Tier, string> = { light: 'Light', daily: 'Daily', advanced: 'Advanced', frontier: 'Frontier' }
const MODEL_ID = /^[a-z0-9][a-z0-9._:\/-]{0,127}$/

function agents(app: App, base: SettingsSnapshot, values: SettingsDraft): VNode {
  // An agent that cannot run whatever the switch says is listed apart, with the reason.
  const blocked = (verdict: string | null) => verdict !== null && !/^used\b/i.test(verdict) && !/excluded by config/i.test(verdict)
  const usable = base.agentRows.filter((row) => !blocked(row.verdict))
  const unusable = base.agentRows.filter((row) => blocked(row.verdict))
  return h(
    'section',
    { class: 'card' },
    sectionLabel('Which agents can take work?'),
    muted(values.agentsReset ? 'Will follow the agents enabled in Orca.' : 'Switch off any agent you want OrcaCompass to skip.'),
    h(
      'div',
      { class: 'agent-options' },
      usable.map((row) => checkbox(row.id, values.agents[row.id] !== false, (on) => app.editDraft((current) => ({ ...current, agentsReset: false, agents: { ...current.agents, [row.id]: on } })), { switch: true }))
    ),
    unusable.length ? muted(`Not available: ${unusable.map((row) => `${row.id} (${shortReason(row.verdict).toLowerCase()})`).join(', ')}`) : null
  )
}

function favorite(app: App, tier: Tier, base: SettingsSnapshot, values: SettingsDraft): VNode {
  const pin = values.pins[tier]
  const names = base.agentRows.filter((row) => values.agents[row.id] !== false).map((row) => row.id)
  if (pin && !names.includes(pin.agent)) names.push(pin.agent)
  const models = [...new Set(base.tierOptions[tier].filter((option) => option.agent === pin?.agent && option.model).map((option) => option.model as string))]
  if (pin?.model && !models.includes(pin.model)) models.push(pin.model)
  return h(
    'div',
    { class: 'stack-sm' },
    select(TIER_LABEL[tier], pin?.agent ?? AUTOMATIC, [{ value: AUTOMATIC, label: 'Automatic' }, ...names.map((agent) => ({ value: agent, label: agent }))], (value) =>
      app.editDraft((current) => ({ ...current, pins: { ...current.pins, [tier]: value === AUTOMATIC ? null : { agent: value, model: null } } }))
    ),
    pin
      ? select(
          `${TIER_LABEL[tier]} model`,
          pin.model ?? BEST,
          [{ value: BEST, label: 'Best model' }, ...models.map((model) => ({ value: model, label: model }))],
          (value) => app.editDraft((current) => ({ ...current, pins: { ...current.pins, [tier]: { agent: pin.agent, model: value === BEST ? null : value } } })),
          { hideLabel: true }
        )
      : null
  )
}

function blockedModels(app: App, base: SettingsSnapshot, values: SettingsDraft): VNode {
  const families = new Set(base.families.map((family) => family.family.toLowerCase()))
  const others = values.banModels.filter((entry) => !families.has(entry.toLowerCase()))
  const toggle = (entry: string, on: boolean) =>
    app.editDraft((current) => ({ ...current, banModels: on ? [...current.banModels.filter((item) => item !== entry), entry] : current.banModels.filter((item) => item.toLowerCase() !== entry.toLowerCase()) }))
  // The models to pick from are the ones OrcaCompass lists: its ranking, and each tier's options.
  const known = new Map<string, string[]>()
  for (const ranking of Object.values(app.state.rankings)) for (const model of ranking?.models ?? []) known.set(model.id, model.agents)
  for (const options of Object.values(base.tierOptions)) for (const option of options) if (option.model && !known.has(option.model)) known.set(option.model, [option.agent])
  const blocked = new Set(values.banModels.map((entry) => entry.toLowerCase()))
  const choices = [...known].filter(([id]) => MODEL_ID.test(id) && !blocked.has(id.toLowerCase())).sort(([a], [b]) => a.localeCompare(b))
  const picked = choices.some(([id]) => id === app.state.newBan) ? app.state.newBan : NONE
  const block = () => {
    if (picked === NONE) return
    toggle(picked, true)
    app.set({ newBan: '' })
  }
  return disclosure(
    app,
    BLOCKED,
    `Which models are blocked? (${values.banModels.length})`,
    () =>
      h(
        'div',
        { class: 'stack' },
        h(
          'div',
          { class: 'grid-2' },
          base.families.map((family) => checkbox(family.family, values.banModels.some((entry) => entry.toLowerCase() === family.family.toLowerCase()), (on) => toggle(family.family, on))),
          others.map((entry) => checkbox(entry, true, (on) => toggle(entry, on)))
        ),
        choices.length
          ? h(
              'div',
              { class: 'inline-field' },
              select('Block one model', picked, [{ value: NONE, label: 'Choose a model…', disabled: true }, ...choices.map(([id, agents]) => ({ value: id, label: agents.length ? `${id} · ${agents.join(', ')}` : id }))], (value) => app.set({ newBan: value })),
              button('Block', { small: true, disabled: picked === NONE, onPress: block })
            )
          : muted(app.state.rankingBusy ? 'Reading the models to choose from…' : known.size ? 'Every listed model is blocked.' : 'This OrcaCompass does not list single models here. Block a family above.')
      )
  )
}

/** The unsaved changes and what to do with them; drawn only while there are any. */
function pending(app: App, base: SettingsSnapshot, values: SettingsDraft): VNode {
  const { settingsBusy, settingsPreview: preview, billingAccepted } = app.state
  const changes = describeChanges(base.values, values)
  const needsBilling = changes.some((change) => change.billing)
  const cannotSave = base.unsupported.includes('Saving from this panel')
  const canSave = settingsBusy === null && !cannotSave && (!needsBilling || billingAccepted)
  return h(
    'section',
    { class: 'card card-pending' },
    h('h3', { class: 'card-title' }, changes.length === 1 ? '1 unsaved change' : `${changes.length} unsaved changes`),
    h(
      'ul',
      { class: 'changes' },
      changes.map((change) => h('li', null, h('span', { class: 'strong' }, change.label), h('span', { class: 'muted' }, `${change.before} → ${change.after}`)))
    ),
    needsBilling
      ? callout('warning', 'This can lead to billed usage', checkbox('I understand an account without quota data may be charged per use', billingAccepted, (on) => app.set({ billingAccepted: on })))
      : null,
    preview
      ? [
          preview.warnings.map((warning) => callout('warning', null, h('p', null, warning))),
          muted(
            preview.tiers?.length
              ? `With these changes: ${preview.tiers.map((tier) => `${tier.tier} → ${tier.pick ? [tier.pick.agent, tier.pick.model].filter(Boolean).join(' · ') : 'no route'}`).join('; ')}.`
              : 'OrcaCompass accepts these changes. They do not change where tiers go.'
          )
        ]
      : null,
    actions(
      button('Save', { kind: 'primary', disabled: !canSave, title: cannotSave ? 'The installed OrcaCompass cannot save from here' : undefined, onPress: () => app.saveSettings() }),
      button('Discard', { kind: 'ghost', disabled: settingsBusy !== null, onPress: () => app.discardDraft() }),
      preview || !app.state.capabilities?.setupPreview ? null : button('Preview effect', { kind: 'ghost', disabled: settingsBusy !== null, onPress: () => app.reviewSettings() })
    )
  )
}

export function settingsSections(app: App): VNode {
  const { snapshot: base, draft: values, settingsBusy, settingsError: error, settingsNotes: notes, confirmReset } = app.state

  if (!base || !values) {
    if (settingsBusy || !error) return skeleton('Reading the settings', 4)
    return unread(error, 'Settings have not been read yet.', () => app.loadSettings())
  }

  const dirty = app.settingsDirty()
  const limit = Number.isFinite(values.preferRiskLimit) ? Math.max(0, Math.min(100, values.preferRiskLimit)) : base.defaultPreferRiskLimit

  return h(
    'div',
    { class: 'stack-lg' },
    settingsBusy ? busy(settingsBusy) : null,
    error ? failureNote(error) : null,
    error?.code === 'changed_externally' ? actions(button('Reload', { onPress: () => app.loadSettings() })) : null,
    notes.map((note) => callout(note.startsWith('Not saved') || note.includes('not changed') ? 'warning' : 'success', null, h('p', null, note))),
    base.unsupported.length ? callout('warning', 'Needs a newer OrcaCompass', h('p', null, `${base.unsupported.join(', ')}.`)) : null,

    agents(app, base, values),

    disclosure(app, 'settings.favorites', 'Which agent should each tier prefer?', () => [
      muted('Choose a favorite for each tier or let OrcaCompass decide.'),
      h('div', { class: 'grid-2' }, TIERS.map((tier) => favorite(app, tier, base, values))),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'field-label between' }, h('span', null, 'Step aside at'), h('span', { class: 'mono' }, `${limit}%`)),
        h('input', { type: 'range', min: '0', max: '100', step: '5', value: String(limit), oninput: (event: Event) => app.editDraft((current) => ({ ...current, preferRiskLimit: Number((event.target as HTMLInputElement).value) })) })
      ),
      muted('When usage reaches this limit, OrcaCompass can choose another agent.')
    ]),
    blockedModels(app, base, values),
    disclosure(app, 'settings.advanced', 'Advanced settings', () => [
      sectionLabel('Allow accounts with unknown usage?'),
      muted('These accounts may charge per use.'),
      checkbox('Allow accounts without quota data', values.noQuota === true, (on) => app.editDraft((current) => ({ ...current, noQuota: on })), { switch: true, disabled: values.noQuota === null }),
      values.updateMode === null
        ? null
        : select(
            'When should the CLI check for releases?',
            values.updateMode,
            [{ value: 'notify', label: 'About once a day' }, { value: 'off', label: 'Never' }, ...(base.values.updateMode === 'auto' ? [{ value: 'auto', label: 'Unattended updates (current)' }] : [])],
            (value) => app.editDraft((current) => ({ ...current, updateMode: value }))
          ),
      muted('To enable unattended updates, use a terminal. ', h('code', null, 'orcacompass auto-update enable')),
      confirmReset
        ? callout(
            'warning',
            'Reset routing preferences?',
            h('p', null, 'All agents on, no favorites, nothing blocked. You still save it yourself.'),
            actions(button('Reset', { small: true, kind: 'danger', onPress: () => app.resetDraft() }), button('Keep', { small: true, kind: 'ghost', onPress: () => app.set({ confirmReset: false }) }))
          )
        : actions(button('Reset to defaults…', { small: true, kind: 'ghost', disabled: settingsBusy !== null, onPress: () => app.set({ confirmReset: true }) }))
    ]),
    dirty ? pending(app, base, values) : muted('Changes apply to all projects after you save.')
  )
}
