// P1: configuration. A draft over the saved settings; the changes show as a diff as soon as
// there are any, with Save and Discard. Every write goes through OrcaCompass's own commands,
// which keep the keys this panel does not know.
import { describeChanges, type SettingsDraft } from '../../shared/settings.ts'
import { TIERS, type SettingsSnapshot, type Tier } from '../../shared/types.ts'
import { BLOCKED, PENDING, type App } from '../app.ts'
import { shortReason } from '../format.ts'
import { h, type VNode } from '../vnode.ts'
import { actions, busy, button, callout, checkbox, disclosure, failureNote, muted, relative, select, skeleton, unread } from './parts.ts'

const AUTOMATIC = '__automatic__'
const NONE = ''
const TIER_LABEL: Record<Tier, string> = { light: 'Light', daily: 'Daily', advanced: 'Advanced', frontier: 'Frontier' }
const MODEL_ID = /^[a-z0-9][a-z0-9._:\/-]{0,127}$/

function agents(app: App, base: SettingsSnapshot, values: SettingsDraft): VNode {
  // The switch is the person's choice and is kept whatever the agent's state, so every agent has
  // one. Why an agent cannot take work right now is said beside it, in the order of the Agents tab.
  const reason = (verdict: string | null): string | null => (verdict === null || /^used\b/i.test(verdict) || /excluded by config/i.test(verdict) ? null : shortReason(verdict))
  const distance = (verdict: string | null): number => {
    const why = reason(verdict)
    return why === null ? 0 : why === 'Not signed in' ? 1 : why === 'Not installed' ? 3 : 2
  }
  const rows = [...base.agentRows].sort((a, b) => distance(a.verdict) - distance(b.verdict))
  const waiting = rows.some((row) => reason(row.verdict) !== null && values.agents[row.id] !== false)
  const on = rows.filter((row) => values.agents[row.id] !== false).length
  // Closed like the other questions: the title already says how many agents are switched on.
  return disclosure(
    app,
    'settings.agents',
    'Which agents can take work?',
    () => [
      muted(values.agentsReset ? 'Will follow the agents enabled in Orca.' : 'Switch off any agent you want OrcaCompass to skip.'),
      h(
        'div',
        { class: 'agent-options' },
        rows.map((row) => checkbox(row.id, values.agents[row.id] !== false, (on) => app.editDraft((current) => ({ ...current, agentsReset: false, agents: { ...current.agents, [row.id]: on } })), { switch: true, note: reason(row.verdict) }))
      ),
      waiting ? muted('An agent that is switched on but not signed in or not installed takes no work until that is fixed.') : null
    ],
    false,
    on ? { text: `${on} of ${rows.length}`, tone: 'set' } : { text: 'None', tone: 'quiet' }
  )
}

/** A preference as one value of a list: the agent and its model, which neither name can contain a line break in. */
const routeValue = (agent: string, model: string | null): string => `${agent}\n${model ?? ''}`

/**
 * One list per tier: automatic, or one model on one agent, from the routes OrcaCompass offers for
 * that tier. A preference for an agent with no model named (OrcaCompass then picks the model) can
 * be set outside the panel. It is shown while it stands, so saving never rewrites it, but it is not
 * offered: a second list that only said "best model" explained nothing.
 */
function favorite(app: App, tier: Tier, base: SettingsSnapshot, values: SettingsDraft): VNode {
  const pin = values.pins[tier]
  const on = base.agentRows.filter((row) => values.agents[row.id] !== false).map((row) => row.id)
  const routes = base.tierOptions[tier].filter((option): option is typeof option & { model: string } => option.model !== null && on.includes(option.agent)).map((option) => ({ agent: option.agent, model: option.model as string | null }))
  // What is set stays in the list, whatever it is: a model OrcaCompass no longer offers, or an agent alone.
  if (pin && !routes.some((route) => route.agent === pin.agent && route.model === pin.model)) routes.push({ agent: pin.agent, model: pin.model })
  const order = [...new Set(routes.map((route) => route.agent))]
  routes.sort((a, b) => order.indexOf(a.agent) - order.indexOf(b.agent))
  const seen = new Set<string>()
  const choices = routes
    .filter((route) => !seen.has(routeValue(route.agent, route.model)) && seen.add(routeValue(route.agent, route.model)))
    .map((route) => ({ value: routeValue(route.agent, route.model), label: route.model ? `${route.agent} · ${route.model}` : `${route.agent} · any model` }))
  return select(
    TIER_LABEL[tier],
    pin ? routeValue(pin.agent, pin.model) : AUTOMATIC,
    [{ value: AUTOMATIC, label: 'Automatic' }, ...choices],
    (value) => {
      const [agent, model] = value.split('\n')
      app.editDraft((current) => ({ ...current, pins: { ...current.pins, [tier]: value === AUTOMATIC || !agent ? null : { agent, model: model || null } } }))
    },
    { inline: true }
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
    'Which models are blocked?',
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
      ),
    false,
    values.banModels.length ? { text: String(values.banModels.length), tone: 'set' } : { text: 'None', tone: 'quiet' }
  )
}

const isTrouble = (note: string): boolean => note.startsWith('Not saved') || note.includes('not changed')

/**
 * The bar under every tab while the settings on screen differ from the saved ones, so an edit is
 * never mistaken for an applied one. It holds the only Save and Discard, opens to show what
 * changed, and after a save says once how it went.
 */
export function pendingBar(app: App): VNode | null {
  const { snapshot: base, draft: values, settingsBusy, settingsPreview: preview, billingAccepted, settingsError: error, settingsNotes: notes } = app.state
  if (!base || !values) return null
  const changes = describeChanges(base.values, values)

  if (!changes.length) {
    if (!notes.length) return null
    const trouble = notes.some(isTrouble)
    return h(
      'footer',
      { class: `savebar savebar-${trouble ? 'pending' : 'success'}`, role: 'status' },
      trouble ? h('div', { class: 'savebar-detail' }, notes.map((note) => h('p', null, note))) : null,
      h(
        'div',
        { class: 'savebar-row' },
        h('p', { class: 'savebar-text' }, h('span', { class: 'savebar-dot', 'aria-hidden': 'true' }), trouble ? 'Not everything was saved' : 'Saved and applied. New workers use these settings.'),
        button('OK', { small: true, onPress: () => app.set({ settingsNotes: [] }) })
      )
    )
  }

  const needsBilling = changes.some((change) => change.billing)
  const cannotSave = base.unsupported.includes('Saving from this panel')
  const canSave = settingsBusy === null && !cannotSave && !app.state.settingsOutside && (!needsBilling || billingAccepted)
  // What needs an answer or reports a problem is never left folded away.
  const outside = app.state.settingsOutside
  const open = needsBilling || outside || error !== null || preview !== null || app.isOpen(PENDING)
  const count = changes.length === 1 ? '1 change not applied yet' : `${changes.length} changes not applied yet`
  return h(
    'footer',
    { class: 'savebar savebar-pending', role: 'region', 'aria-label': 'Settings not applied yet' },
    open
      ? h(
          'div',
          { class: 'savebar-detail' },
          h(
            'ul',
            { class: 'changes' },
            changes.map((change) => h('li', null, h('span', { class: 'strong' }, change.label), h('span', { class: 'muted' }, `${change.before} → ${change.after}`)))
          ),
          needsBilling
            ? callout('warning', 'This can lead to billed usage', checkbox('I understand an account without quota data may be charged per use', billingAccepted, (on) => app.set({ billingAccepted: on })))
            : null,
          outside
            ? callout('warning', 'The settings changed outside this panel', h('p', null, 'An agent or a command changed them while you were editing, so these changes cannot be saved as they are. Load the new settings, then make your changes again.'),
                actions(button('Load new settings', { small: true, kind: 'primary', disabled: settingsBusy !== null, onPress: () => app.discardDraft() })))
            : null,
          error ? failureNote(error) : null,
          error?.code === 'changed_externally' && !outside ? actions(button('Reload', { small: true, onPress: () => app.loadSettings() })) : null,
          preview
            ? [
                preview.warnings.map((warning) => callout('warning', null, h('p', null, warning))),
                muted(
                  preview.tiers?.length
                    ? `With these changes: ${preview.tiers.map((tier) => `${tier.tier} → ${tier.pick ? [tier.pick.agent, tier.pick.model].filter(Boolean).join(' · ') : 'no route'}`).join('; ')}.`
                    : 'OrcaCompass accepts these changes. They do not change where tiers go.'
                )
              ]
            : app.state.capabilities?.setupPreview
              ? actions(button('Preview effect', { kind: 'ghost', small: true, disabled: settingsBusy !== null, onPress: () => app.reviewSettings() }))
              : null
        )
      : null,
    h(
      'div',
      { class: 'savebar-row' },
      h(
        'button',
        { type: 'button', class: 'savebar-toggle', 'aria-expanded': String(open), title: 'Show what changed', onclick: () => app.toggle(PENDING) },
        h('span', { class: 'savebar-dot', 'aria-hidden': 'true' }),
        h('span', null, settingsBusy ?? count),
        h('span', { class: 'chevron', 'aria-hidden': 'true' })
      ),
      button('Discard', { kind: 'ghost', small: true, disabled: settingsBusy !== null, onPress: () => app.discardDraft() }),
      button('Save', { kind: 'primary', small: true, disabled: !canSave, title: cannotSave ? 'The installed OrcaCompass cannot save from here' : app.state.settingsOutside ? 'Load the new settings first' : needsBilling && !billingAccepted ? 'Tick the billing notice first' : 'Apply these settings', onPress: () => app.saveSettings() })
    )
  )
}

/**
 * Checking for releases is on or off, so it is a switch. Unattended updates get a switch of their
 * own only while they are on: this panel can turn them off, and never turns them on.
 * The switch comes first, right under the question, and what it does is written under it.
 */
function releaseChecks(app: App, unattended: boolean, mode: string): (VNode | null)[] {
  const set = (next: string) => app.editDraft((current) => ({ ...current, updateMode: next }))
  const checking = mode === 'off' ? 'The CLI does not look for new releases.' : unattended ? 'The CLI looks for a new release.' : 'The CLI tells you when there is a new release. It installs nothing by itself.'
  return [
    // Switching back on returns to what is saved, so the change is undone rather than replaced.
    checkbox('Check about once a day', mode !== 'off', (on) => set(on ? (unattended ? 'auto' : 'notify') : 'off'), { switch: true, detail: checking }),
    unattended
      ? checkbox('Install new releases unattended', mode === 'auto', (on) => set(on ? 'auto' : 'notify'), { switch: true, disabled: mode === 'off', detail: 'A new release installs by itself. Once this is switched off and saved, only a terminal can turn it on again.' })
      : h('p', { class: 'muted aside' }, 'To have releases install by themselves, run ', h('code', { class: 'nowrap' }, 'orcacompass auto-update enable'), ' in a terminal.')
  ]
}

export function settingsSections(app: App): VNode {
  const { snapshot: base, draft: values, settingsBusy, settingsError: error, confirmReset } = app.state

  if (!base || !values) {
    if (settingsBusy || !error) return skeleton('Reading the settings', 4)
    return unread(error, 'Settings have not been read yet.', () => app.loadSettings())
  }

  const dirty = app.settingsDirty()
  const limit = Number.isFinite(values.preferRiskLimit) ? Math.max(0, Math.min(100, values.preferRiskLimit)) : base.defaultPreferRiskLimit

  const favorites = TIERS.filter((tier) => values.pins[tier]).length
  return h(
    'div',
    { class: 'stack-lg' },
    settingsBusy ? busy(settingsBusy) : null,
    app.state.settingsSyncedAt !== null && !settingsBusy ? h('p', { class: 'muted', role: 'status' }, 'Updated to match a change made outside this panel, ', relative(app.state.settingsSyncedAt, app.state.now), '.') : null,
    // While there are unsaved changes, a failed save is reported beside Save, in the bar.
    error && !dirty ? failureNote(error) : null,
    base.unsupported.length ? callout('warning', 'Needs a newer OrcaCompass', h('p', null, `${base.unsupported.join(', ')}.`)) : null,

    // The questions are one ruled list, each answered in its own row.
    h('div', { class: 'rows' },
      agents(app, base, values),

      disclosure(app, 'settings.favorites', 'Which model should each tier prefer?', () => [
        muted('Choose a favorite model for each tier, or let OrcaCompass decide.'),
        h('div', { class: 'stack-sm' }, TIERS.map((tier) => favorite(app, tier, base, values))),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field-label between' }, h('span', null, 'Step aside at'), h('span', { class: 'mono' }, `${limit}%`)),
          h('input', { type: 'range', min: '0', max: '100', step: '5', value: String(limit), oninput: (event: Event) => app.editDraft((current) => ({ ...current, preferRiskLimit: Number((event.target as HTMLInputElement).value) })) })
        ),
        muted('When usage reaches this limit, OrcaCompass can choose another route.')
      ], false, favorites ? { text: `${favorites} of ${TIERS.length}`, tone: 'set' } : { text: 'None', tone: 'quiet' }),
      blockedModels(app, base, values),
      // Each choice sits under the question it answers, with the answer in the title.
      disclosure(app, 'settings.unknownUsage', 'Use accounts with unknown usage?', () => [
        checkbox('Allow accounts without quota data', values.noQuota === true, (on) => app.editDraft((current) => ({ ...current, noQuota: on })), {
          switch: true,
          disabled: values.noQuota === null,
          detail: 'Some accounts report no usage to Orca, for example a pay-as-you-go account, so OrcaCompass cannot tell how full they are. It skips them unless you allow them here. They may charge per use.'
        })
      ], false, values.noQuota ? { text: 'Yes', tone: 'caution' } : { text: values.noQuota === null ? 'Unknown' : 'No', tone: 'quiet' }),
      values.updateMode === null
        ? null
        : disclosure(app, 'settings.releases', 'Check for new releases?', () => releaseChecks(app, base.values.updateMode === 'auto', values.updateMode!), false, values.updateMode === 'off' ? { text: 'Off', tone: 'quiet' } : { text: values.updateMode === 'auto' ? 'Auto-install' : 'Daily', tone: 'set' })
    ),
    confirmReset
      ? callout(
          'warning',
          'Reset routing preferences?',
          h('p', null, 'All agents on, no favorites, nothing blocked. You still save it yourself.'),
          actions(button('Reset', { small: true, kind: 'danger', onPress: () => app.resetDraft() }), button('Keep', { small: true, kind: 'ghost', onPress: () => app.set({ confirmReset: false }) }))
        )
      : actions(button('Reset routing preferences…', { small: true, title: 'All agents on, no favorites, nothing blocked. Nothing changes until you save.', disabled: settingsBusy !== null, onPress: () => app.set({ confirmReset: true }) })),
    muted(dirty ? 'Not applied yet. Save or Discard in the bar below.' : 'Nothing changes until you press Save. Saved settings apply to all projects.')
  )
}
