import { assert, test } from 'orca/testing'
import { bool, list, num, overview, ranking, rec, routeOption, routePreview, settingsSnapshot, str, strings, tierPicks, updateInfo } from './model.ts'

// Every document here is synthetic: invented agents, models and numbers shaped like CLI output.
const same = (text: string) => text
const GARBAGE: unknown[] = [null, undefined, 0, 1, '', 'text', true, [], [1, 2], () => 1]
const EXTRAS = { updateMode: null, noQuota: null, automaticOn: null, fingerprint: 'absent', fetchedAt: 5, unsupported: [] as string[] }

test('field readers accept only the type they name', () => {
  assert.deepEqual(rec({ a: 1 }), { a: 1 })
  for (const value of [null, undefined, [], 'x', 3, true]) assert.equal(rec(value), null)
  assert.equal(str('x'), 'x')
  assert.equal(str(''), '')
  for (const value of [null, undefined, 3, true, {}, []]) assert.equal(str(value), null)
  assert.equal(num(0), 0)
  assert.equal(num(-1.5), -1.5)
  for (const value of [null, undefined, '3', true, Number.NaN, Number.POSITIVE_INFINITY, {}, []]) assert.equal(num(value), null)
  assert.equal(bool(false), false)
  for (const value of [null, undefined, 0, 1, 'true', {}, []]) assert.equal(bool(value), null)
  assert.deepEqual(list([1, 'a']), [1, 'a'])
  for (const value of [null, undefined, 'abc', { length: 2 }, 3]) assert.deepEqual(list(value), [])
  assert.deepEqual(strings(['a', 1, null, 'b', {}]), ['a', 'b'])
  assert.deepEqual(strings('ab'), [])
})

test('something that is not a document is no overview, settings or preview, and nothing throws', () => {
  for (const value of GARBAGE) {
    assert.equal(overview(value, 1), null)
    assert.equal(routePreview(value, 'daily', 1), null)
    assert.equal(routeOption(value), null)
    assert.equal(settingsSnapshot(value, EXTRAS, same), null)
    assert.deepEqual(tierPicks(value), [])
    assert.deepEqual(updateInfo(value), { configuredMode: null, automaticOn: null, latest: null, lastCheckAt: null, lastError: null, source: 'none', available: false })
  }
})

test('an empty status document is an overview with every fact unknown', () => {
  assert.deepEqual(overview({}, 77), {
    fetchedAt: 77,
    cliVersion: null,
    evidence: null,
    evidenceWarning: null,
    placements: null,
    orcaAgents: null,
    thresholds: { caution: null, high: null },
    agents: [],
    priority: [],
    tiers: [],
    reservations: [],
    banned: null,
    rejected: null,
    update: { configuredMode: null, automaticOn: null, latest: null, lastCheckAt: null, lastError: null, source: 'none', available: false },
    warnings: []
  })
})

test('an unknown quota stays unknown and is never turned into zero', () => {
  const view = overview(
    {
      agents: [
        {
          agent: 'example-agent',
          usage: {
            status: 'ok',
            pools: [
              { name: 'no-numbers' },
              { name: 'wrong-types', reported: '12', reserved: null, effective: 'high', remaining: true, resetsAt: 'soon', workers: [] },
              { name: 'real-zero', reported: 0, reserved: 0, effective: 0, remaining: 100, workers: 0 },
              { name: 'older-field', usedPercent: 41.5, windowMinutes: 300 },
              { name: 'both-fields', reported: 0, usedPercent: 99 }
            ]
          }
        },
        { agent: 'no-usage-agent' },
        { agent: 'wrong-usage-agent', usage: 'unavailable' },
        { agent: 'empty-usage-agent', usage: {} }
      ]
    },
    1
  )!
  const [first, none, wrong, empty] = view.agents
  const pools = Object.fromEntries(first!.usage!.pools.map((pool) => [pool.name, pool]))

  for (const name of ['no-numbers', 'wrong-types']) {
    const pool = pools[name]!
    for (const field of ['reported', 'reserved', 'effective', 'remaining', 'resetsAt', 'snapshotAt', 'workers'] as const) {
      assert.equal(pool[field], null, `${name}.${field}`)
    }
    assert.equal(pool.status, null)
  }
  // A reported zero is a fact and is kept as one.
  assert.equal(pools['real-zero']!.reported, 0)
  assert.equal(pools['real-zero']!.reserved, 0)
  assert.equal(pools['real-zero']!.effective, 0)
  assert.equal(pools['real-zero']!.remaining, 100)
  assert.equal(pools['real-zero']!.workers, 0)
  assert.equal(pools['older-field']!.reported, 41.5)
  // How long a window runs is kept when it is said, and unknown when it is not.
  assert.equal(pools['older-field']!.windowMinutes, 300)
  assert.equal(pools['real-zero']!.windowMinutes, null)
  assert.equal(pools['both-fields']!.reported, 0)

  // No usage at all is null, not an empty set of pools that could read as "nothing used".
  assert.equal(none!.usage, null)
  assert.equal(wrong!.usage, null)
  assert.deepEqual(empty!.usage, { status: null, updatedAt: null, retained: false, error: null, pools: [] })
})

test('agents are read field by field, and rows without an id are dropped', () => {
  const view = overview(
    {
      agents: [
        { agent: 'example-agent', installed: true, enabledInOrca: true, models: 4, note: 'sample note', skipped: null },
        { agent: 'second-agent', installed: 'yes', enabledInOrca: false, models: '4' },
        { agent: 'third-agent', enabledInOrca: 'unknown' },
        { agent: 'fourth-agent' },
        { installed: true },
        { agent: 9 },
        'example-agent',
        null
      ]
    },
    1
  )!
  assert.deepEqual(
    view.agents.map((item) => [item.id, item.installed, item.enabledInOrca, item.models, item.note]),
    [
      ['example-agent', true, 'yes', 4, 'sample note'],
      ['second-agent', null, 'no', null, null],
      ['third-agent', null, 'unknown', null, null],
      ['fourth-agent', null, null, null, null]
    ]
  )
})

test('pool defaults name the pool and never invent staleness', () => {
  const view = overview({ agents: [{ agent: 'example-agent', usage: { retained: 1, pools: [{ pool: 'weekly', stale: true }, {}, 'text', null] } }] }, 1)!
  const usage = view.agents[0]!.usage!
  assert.equal(usage.retained, true)
  assert.deepEqual(
    usage.pools.map((pool) => [pool.name, pool.stale]),
    [
      ['weekly', true],
      ['quota', false]
    ]
  )
})

test('the overview carries counts, thresholds, evidence and warnings as reported', () => {
  const view = overview(
    {
      evidence: { source: 'cache', fetchedAt: 1000, models: 12 },
      evidenceWarning: 'Sample evidence warning.',
      placements: { builtAt: 2000, version: '1.4.0', saveError: 'sample save error' },
      orcaAgents: { known: true, disabled: ['second-agent', 5] },
      riskThresholds: { cautionPercent: 70, highPercent: '90' },
      ledgerError: 'sample ledger error',
      ledgerRecovered: true,
      banned: ['sample-family'],
      rejected: [],
      reservations: [
        { id: 'r-1', state: 'active', live: true, agent: 'example-agent', model: 'sample-model', effort: 'low', tier: 'economy', dispatchId: 'dsp_sample0001', createdAt: 3000, startedAt: 3100, endedAt: 3900 },
        { id: 'r-2', reservedAt: 4000 },
        { id: 'r-3', at: 5000, live: 'yes' },
        { state: 'active' },
        null
      ],
      update: { mode: 'notify', latest: '1.5.0', lastCheckAt: 6000, available: true, automatic: { on: false } }
    },
    1
  )!
  assert.equal(view.cliVersion, '1.4.0')
  assert.deepEqual(view.evidence, { source: 'cache', fetchedAt: 1000, models: 12 })
  assert.deepEqual(view.placements, { builtAt: 2000, version: '1.4.0' })
  assert.deepEqual(view.orcaAgents, { known: true, disabled: ['second-agent'] })
  assert.deepEqual(view.thresholds, { caution: 70, high: null })
  assert.equal(view.banned, 1)
  assert.equal(view.rejected, 0)
  assert.deepEqual(
    view.reservations.map((item) => [item.id, item.state, item.live, item.createdAt]),
    [
      ['r-1', 'active', true, 3000],
      ['r-2', null, null, 4000],
      ['r-3', null, null, 5000]
    ]
  )
  // The worker's id, the cost tier of the route and its times are kept; absent ones are null.
  assert.deepEqual(
    view.reservations.map((item) => [item.costTier, item.dispatchId, item.startedAt, item.endedAt]),
    [
      ['economy', 'dsp_sample0001', 3100, 3900],
      [null, null, null, null],
      [null, null, null, null]
    ]
  )
  assert.deepEqual(view.update, { configuredMode: 'notify', automaticOn: false, latest: '1.5.0', lastCheckAt: 6000, lastError: null, source: 'last-recorded', available: true })
  assert.equal(view.warnings.length, 4)
  assert.equal(view.warnings[0], 'Sample evidence warning.')
  assert.match(view.warnings[1]!, /sample ledger error/)
  assert.match(view.warnings[2]!, /rebuilt/)
  assert.match(view.warnings[3]!, /sample save error/)
})

test('counts that are not lists are unknown, not zero', () => {
  const view = overview({ banned: 3, rejected: 'none' }, 1)!
  assert.equal(view.banned, null)
  assert.equal(view.rejected, null)
})

test('tier picks keep only known tiers, in tier order, and tolerate partial picks', () => {
  const picks = tierPicks({
    frontier: { status: 'none' },
    daily: {
      status: 'ok',
      pick: { agent: 'example-agent', model: 'sample-model', effort: 'mid', tier: 'standard', confidence: 'high', quota: { score: 61.25, prospective: 30 } },
      alternatives: [{ agent: 'second-agent', model: 'other-model', blocked: true, reason: 'sample reason', usagePercent: 100 }, 'text', null],
      warnings: ['sample warning', 4]
    },
    light: 'unavailable',
    'made-up-tier': { status: 'ok' },
    advanced: { options: [{ agent: 'third-agent', quality: { cost: { tier: 'premium' } } }] }
  })
  assert.deepEqual(
    picks.map((item) => item.tier),
    ['light', 'daily', 'advanced', 'frontier']
  )
  const [light, daily, advanced, frontier] = picks
  assert.deepEqual(light, { tier: 'light', status: null, pick: null, alternatives: [], warnings: [] })
  assert.equal(daily!.status, 'ok')
  assert.deepEqual(daily!.pick, { agent: 'example-agent', model: 'sample-model', effort: 'mid', costTier: 'standard', confidence: 'high', blocked: null, reason: null, score: 61.25, prospective: 30 })
  assert.deepEqual(daily!.alternatives, [{ agent: 'second-agent', model: 'other-model', effort: null, costTier: null, confidence: null, blocked: true, reason: 'sample reason', score: null, prospective: 100 }])
  assert.deepEqual(daily!.warnings, ['sample warning'])
  assert.equal(advanced!.alternatives[0]!.costTier, 'premium')
  assert.equal(frontier!.pick, null)
  assert.equal(frontier!.status, 'none')
})

test('a route option with no quota facts has no score and no usage, not zero', () => {
  assert.deepEqual(routeOption({}), { agent: null, model: null, effort: null, costTier: null, confidence: null, blocked: null, reason: null, score: null, prospective: null })
  const option = routeOption({ agent: 'example-agent', quota: { score: 'high', prospective: null }, blocked: 'no' })!
  assert.equal(option.score, null)
  assert.equal(option.prospective, null)
  assert.equal(option.blocked, null)
  assert.equal(routeOption({ quota: { score: 0, prospective: 0 } })!.score, 0)
  assert.equal(routeOption({ quota: { prospective: 0 }, usagePercent: 50 })!.prospective, 0)
})

test('update facts say where they came from, and nothing when no release is known', () => {
  assert.deepEqual(updateInfo({ current: '1.4.0', latest: '1.5.0', available: true, checkedAt: 9000 }, 'checked-now'), {
    configuredMode: null,
    automaticOn: null,
    latest: '1.5.0',
    lastCheckAt: 9000,
    lastError: null,
    source: 'checked-now',
    available: true
  })
  assert.equal(updateInfo({ latest: '1.5.0' }).source, 'last-recorded')
  // No release on record: the source is none, whatever the caller expected.
  const offline = updateInfo({ latest: null, available: 'yes', lastError: { message: 'sample network error' }, configured: 'off', mode: 'notify' }, 'checked-now')
  assert.equal(offline.source, 'none')
  assert.equal(offline.latest, null)
  assert.equal(offline.available, false)
  assert.equal(offline.lastError, 'sample network error')
  assert.equal(offline.configuredMode, 'off')
  assert.equal(updateInfo({ automatic: { on: true } }).automaticOn, true)
  assert.equal(updateInfo({ automatic: true }).automaticOn, null)
  assert.equal(updateInfo({ lastCheckAt: 1, checkedAt: 2 }).lastCheckAt, 1)
  assert.equal(updateInfo({ lastError: 'text' }).lastError, null)
})

test('settings are read from the setup document and the two switch commands', () => {
  const snapshot = settingsSnapshot(
    {
      configPath: 'C:\\Users\\sample\\AppData\\Roaming\\orcacompass\\config.json',
      configExists: true,
      defaultPreferRiskLimit: 85,
      config: {
        pins: { daily: { agent: 'example-agent', model: 'sample-model' }, advanced: { agent: 'second-agent' }, frontier: { model: 'orphan-model' }, light: 'example-agent' },
        banModels: ['sample-family', 7],
        preferRiskLimit: 60,
        'unfamiliar-key': { kept: 'by the CLI' }
      },
      agents: [
        { agent: 'example-agent', chosen: true, installed: true, enabledInOrca: 'yes', verdict: 'used', models: 3 },
        { agent: 'second-agent', chosen: false, installed: false, verdict: 'not used: excluded by config' },
        { agent: 'third-agent' },
        { chosen: true },
        null
      ],
      tiers: {
        daily: { options: [{ agent: 'example-agent', model: 'sample-model', blocked: false, usagePercent: 12.5 }, { agent: 'second-agent' }, { model: 'no-agent-model' }, 'text'] },
        light: 'none'
      },
      families: [{ family: 'sample-family', models: ['a', 'b'], banned: true }, { family: 'other-family' }, { models: ['x'] }]
    },
    {
      updateMode: { configured: 'off', mode: 'notify', source: 'config' },
      noQuota: { allowNoQuotaAgents: true },
      automaticOn: false,
      fingerprint: 'abc123',
      fetchedAt: 42,
      unsupported: ['Sample unsupported setting']
    },
    (text) => text.replace('C:\\Users\\sample', '~')
  )!
  assert.equal(snapshot.fetchedAt, 42)
  assert.equal(snapshot.fingerprint, 'abc123')
  assert.equal(snapshot.configExists, true)
  assert.equal(snapshot.configLocation, '~\\AppData\\Roaming\\orcacompass\\config.json')
  assert.deepEqual(snapshot.values, {
    // An agent row that does not say is treated as used, as the CLI does by default.
    agents: { 'example-agent': true, 'second-agent': false, 'third-agent': true },
    pins: { light: null, daily: { agent: 'example-agent', model: 'sample-model' }, advanced: { agent: 'second-agent', model: null }, frontier: null },
    banModels: ['sample-family'],
    preferRiskLimit: 60,
    updateMode: 'off',
    noQuota: true
  })
  assert.equal(snapshot.defaultPreferRiskLimit, 85)
  assert.deepEqual(snapshot.agentRows, [
    { id: 'example-agent', installed: true, enabledInOrca: 'yes', verdict: 'used', models: 3 },
    { id: 'second-agent', installed: false, enabledInOrca: null, verdict: 'not used: excluded by config', models: null },
    { id: 'third-agent', installed: null, enabledInOrca: null, verdict: null, models: null }
  ])
  assert.deepEqual(snapshot.tierOptions, {
    light: [],
    daily: [
      { agent: 'example-agent', model: 'sample-model', blocked: false, usagePercent: 12.5 },
      // Usage that was not reported is unknown, not zero.
      { agent: 'second-agent', model: null, blocked: null, usagePercent: null }
    ],
    advanced: [],
    frontier: []
  })
  assert.deepEqual(snapshot.families, [
    { family: 'sample-family', models: 2, banned: true },
    { family: 'other-family', models: 0, banned: null }
  ])
  assert.equal(snapshot.updateModeSource, 'config')
  assert.equal(snapshot.automaticOn, false)
  assert.deepEqual(snapshot.unsupported, ['Sample unsupported setting'])
})

test('settings the CLI did not answer for are unknown, and defaults are only the documented ones', () => {
  assert.equal(settingsSnapshot({ agents: [] }, EXTRAS, same), null)
  assert.equal(settingsSnapshot({ config: 'text' }, EXTRAS, same), null)
  const bare = settingsSnapshot({ config: {} }, EXTRAS, same)!
  assert.deepEqual(bare.values, { agents: {}, pins: { light: null, daily: null, advanced: null, frontier: null }, banModels: [], preferRiskLimit: 90, updateMode: null, noQuota: null })
  assert.equal(bare.configLocation, null)
  assert.equal(bare.configExists, null)
  assert.equal(bare.defaultPreferRiskLimit, 90)
  assert.equal(bare.updateModeSource, null)
  assert.equal(bare.automaticOn, null)
  assert.deepEqual(bare.tierOptions, { light: [], daily: [], advanced: [], frontier: [] })

  // A threshold of the wrong type falls back to the default the CLI reported.
  assert.equal(settingsSnapshot({ defaultPreferRiskLimit: 75, config: { preferRiskLimit: '60' } }, EXTRAS, same)!.values.preferRiskLimit, 75)
  // A saved threshold of zero is a real value.
  assert.equal(settingsSnapshot({ config: { preferRiskLimit: 0 } }, EXTRAS, same)!.values.preferRiskLimit, 0)
  // An answer without the switch is unknown rather than off.
  assert.equal(settingsSnapshot({ config: {} }, { ...EXTRAS, noQuota: { configPath: 'x' } }, same)!.values.noQuota, null)
  assert.equal(settingsSnapshot({ config: {} }, { ...EXTRAS, noQuota: { allowNoQuotaAgents: false } }, same)!.values.noQuota, false)
  assert.equal(settingsSnapshot({ config: {} }, { ...EXTRAS, updateMode: { mode: 'notify' } }, same)!.values.updateMode, 'notify')
})

test('a route preview is always marked as a preview and keeps what the CLI reported', () => {
  const view = routePreview(
    {
      status: 'ok',
      tier: 'standard',
      confidence: 'high',
      route: { agent: 'example-agent', model: 'sample-model', effort: 'mid' },
      quota: { score: 63.4, prospective: 21.5 },
      quality: { axes: { coding: { score: 60, band: 'daily' }, agentic: { band: 'daily' }, reasoning: 'n/a' } },
      reasons: ['sample reason', 3, 'second reason'],
      warnings: ['sample warning'],
      alternatives: [{ agent: 'second-agent', model: 'other-model', tier: 'economy', blocked: false }, null],
      skipped: [{ agent: 'third-agent', reason: 'not installed' }, { model: 'orphan-model' }, 'text'],
      options: { wait: { reason: 'sample wait reason' }, use: [{ agent: 'second-agent', model: 'other-model', reason: 'has quota' }, 4], lower: [{ agent: 'third-agent' }] },
      evidenceSource: 'cache'
    },
    'daily',
    1234
  )!
  assert.equal(view.preview, true)
  assert.equal(view.requested, 'daily')
  assert.equal(view.previewedAt, 1234)
  assert.equal(view.status, 'ok')
  assert.deepEqual(view.pick, { agent: 'example-agent', model: 'sample-model', effort: 'mid', costTier: 'standard', confidence: 'high', blocked: null, reason: null, score: 63.4, prospective: 21.5 })
  assert.equal(view.costTier, 'standard')
  assert.deepEqual(view.reasons, ['sample reason', 'second reason'])
  assert.deepEqual(view.warnings, ['sample warning'])
  assert.equal(view.alternatives.length, 1)
  assert.equal(view.alternatives[0]!.costTier, 'economy')
  assert.deepEqual(view.skipped, [
    { agent: 'third-agent', model: null, reason: 'not installed' },
    { agent: null, model: 'orphan-model', reason: null }
  ])
  assert.deepEqual(view.scores, [
    { axis: 'coding', score: 60, band: 'daily', cut: null, evidence: null },
    { axis: 'agentic', score: null, band: 'daily', cut: null, evidence: null },
    { axis: 'reasoning', score: null, band: null, cut: null, evidence: null }
  ])
  // Nothing says how it was chosen or which window ranked it: those stay unknown, and a reason
  // with no row of its own is kept as a note.
  assert.equal(view.how, null)
  assert.deepEqual(view.limits, [])
  assert.equal(view.price, null)
  assert.equal(view.effortFrom, null)
  assert.deepEqual(view.said, { needs: null, selection: null, next: null })
  assert.equal(view.effort, 'mid')
  assert.deepEqual(view.notes, ['sample reason', 'second reason'])
  assert.deepEqual(view.options, [
    { kind: 'wait', text: 'sample wait reason' },
    { kind: 'use', text: 'second-agent · other-model · has quota' },
    { kind: 'lower', text: 'third-agent' }
  ])
  assert.equal(view.evidenceSource, 'cache')
  assert.equal(view.unexpectedReservation, false)
})

test('a route preview says why in fields: the needed scores, the window it was ranked by, and how it was chosen', () => {
  const answer = (reasons: string[], extra: Record<string, unknown> = {}) =>
    routePreview(
      {
        status: 'ok',
        tier: 'standard',
        route: { agent: 'example-agent', model: 'sample-model', effort: null },
        effort: { resolved: 'medium', demand: 'mid', policy: 'balanced', applied: 'model-id' },
        quota: {
          binding: 'example-agent:abc:bucket:sample models',
          prospective: 11,
          buckets: [
            { id: 'example-agent:abc:bucket:sample models 5h', pool: 'bucket:Sample Models 5h', windowMinutes: 300, prospective: 4 },
            { id: 'example-agent:abc:bucket:sample models', pool: 'bucket:Sample Models', windowMinutes: 10_080, reported: 7, reserved: 2.5, workers: 1, buffer: 1.5, prospective: 11, elapsed: 74.4, score: 64.9, resetsAt: 5_000 },
            'text',
            { id: 'example-agent:abc:nameless', prospective: 3 }
          ]
        },
        quality: { cost: { tier: 'standard', blended: 3, source: 'price' }, axes: { coding: { score: 75.5, band: 'advanced', cut: 72, evidence: 'measured' }, agentic: { score: 81.6, cut: '70' } } },
        reasons,
        ...extra
      },
      'advanced',
      1
    )!
  const automatic = answer([
    'example-agent sample-model: Sample Models 7% reported + 1.5 pp for this worker = 11% prospective (available)',
    'needs coding=mid agentic=mid reasoning=mid; eligible routes: 10 across all cost tiers',
    'cost: standard ($3.00/M blended, maker price)',
    'coding 75.5 measured, agentic 81.6 partial, reasoning 92.3 partial',
    'sample-agent: a note no row covers',
    'effort: medium from mid effort demand (balanced policy), chosen through the model id',
    'selection: quota bucket example-agent Sample Models has pace score +64.91',
    'next best: example-agent other-model (Sample Models 11.5% prospective)',
    'skipped: quiet-agent (excluded by config)'
  ])
  assert.equal(automatic.how, 'automatic')
  // Every window the route draws on, each with its own figures; the one it was ranked by is marked.
  assert.deepEqual(automatic.limits, [
    { name: 'bucket:Sample Models 5h', windowMinutes: 300, reported: null, reserved: null, workers: null, buffer: null, prospective: 4, elapsed: null, score: null, resetsAt: null, ranked: false },
    { name: 'bucket:Sample Models', windowMinutes: 10_080, reported: 7, reserved: 2.5, workers: 1, buffer: 1.5, prospective: 11, elapsed: 74.4, score: 64.9, resetsAt: 5_000, ranked: true }
  ])
  assert.deepEqual(automatic.price, { blended: 3, source: 'price' })
  assert.deepEqual(automatic.effortFrom, { demand: 'mid', policy: 'balanced', applied: 'model-id' })
  // What is only said in a sentence is kept in OrcaCompass's words, without its leading word.
  assert.deepEqual(automatic.said, {
    needs: 'coding=mid agentic=mid reasoning=mid; eligible routes: 10 across all cost tiers',
    selection: 'quota bucket example-agent Sample Models has pace score +64.91',
    next: 'example-agent other-model (Sample Models 11.5% prospective)'
  })
  // The effort comes from the answer even when the route carries it inside the model id.
  assert.equal(automatic.effort, 'medium')
  assert.deepEqual(automatic.scores, [
    { axis: 'coding', score: 75.5, band: 'advanced', cut: 72, evidence: 'measured' },
    { axis: 'agentic', score: 81.6, band: null, cut: null, evidence: null }
  ])
  // Only the line the panel has no row for is left to quote; the full list is kept as reported.
  assert.deepEqual(automatic.notes, ['sample-agent: a note no row covers'])
  assert.equal(automatic.reasons.length, 9)

  const preferred = answer(['example-agent sample-model: Sample Models 7% reported', 'preferred route, available'])
  assert.equal(preferred.how, 'preferred')
  assert.deepEqual(preferred.notes, [])
  // A window is only marked as the one ranked by when the answer names it.
  assert.deepEqual(answer([], { quota: { binding: 'example-agent:abc:gone', buckets: [{ id: 'example-agent:abc:other', pool: 'weekly' }] } }).limits.map((limit) => limit.ranked), [false])
  assert.deepEqual(answer([], { quota: { buckets: [{ pool: 'weekly' }] } }).limits.map((limit) => limit.ranked), [false])
  assert.equal(answer([], { quality: { cost: { tier: 'standard' } } }).price, null)
})

test('a dry run that comes back with a reservation is flagged', () => {
  assert.equal(routePreview({ status: 'ok', reservation: { id: 'r-1' } }, 'daily', 1)!.unexpectedReservation, true)
  assert.equal(routePreview({ status: 'ok', reservation: 'r-1' }, 'daily', 1)!.unexpectedReservation, true)
  assert.equal(routePreview({ status: 'ok', reservation: null }, 'daily', 1)!.unexpectedReservation, false)
  assert.equal(routePreview({ status: 'ok' }, 'daily', 1)!.unexpectedReservation, false)
})

test('a preview with no route has no pick and no invented numbers', () => {
  assert.deepEqual(routePreview({}, 'frontier', 9), {
    preview: true,
    requested: 'frontier',
    previewedAt: 9,
    status: null,
    pick: null,
    costTier: null,
    reasons: [],
    warnings: [],
    alternatives: [],
    skipped: [],
    scores: [],
    how: null,
    limits: [],
    price: null,
    effort: null,
    effortFrom: null,
    said: { needs: null, selection: null, next: null },
    notes: [],
    options: [],
    evidenceSource: null,
    unexpectedReservation: false
  })
  const noQuota = routePreview({ status: 'ok', route: { agent: 'example-agent' }, quota: 'unknown', options: 'none', quality: { axes: [] } }, 'daily', 1)!
  assert.equal(noQuota.pick!.score, null)
  assert.equal(noQuota.pick!.prospective, null)
  assert.equal(noQuota.pick!.model, null)
  assert.deepEqual(noQuota.options, [])
  assert.deepEqual(noQuota.scores, [])
})

test('a ranking keeps the given order, and a missing score, band or source stays unknown', () => {
  assert.equal(ranking(null, 'coding', 1), null)
  assert.equal(ranking({ models: {} }, 'coding', 1), null)
  const view = ranking(
    {
      sources: [{ label: 'Sample Benchmarks', dataDate: 'not a date' }],
      models: [
        { id: 'sample-model-2', class: 'daily', cost: { tier: 'standard' }, agents: ['example-agent', 7], axes: { coding: { score: 60.25, band: 'daily', label: 'partial', benchmarks: 1 }, agentic: { score: '70' } } },
        { class: 'frontier' },
        'sample-model-3',
        { id: 'sample-model-9', axes: null }
      ]
    },
    'coding',
    42
  )!
  assert.equal(view.fetchedAt, 42)
  assert.deepEqual(view.models.map((model) => model.id), ['sample-model-2', 'sample-model-9'])
  assert.deepEqual(view.models[0], {
    id: 'sample-model-2',
    class: 'daily',
    costTier: 'standard',
    agents: ['example-agent'],
    axes: {
      coding: { score: 60.25, band: 'daily', label: 'partial', benchmarks: 1 },
      // A score that is not a number is unknown, never zero.
      agentic: { score: null, band: null, label: null, benchmarks: null },
      reasoning: { score: null, band: null, label: null, benchmarks: null }
    }
  })
  assert.deepEqual(view.models[1], { id: 'sample-model-9', class: null, costTier: null, agents: [], axes: { coding: { score: null, band: null, label: null, benchmarks: null }, agentic: { score: null, band: null, label: null, benchmarks: null }, reasoning: { score: null, band: null, label: null, benchmarks: null } } })
  assert.deepEqual(view.source, { label: 'Sample Benchmarks', license: null, dataDate: null })
  assert.equal(ranking({ models: [] }, 'reasoning', 1)!.source, null)
})
