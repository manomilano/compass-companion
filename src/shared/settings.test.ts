import { assert, test } from 'orca/testing'
import { buildPatch, cloneValues, defaultDraft, describeChanges, isEmptyPatch, validateDraft } from './settings.ts'
import type { SettingsSnapshot, SettingsValues } from './types.ts'

// Synthetic settings: invented agents and models, not a real configuration.
function base(): SettingsValues {
  return {
    agents: { 'example-agent': true, 'second-agent': false, 'third-agent': true },
    pins: { light: null, daily: { agent: 'example-agent', model: 'sample-model' }, advanced: { agent: 'third-agent', model: null }, frontier: null },
    banModels: ['sample-family', 'other-model'],
    preferRiskLimit: 80,
    updateMode: 'notify',
    noQuota: false
  }
}

function snapshot(values: SettingsValues = base()): SettingsSnapshot {
  return {
    fetchedAt: 1,
    fingerprint: 'synthetic',
    configExists: true,
    configLocation: '~/sample/config.json',
    values,
    defaultPreferRiskLimit: 90,
    agentRows: [],
    tierOptions: { light: [], daily: [], advanced: [], frontier: [] },
    families: [],
    updateModeSource: 'config',
    automaticOn: false,
    unsupported: []
  }
}

test('an untouched draft changes nothing', () => {
  const values = base()
  const draft = cloneValues(values)
  assert.deepEqual(buildPatch(values, draft), {})
  assert.equal(isEmptyPatch(buildPatch(values, draft)), true)
  assert.deepEqual(describeChanges(values, draft), [])
})

test('a draft is a deep copy: editing it leaves the saved values alone', () => {
  const values = base()
  const draft = cloneValues(values)
  draft.agents['example-agent'] = false
  draft.pins.daily!.model = 'changed-model'
  draft.banModels.push('added-model')
  assert.deepEqual(values, base())
  assert.equal('agentsReset' in draft, false)
})

test('agent switches become enable and disable lists', () => {
  const values = base()
  const draft = cloneValues(values)
  draft.agents['example-agent'] = false
  draft.agents['second-agent'] = true
  const patch = buildPatch(values, draft)
  assert.deepEqual(patch, { agents: { enable: ['second-agent'], disable: ['example-agent'] } })
  assert.deepEqual(
    describeChanges(values, draft).map((change) => [change.label, change.before, change.after]),
    [
      ['Agent example-agent', 'used', 'not used'],
      ['Agent second-agent', 'not used', 'used']
    ]
  )
  draft.agents['second-agent'] = false
  assert.deepEqual(buildPatch(values, draft), { agents: { disable: ['example-agent'] } })
})

test('favorites are set with or without a model, cleared with null, and left out when unchanged', () => {
  const values = base()
  const draft = cloneValues(values)
  draft.pins.light = { agent: 'example-agent', model: null }
  draft.pins.daily = null
  draft.pins.frontier = { agent: 'third-agent', model: 'sample-model' }
  const patch = buildPatch(values, draft)
  assert.deepEqual(patch, { pins: { light: { agent: 'example-agent' }, daily: null, frontier: { agent: 'third-agent', model: 'sample-model' } } })
  const changes = describeChanges(values, draft)
  assert.deepEqual(
    changes.map((change) => change.label),
    ['Favorite for light', 'Favorite for daily', 'Favorite for frontier']
  )
  assert.equal(changes[0]!.before, 'automatic')
  assert.equal(changes[0]!.after, 'example-agent · any model')
  assert.equal(changes[1]!.before, 'example-agent · sample-model')
  assert.equal(changes[1]!.after, 'automatic')
})

test('blocked models are compared without regard to case', () => {
  const values = base()
  const draft = cloneValues(values)
  draft.banModels = ['SAMPLE-FAMILY', 'New-Model']
  const patch = buildPatch(values, draft)
  assert.deepEqual(patch, { banModels: { add: ['new-model'], remove: ['other-model'] } })
  assert.deepEqual(
    describeChanges(values, draft).map((change) => [change.before, change.after]),
    [
      ['allowed', 'new-model blocked'],
      ['other-model blocked', 'allowed']
    ]
  )
})

test('the favorite usage threshold is patched only when it differs', () => {
  const values = base()
  const draft = cloneValues(values)
  draft.preferRiskLimit = 65
  assert.deepEqual(buildPatch(values, draft), { preferRiskLimit: 65 })
  assert.deepEqual(describeChanges(values, draft), [{ label: 'Usage limit for favorites', before: '80%', after: '65%', billing: false }])
})

test('update checks and the no-quota switch are described but never put in the setup patch', () => {
  const values = base()
  const draft = cloneValues(values)
  draft.updateMode = 'off'
  draft.noQuota = true
  assert.equal(isEmptyPatch(buildPatch(values, draft)), true)
  const changes = describeChanges(values, draft)
  assert.deepEqual(
    changes.map((change) => change.label),
    ['Update checks', 'Accounts without quota data']
  )
  assert.equal(changes[0]!.after, 'never checked')
})

test('only turning the no-quota switch on is flagged as possible billing', () => {
  const off = base()
  const turnOn = cloneValues(off)
  turnOn.noQuota = true
  const on = describeChanges(off, turnOn)
  assert.equal(on.length, 1)
  assert.equal(on[0]!.billing, true)
  assert.match(on[0]!.after, /billed/)

  const enabled = { ...base(), noQuota: true }
  const turnOff = cloneValues(enabled)
  turnOff.noQuota = false
  const back = describeChanges(enabled, turnOff)
  assert.equal(back.length, 1)
  assert.equal(back[0]!.billing, false)
  assert.equal(back[0]!.after, 'never run')

  // Every other kind of change stays unflagged.
  const other = cloneValues(off)
  other.agents['second-agent'] = true
  other.pins.light = { agent: 'example-agent', model: null }
  other.banModels = []
  other.preferRiskLimit = 10
  other.updateMode = 'off'
  assert.equal(describeChanges(off, other).some((change) => change.billing), false)
})

test('leaving unattended updates says that they stop', () => {
  const values = { ...base(), updateMode: 'auto' }
  const draft = cloneValues(values)
  draft.updateMode = 'notify'
  assert.match(describeChanges(values, draft)[0]!.after, /unattended updates off/)
  // The change is written in the panel's words, not the CLI's mode names.
  assert.equal(describeChanges(values, draft)[0]!.before, 'checked and installed unattended')
  assert.equal(describeChanges(values, draft)[0]!.after, 'checked about once a day (turns unattended updates off)')
  draft.updateMode = 'off'
  assert.match(describeChanges(values, draft)[0]!.after, /^never checked/)
})

test('an unknown saved mode is written as unknown, not as a default', () => {
  const values = { ...base(), updateMode: null }
  const draft = cloneValues(values)
  draft.updateMode = 'notify'
  assert.equal(describeChanges(values, draft)[0]!.before, 'unknown')
})

test('validates a draft before it reaches the CLI', () => {
  const draft = cloneValues(base())
  assert.equal(validateDraft(draft), null)
  assert.equal(validateDraft({ ...draft, preferRiskLimit: 0 }), null)
  assert.match(validateDraft({ ...draft, preferRiskLimit: -1 })!, /usage limit for favorites/)
  assert.match(validateDraft({ ...draft, preferRiskLimit: Number.NaN })!, /usage limit for favorites/)
  assert.match(validateDraft({ ...draft, updateMode: 'sometimes' })!, /update mode/i)
  assert.equal(validateDraft({ ...draft, updateMode: null }), null)
  for (const bad of ['', 'two words', '--flag', 'a;b', 'a"b', '$(x)', 'x'.repeat(129)]) {
    assert.match(validateDraft({ ...draft, banModels: [bad] })!, /not a model or family ID/)
  }
  assert.equal(validateDraft({ ...draft, banModels: ['sample-family', 'vendor/sample-model:1.5'] }), null)
})

test('reset proposes every routing preference at its default and keeps update checks', () => {
  const current = snapshot()
  const draft = defaultDraft(current)
  assert.deepEqual(draft.agents, { 'example-agent': true, 'second-agent': true, 'third-agent': true })
  assert.equal(draft.agentsReset, true)
  assert.deepEqual(draft.pins, { light: null, daily: null, advanced: null, frontier: null })
  assert.deepEqual(draft.banModels, [])
  assert.equal(draft.preferRiskLimit, 90)
  assert.equal(draft.updateMode, 'notify')
  assert.equal(draft.noQuota, false)

  assert.deepEqual(buildPatch(current.values, draft), {
    agents: { reset: true },
    pins: { daily: null, advanced: null },
    banModels: { remove: ['sample-family', 'other-model'] },
    preferRiskLimit: 90
  })
  const labels = describeChanges(current.values, draft).map((change) => change.label)
  assert.deepEqual(labels, ['Agents', 'Favorite for daily', 'Favorite for advanced', 'Blocked models', 'Blocked models', 'Usage limit for favorites'])
})

test('reset leaves an unknown no-quota switch unknown and turns a known one off', () => {
  assert.equal(defaultDraft(snapshot({ ...base(), noQuota: null })).noQuota, null)
  const enabled = snapshot({ ...base(), noQuota: true })
  const draft = defaultDraft(enabled)
  assert.equal(draft.noQuota, false)
  const change = describeChanges(enabled.values, draft).find((item) => item.label === 'Accounts without quota data')
  assert.equal(change?.billing, false)
})
