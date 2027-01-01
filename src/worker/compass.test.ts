// The typed adapter, against a synthetic machine: invented agents, models, versions and numbers.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assert, test } from 'orca/testing'
import { createFakeSystem, exit, helpText, json, ok, sampleRanking, sampleRoute, sampleSetup, sampleStatus, type FakeSystem } from '../fixtures/fake-system.ts'
import { cloneValues, type SettingsDraft } from '../shared/settings.ts'
import { AXES, DEMANDS, LEVELS, TIERS, type Capabilities } from '../shared/types.ts'
import { Compass, FRESH_CHECK_MS, rankingArgs, READ_COMMANDS, routeArgs, UPDATE_CHECK } from './compass.ts'
import { createRedactor } from './redact.ts'

function setup(options: Parameters<typeof createFakeSystem>[0] = {}): { fake: FakeSystem; compass: Compass } {
  const fake = createFakeSystem(options)
  return { fake, compass: new Compass(fake.sys, createRedactor(fake.home)) }
}

/** Scripts the settings commands over a mutable synthetic setup document and a real temp config file. */
function withSettings(fake: FakeSystem): { configPath: string; doc: ReturnType<typeof sampleSetup>; state: { mode: string; noQuota: boolean } } {
  const configPath = join(fake.home, 'synthetic-config', 'config.json')
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, '{\n  "preferRiskLimit": 90,\n  "futureKey": { "keep": true }\n}\n')
  const doc = sampleSetup(configPath)
  const state = { mode: 'notify', noQuota: false }
  fake.on('cli', 'setup --json', () => json(doc))
  fake.on('cli', 'update-mode --json', () => json({ configPath, mode: state.mode, source: 'config', configured: state.mode, modes: ['notify', 'off'] }))
  fake.on('cli', 'no-quota --json', () => json({ configPath, allowNoQuotaAgents: state.noQuota }))
  return { configPath, doc, state }
}

async function draftOf(compass: Compass): Promise<{ draft: SettingsDraft; fingerprint: string }> {
  const current = await compass.settings()
  assert.ok(current.ok)
  return { draft: cloneValues(current.value.values), fingerprint: current.value.fingerprint }
}

const MUTATING = /^cli (setup --apply|update-mode (notify|off)|no-quota (on|off)|install|update(?: (?!--check)|$)|uninstall|prefer|ban|route(?!.* --dry-run))/

test('every route command is a dry run, whatever is asked', () => {
  let built = 0
  for (const demand of [undefined, ...DEMANDS]) {
    for (const tier of TIERS) {
      const args = routeArgs({ tier, ...(demand ? { demand } : {}) })
      assert.ok(args)
      assert.deepEqual(args.slice(-2), ['--dry-run', '--json'])
      assert.deepEqual(args.slice(0, 3), ['route', '--tier', tier])
      built++
    }
    for (const coding of LEVELS) {
      for (const agentic of LEVELS) {
        for (const reasoning of LEVELS) {
          const args = routeArgs({ needs: { coding, agentic, reasoning }, ...(demand ? { demand } : {}) })
          assert.ok(args)
          assert.deepEqual(args.slice(-2), ['--dry-run', '--json'])
          assert.equal(args[2], `coding=${coding},agentic=${agentic},reasoning=${reasoning}`)
          built++
        }
      }
    }
  }
  assert.equal(built, (DEMANDS.length + 1) * (TIERS.length + LEVELS.length ** 3))
})

test('no route command is built from text that is not a known tier, level or demand', async () => {
  const bad = [
    {},
    { tier: 'daily --apply' },
    { tier: '--reserve' },
    { tier: 'DAILY' },
    { tier: 'daily', demand: 'max' },
    { tier: 'daily', demand: 'top; echo x' },
    { needs: { coding: 'mid', agentic: 'low', reasoning: 'ultra' } },
    { needs: { coding: 'mid,agentic=top', agentic: 'low', reasoning: 'low' } },
    { needs: { coding: 'mid', agentic: 'low', reasoning: 'low' }, demand: '--no-dry-run' },
    { needs: { coding: 'mid' } }
  ]
  const { fake, compass } = setup()
  for (const request of bad) {
    assert.equal(routeArgs(request as never), null, JSON.stringify(request))
    const answer = await compass.routePreview(request as never)
    assert.equal(answer.ok, false)
    if (!answer.ok) assert.equal(answer.error.code, 'invalid_input')
  }
  assert.deepEqual(fake.calls, [])
})

test('panel reads never start a registry lookup; only the explicit check may', async () => {
  const { fake, compass } = setup()
  withSettings(fake)
  fake.on('cli', 'status --json', json(sampleStatus()))
  fake.on('cli', 'setup --preview --stdin --json', json({ tiers: {}, warnings: [] }))
  fake.when((call) => call.tool === 'cli' && call.args[0] === 'route', json(sampleRoute()))
  fake.on('cli', 'update --check --json', json({ current: '1.2.3', latest: '1.3.0', available: true, checkedAt: fake.clock.now }))

  await compass.capabilities()
  assert.ok((await compass.overview()).ok)
  await compass.updatePreference()
  const { draft } = await draftOf(compass)
  assert.ok((await compass.previewSettings({ ...draft, preferRiskLimit: 80 })).ok)
  assert.ok((await compass.routePreview({ tier: 'daily' })).ok)
  assert.ok((await compass.routePreview({ needs: { coding: 'mid', agentic: 'low', reasoning: 'low' }, demand: 'high' })).ok)

  assert.ok(fake.calls.length >= 8)
  for (const call of fake.calls) {
    assert.equal(call.tool, 'cli', call.line)
    assert.equal(call.env.ORCACOMPASS_UPDATE, 'off', call.line)
    assert.equal(call.cwd, fake.home, call.line)
    assert.ok(!MUTATING.test(call.line), call.line)
  }
  assert.ok(!fake.lines().includes('cli update --check --json'))
  assert.deepEqual(fake.unscripted, [])

  fake.clearCalls()
  const checked = await compass.checkForUpdates()
  assert.ok(checked.ok)
  assert.equal(checked.value.latest, '1.3.0')
  assert.equal(checked.value.source, 'checked-now')
  assert.equal(checked.value.available, true)
  const lookups = fake.calls.filter((call) => call.env.ORCACOMPASS_UPDATE !== 'off')
  assert.deepEqual(lookups.map((call) => call.line), ['cli update --check --json'])
  assert.deepEqual([...UPDATE_CHECK], ['update', '--check', '--json'])
})

test('the fixed read commands are exactly the ones this file expects', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(READ_COMMANDS)), {
    version: ['--version'],
    help: ['--help'],
    status: ['status', '--json'],
    setup: ['setup', '--json'],
    setupPreview: ['setup', '--preview', '--stdin', '--json'],
    updateMode: ['update-mode', '--json'],
    noQuota: ['no-quota', '--json']
  })
})

test('every way a command can fail becomes a typed failure', async () => {
  const cases: { reply: Parameters<FakeSystem['on']>[2]; code: string; exitCode?: number }[] = [
    { reply: ok('not json at all'), code: 'invalid_json' },
    { reply: exit(1, 'synthetic: something went wrong'), code: 'exit_nonzero', exitCode: 1 },
    { reply: exit(2, 'synthetic: config.json is not valid'), code: 'config_error', exitCode: 2 },
    { reply: { code: null, timedOut: true }, code: 'timeout' },
    { reply: { code: null, cancelled: true }, code: 'cancelled' },
    { reply: { code: null, truncated: true, stdout: '{"agents":[' }, code: 'too_large' },
    { reply: { code: null, error: 'spawn EACCES' }, code: 'spawn_failed' }
  ]
  for (const item of cases) {
    const { fake, compass } = setup()
    fake.on('cli', 'status --json', item.reply)
    const answer = await compass.overview()
    assert.equal(answer.ok, false, item.code)
    if (answer.ok) continue
    assert.equal(answer.error.code, item.code)
    if (item.exitCode !== undefined) assert.equal(answer.error.exitCode, item.exitCode)
    assert.ok(answer.error.message.length > 0)
    if (item.code !== 'invalid_json') assert.equal(answer.error.command, 'orcacompass status --json')
  }
})

test('a status that is JSON but not a document is refused, not guessed', async () => {
  for (const body of ['[]', '"text"', '12', 'null']) {
    const { fake, compass } = setup()
    fake.on('cli', 'status --json', ok(body))
    const answer = await compass.overview()
    assert.equal(answer.ok, false, body)
    if (!answer.ok) assert.equal(answer.error.code, 'invalid_json')
  }
})

test('error text from the CLI is redacted and bounded', async () => {
  const { fake, compass } = setup()
  const noisy = [`synthetic: cannot read ${join(fake.home, 'synthetic-config', 'config.json')}`, 'contact person@example.com', 'x'.repeat(2000)].join('\n')
  fake.on('cli', 'status --json', exit(2, noisy))
  const answer = await compass.overview()
  assert.equal(answer.ok, false)
  if (answer.ok) return
  assert.ok(!answer.error.message.includes(fake.home))
  assert.ok(answer.error.message.includes('~'))
  assert.ok(answer.error.message.includes('<email>'))
  assert.ok(!answer.error.message.includes('person@example.com'))
  assert.ok(answer.error.message.length <= 401)
})

test('without the CLI every request says so and starts nothing', async () => {
  const { fake, compass } = setup({ cliVersion: null })
  const { draft } = { draft: { agents: {}, pins: { light: null, daily: null, advanced: null, frontier: null }, banModels: [], preferRiskLimit: 90, updateMode: 'notify', noQuota: false } }
  const answers = [
    await compass.overview(),
    await compass.settings(),
    await compass.checkForUpdates(),
    await compass.routePreview({ tier: 'daily' }),
    await compass.previewSettings(draft),
    await compass.raw(READ_COMMANDS.status)
  ]
  for (const answer of answers) {
    assert.equal(answer.ok, false)
    if (!answer.ok) assert.equal(answer.error.code, 'not_installed')
  }
  const capabilities = await compass.capabilities()
  assert.equal(capabilities.cliVersion, null)
  assert.equal(capabilities.status, false)
  assert.equal((await compass.updatePreference()).configuredMode, null)
  assert.deepEqual(fake.calls, [])
})

test('capabilities come from the installed release’s own help, read once', async () => {
  const { fake, compass } = setup()
  const first = await compass.capabilities()
  const expected: Capabilities = {
    cliVersion: '1.2.3',
    status: true,
    setupJson: true,
    setupPreview: true,
    setupApply: true,
    updateCheck: true,
    updateMode: true,
    noQuota: true,
    routeDryRun: true,
    routeNeeds: true,
    skillOnlyInstall: true,
    ranking: true,
    history: false
  }
  assert.deepEqual(first, expected)
  await compass.capabilities()
  assert.deepEqual(fake.lines(), ['cli --help'])
  compass.forget()
  await compass.capabilities()
  assert.deepEqual(fake.lines(), ['cli --help', 'cli --help'])
})

test('help that could not be read is not remembered', async () => {
  const { fake, compass } = setup()
  fake.on('cli', '--help', exit(1, 'synthetic: busy'))
  assert.equal((await compass.capabilities()).status, false)
  fake.on('cli', '--help', (call) => ok(call.line === 'cli --help' ? '  status [--json]\n' : ''))
  const second = await compass.capabilities()
  assert.equal(second.status, true)
  assert.equal(second.setupJson, false)
})

test('a command the installed release does not list is reported as unsupported, and not run', async () => {
  const { fake, compass } = setup()
  withSettings(fake)
  fake.help.omit = ['status', 'setupJson', 'setupPreview', 'setupApply', 'updateCheck', 'updateMode', 'noQuota', 'route', 'routeNeeds', 'install', 'ranking']
  const capabilities = await compass.capabilities()
  for (const [key, value] of Object.entries(capabilities)) if (key !== 'cliVersion') assert.equal(value, false, key)
  const draft: SettingsDraft = { agents: {}, pins: { light: null, daily: null, advanced: null, frontier: null }, banModels: [], preferRiskLimit: 90, updateMode: 'notify', noQuota: false }
  for (const answer of [await compass.overview(), await compass.settings(), await compass.checkForUpdates(), await compass.routePreview({ tier: 'daily' }), await compass.ranking('coding'), await compass.saveSettings(draft, 'absent')]) {
    assert.equal(answer.ok, false)
    if (!answer.ok) assert.equal(answer.error.code, 'unsupported')
  }
  assert.equal((await compass.updatePreference()).configuredMode, null)
  assert.deepEqual(fake.lines(), ['cli --help'])
})

test('partly supported releases keep what works and name what does not', async () => {
  const { fake, compass } = setup()
  withSettings(fake)
  fake.help.omit = ['routeNeeds', 'setupApply', 'setupPreview', 'updateMode', 'noQuota']
  fake.when((call) => call.tool === 'cli' && call.args[0] === 'route', json(sampleRoute()))
  assert.ok((await compass.routePreview({ tier: 'light' })).ok)
  const custom = await compass.routePreview({ needs: { coding: 'mid', agentic: 'low', reasoning: 'low' } })
  assert.equal(custom.ok, false)
  if (!custom.ok) assert.equal(custom.error.code, 'unsupported')
  const settings = await compass.settings()
  assert.ok(settings.ok)
  assert.deepEqual(settings.value.unsupported, ['Update checks', 'Accounts without quota data', 'Saving from this panel'])
  assert.equal(settings.value.values.updateMode, null)
  assert.equal(settings.value.values.noQuota, null)
  // Without the CLI's preview the diff is still shown, from the panel's own comparison.
  const preview = await compass.previewSettings({ ...cloneValues(settings.value.values), preferRiskLimit: 75 })
  assert.ok(preview.ok)
  assert.equal(preview.value.tiers, null)
  assert.equal(preview.value.changes.length, 1)
  assert.ok(!fake.lines().some((line) => /--need|--apply|--preview|update-mode|no-quota/.test(line)))
})

test('unknown quota stays unknown from the CLI to the view, and zero stays zero', async () => {
  const { fake, compass } = setup()
  fake.on('cli', 'status --json', json(sampleStatus()))
  const answer = await compass.overview()
  assert.ok(answer.ok)
  const [zero, unknown, silent] = answer.value.agents
  assert.equal(zero!.usage!.pools[0]!.reported, 0)
  assert.equal(zero!.usage!.pools[0]!.remaining, 100)
  assert.equal(unknown!.usage!.pools[0]!.reported, null)
  assert.equal(unknown!.usage!.pools[0]!.remaining, null)
  assert.equal(unknown!.usage!.pools[0]!.effective, null)
  assert.equal(silent!.usage, null)
  assert.equal(silent!.models, null)
  // The saved mode is reported, not the off switch this process ran with.
  assert.equal(answer.value.update.configuredMode, 'notify')
  assert.equal(answer.value.update.latest, '1.2.3')
  assert.equal(answer.value.update.source, 'last-recorded')
  assert.equal(compass.automaticOn(), false)
  assert.equal(answer.value.fetchedAt, fake.clock.now)
})

test('a status with fields missing or of the wrong type yields nulls, not a throw', async () => {
  const { fake, compass } = setup()
  fake.on('cli', 'status --json', json({ agents: [{ agent: 'example-agent', usage: { pools: [{ reported: '12' }, 'x', null] } }, { noAgent: true }, 7], tiers: 'none', reservations: [{ state: 'active' }], update: 5 }))
  const answer = await compass.overview()
  assert.ok(answer.ok)
  assert.equal(answer.value.agents.length, 1)
  assert.equal(answer.value.agents[0]!.usage!.pools.length, 1)
  assert.equal(answer.value.agents[0]!.usage!.pools[0]!.reported, null)
  assert.deepEqual(answer.value.tiers, [])
  assert.deepEqual(answer.value.reservations, [])
  assert.equal(answer.value.banned, null)
  assert.equal(answer.value.update.latest, null)
  assert.equal(answer.value.update.source, 'none')
})

test('a lookup that fails keeps the last recorded release and says nothing new', async () => {
  const { fake, compass } = setup()
  fake.on('cli', 'status --json', json(sampleStatus()))
  assert.ok((await compass.overview()).ok)
  fake.on('cli', 'update --check --json', exit(1, 'synthetic: the registry could not be reached'))
  const failed = await compass.checkForUpdates()
  assert.equal(failed.ok, false)
  if (!failed.ok) assert.equal(failed.error.code, 'exit_nonzero')
  const kept = await compass.updatePreference()
  assert.equal(kept.latest, '1.2.3')
  assert.equal(kept.source, 'last-recorded')
})

test('a lookup is only called "just now" for a short while', async () => {
  const { fake, compass } = setup()
  fake.on('cli', 'update --check --json', json({ current: '1.2.3', latest: '1.3.0', available: true, checkedAt: fake.clock.now }))
  assert.ok((await compass.checkForUpdates()).ok)
  assert.equal((await compass.updatePreference()).source, 'checked-now')
  fake.clock.advance(FRESH_CHECK_MS + 1)
  const later = await compass.updatePreference()
  assert.equal(later.source, 'last-recorded')
  assert.equal(later.latest, '1.3.0')
  assert.equal(later.configuredMode, 'notify')
})

test('settings are read through the CLI and carry the config file’s fingerprint', async () => {
  const { fake, compass } = setup()
  const { configPath } = withSettings(fake)
  const first = await compass.settings()
  assert.ok(first.ok)
  assert.match(first.value.fingerprint, /^[0-9a-f]{64}$/)
  assert.equal(first.value.configLocation, join('~', 'synthetic-config', 'config.json'))
  assert.deepEqual(first.value.values.agents, { 'example-agent': true, 'sample-coder': true })
  assert.equal(first.value.values.updateMode, 'notify')
  assert.equal(first.value.values.noQuota, false)
  assert.deepEqual(first.value.unsupported, [])
  const again = await compass.settings()
  assert.ok(again.ok)
  assert.equal(again.value.fingerprint, first.value.fingerprint)

  writeFileSync(configPath, '{ "preferRiskLimit": 91 }\n')
  const changed = await compass.settings()
  assert.ok(changed.ok)
  assert.notEqual(changed.value.fingerprint, first.value.fingerprint)
})

test('the settings file’s fingerprint is read without starting OrcaCompass again', async () => {
  const { fake, compass } = setup()
  const { configPath } = withSettings(fake)
  // Asked before any settings were read: OrcaCompass says once where the file is.
  const first = await compass.settingsMark()
  assert.match(first.mark!, /^[0-9a-f]{64}$/)
  const started = fake.lines().length
  assert.deepEqual(await compass.settingsMark(), first)
  assert.equal(fake.lines().length, started, 'a later look starts no process')
  const read = await compass.settings()
  assert.ok(read.ok)
  assert.equal(read.value.fingerprint, first.mark)

  // A change that lands while OrcaCompass is still answering is not mistaken for what was read:
  // the snapshot keeps the fingerprint from before, so the next look differs and reads again.
  fake.on('cli', 'update-mode --json', () => {
    writeFileSync(configPath, '{ "preferRiskLimit": 55 }\n')
    return json({ configPath, mode: 'notify', source: 'config', configured: 'notify', modes: ['notify', 'off'] })
  })
  const during = await compass.settings()
  assert.ok(during.ok)
  assert.equal(during.value.fingerprint, first.mark)
  assert.notEqual((await compass.settingsMark()).mark, during.value.fingerprint)
  fake.on('cli', 'update-mode --json', () => json({ configPath, mode: 'notify', source: 'config', configured: 'notify', modes: ['notify', 'off'] }))
  const settled = await compass.settings()
  assert.ok(settled.ok)
  assert.equal(settled.value.fingerprint, (await compass.settingsMark()).mark)

  // A change made by anyone shows as a different fingerprint, again without a process.
  const before = fake.lines().length
  writeFileSync(configPath, '{ "preferRiskLimit": 91 }\n')
  const changed = await compass.settingsMark()
  assert.notEqual(changed.mark, settled.value.fingerprint)
  assert.equal(fake.lines().length, before)
  assert.ok(!fake.lines().some((line) => MUTATING.test(line)))
})

test('a config file that does not exist yet has its own fingerprint', async () => {
  const { fake, compass } = setup()
  const missing = join(fake.home, 'synthetic-config', 'absent.json')
  fake.on('cli', 'setup --json', json({ ...sampleSetup(missing), configExists: false }))
  fake.on('cli', 'no-quota --json', json({ allowNoQuotaAgents: false }))
  const before = await draftOf(compass)
  assert.equal(before.fingerprint, 'absent')
  mkdirSync(dirname(missing), { recursive: true })
  writeFileSync(missing, '{}\n')
  const answer = await compass.saveSettings({ ...before.draft, preferRiskLimit: 80 }, before.fingerprint)
  assert.equal(answer.ok, false)
  if (!answer.ok) assert.equal(answer.error.code, 'changed_externally')
})

test('a save is refused when the config changed outside the panel, and nothing is applied', async () => {
  const { fake, compass } = setup()
  const { configPath } = withSettings(fake)
  const { draft, fingerprint } = await draftOf(compass)
  const outside = '{\n  "preferRiskLimit": 50,\n  "futureKey": { "keep": true }\n}\n'
  writeFileSync(configPath, outside)
  fake.clearCalls()
  const answer = await compass.saveSettings({ ...draft, preferRiskLimit: 80, updateMode: 'off', noQuota: true }, fingerprint)
  assert.equal(answer.ok, false)
  if (!answer.ok) assert.equal(answer.error.code, 'changed_externally')
  assert.ok(!fake.lines().some((line) => MUTATING.test(line)), fake.lines().join(' | '))
  assert.equal(readFileSync(configPath, 'utf8'), outside)
})

test('a save sends only the changed keys through the CLI, then reads the result back', async () => {
  const { fake, compass } = setup()
  const { configPath, doc, state } = withSettings(fake)
  const before = readFileSync(configPath)
  const modified = statSync(configPath).mtimeMs
  // The synthetic CLI "saves" by changing what its next setup answer reports.
  fake.on('cli', 'setup --apply --stdin --json', (call) => {
    const patch = JSON.parse(call.input ?? '{}') as { preferRiskLimit?: number; agents?: { disable?: string[] }; banModels?: { add?: string[] }; pins?: Record<string, unknown> }
    if (patch.preferRiskLimit !== undefined) doc.config.preferRiskLimit = patch.preferRiskLimit
    for (const id of patch.agents?.disable ?? []) doc.agents.find((row) => row.agent === id)!.chosen = false
    doc.config.banModels.push(...(patch.banModels?.add ?? []))
    Object.assign(doc.config.pins, patch.pins ?? {})
    return json({ ok: true })
  })
  fake.on('cli', 'update-mode off --json', () => {
    state.mode = 'off'
    return json({ configured: 'off' })
  })
  fake.on('cli', 'no-quota on --json', () => {
    state.noQuota = true
    return json({ allowNoQuotaAgents: true })
  })
  const { draft, fingerprint } = await draftOf(compass)
  fake.clearCalls()
  const wanted: SettingsDraft = {
    ...draft,
    agents: { ...draft.agents, 'sample-coder': false },
    pins: { ...draft.pins, daily: { agent: 'example-agent', model: 'sample-model-1' } },
    banModels: ['sample-family'],
    preferRiskLimit: 80,
    updateMode: 'off',
    noQuota: true
  }
  const answer = await compass.saveSettings(wanted, fingerprint)
  assert.ok(answer.ok)

  const apply = fake.calls.filter((call) => call.line === 'cli setup --apply --stdin --json')
  assert.equal(apply.length, 1)
  assert.deepEqual(JSON.parse(apply[0]!.input!), {
    agents: { disable: ['sample-coder'] },
    pins: { daily: { agent: 'example-agent', model: 'sample-model-1' } },
    banModels: { add: ['sample-family'] },
    preferRiskLimit: 80
  })
  const order = fake.lines().filter((line) => MUTATING.test(line) || line === 'cli setup --json')
  assert.deepEqual(order, ['cli setup --json', 'cli setup --apply --stdin --json', 'cli update-mode off --json', 'cli no-quota on --json', 'cli setup --json'])
  assert.deepEqual(answer.value.notes, ['Routing preferences saved.', 'Update checks set to off.', 'Accounts without quota data: on.'])
  assert.equal(answer.value.snapshot.values.preferRiskLimit, 80)
  assert.equal(answer.value.snapshot.values.agents['sample-coder'], false)
  assert.equal(answer.value.snapshot.values.updateMode, 'off')
  assert.equal(answer.value.snapshot.values.noQuota, true)
  for (const call of fake.calls) assert.equal(call.env.ORCACOMPASS_UPDATE, 'off', call.line)

  // The plugin itself never writes the config file, so keys it does not know cannot be lost by it.
  assert.ok(readFileSync(configPath).equals(before))
  assert.equal(statSync(configPath).mtimeMs, modified)
  assert.ok(readFileSync(configPath, 'utf8').includes('"futureKey"'))
})

test('a save changes only what differs: no patch, mode or switch command for equal values', async () => {
  const { fake, compass } = setup()
  const { state } = withSettings(fake)
  fake.on('cli', 'update-mode off --json', () => {
    state.mode = 'off'
    return json({ configured: 'off' })
  })
  const { draft, fingerprint } = await draftOf(compass)
  fake.clearCalls()
  const same = await compass.saveSettings(draft, fingerprint)
  assert.ok(same.ok)
  assert.deepEqual(same.value.notes, [])
  assert.ok(!fake.lines().some((line) => MUTATING.test(line)))

  fake.clearCalls()
  const modeOnly = await compass.saveSettings({ ...draft, updateMode: 'off' }, fingerprint)
  assert.ok(modeOnly.ok)
  assert.deepEqual(fake.lines().filter((line) => MUTATING.test(line)), ['cli update-mode off --json'])
  assert.deepEqual(modeOnly.value.notes, ['Update checks set to off.'])
})

test('a save the CLI did not take is reported as not saved, from what it reports afterwards', async () => {
  const { fake, compass } = setup()
  withSettings(fake)
  fake.on('cli', 'setup --apply --stdin --json', json({ ok: true }))
  fake.on('cli', 'no-quota on --json', exit(1, 'synthetic: refused'))
  const { draft, fingerprint } = await draftOf(compass)
  const answer = await compass.saveSettings({ ...draft, preferRiskLimit: 80, noQuota: true }, fingerprint)
  assert.ok(answer.ok)
  assert.equal(answer.value.snapshot.values.preferRiskLimit, 90)
  assert.ok(answer.value.notes.some((note) => note.startsWith('The rule for unknown usage was not changed: synthetic: refused')))
  assert.ok(answer.value.notes.some((note) => note.startsWith('Not saved as requested: Usage limit for favorites, Accounts without quota data.')))
})

test('a failed apply stops the save before any other change', async () => {
  const { fake, compass } = setup()
  withSettings(fake)
  fake.on('cli', 'setup --apply --stdin --json', exit(2, 'synthetic: the patch is not valid'))
  const { draft, fingerprint } = await draftOf(compass)
  fake.clearCalls()
  const answer = await compass.saveSettings({ ...draft, preferRiskLimit: 80, updateMode: 'off', noQuota: true }, fingerprint)
  assert.equal(answer.ok, false)
  if (!answer.ok) assert.equal(answer.error.code, 'config_error')
  assert.deepEqual(fake.lines().filter((line) => MUTATING.test(line)), ['cli setup --apply --stdin --json'])
})

test('a draft that does not validate is refused before any command', async () => {
  const { fake, compass } = setup()
  withSettings(fake)
  const { draft, fingerprint } = await draftOf(compass)
  fake.clearCalls()
  const bad: SettingsDraft[] = [
    { ...draft, banModels: ['sample-family; echo x'] },
    { ...draft, banModels: ['two words'] },
    { ...draft, preferRiskLimit: -1 },
    { ...draft, preferRiskLimit: Number.NaN },
    { ...draft, updateMode: 'always' }
  ]
  for (const item of bad) {
    for (const answer of [await compass.previewSettings(item), await compass.saveSettings(item, fingerprint)]) {
      assert.equal(answer.ok, false)
      if (!answer.ok) assert.equal(answer.error.code, 'invalid_input')
    }
  }
  assert.deepEqual(fake.calls, [])
})

test('a settings preview is read-only: the CLI’s own preview of the patch, never an apply', async () => {
  const { fake, compass } = setup()
  const { configPath } = withSettings(fake)
  const before = readFileSync(configPath)
  fake.on(
    'cli',
    'setup --preview --stdin --json',
    json({ tiers: { daily: { status: 'ok', pick: { agent: 'sample-coder', model: 'sample-model-2' }, options: [] } }, warnings: [`synthetic warning about ${configPath}`, 7] })
  )
  const { draft } = await draftOf(compass)
  fake.clearCalls()
  const unchanged = await compass.previewSettings(draft)
  assert.ok(unchanged.ok)
  assert.deepEqual(unchanged.value, { changes: [], tiers: null, warnings: [] })
  assert.ok(!fake.lines().includes('cli setup --preview --stdin --json'))

  fake.clearCalls()
  const preview = await compass.previewSettings({ ...draft, agents: { ...draft.agents, 'example-agent': false }, noQuota: true })
  assert.ok(preview.ok)
  const sent = fake.calls.filter((call) => call.line === 'cli setup --preview --stdin --json')
  assert.equal(sent.length, 1)
  assert.deepEqual(JSON.parse(sent[0]!.input!), { agents: { disable: ['example-agent'] } })
  assert.deepEqual(
    preview.value.changes.map((change) => [change.label, change.billing]),
    [
      ['Agent example-agent', false],
      ['Accounts without quota data', true]
    ]
  )
  assert.equal(preview.value.tiers?.[0]?.pick?.agent, 'sample-coder')
  assert.deepEqual(preview.value.warnings, [`synthetic warning about ${join('~', 'synthetic-config', 'config.json')}`])
  assert.ok(!fake.lines().some((line) => MUTATING.test(line)))
  assert.ok(readFileSync(configPath).equals(before))
})

test('repeating a preview never launches or reserves: every route command is a dry run', async () => {
  const { fake, compass } = setup()
  let asked = 0
  fake.when(
    (call) => call.tool === 'cli' && call.args[0] === 'route',
    () => json(sampleRoute(++asked === 3 ? { reservation: { id: 'sample-reservation-9' } } : {}))
  )
  const flags: boolean[] = []
  for (let round = 0; round < 6; round++) {
    const answer = await compass.routePreview(round % 2 ? { tier: 'daily', demand: 'high' } : { needs: { coding: 'high', agentic: 'mid', reasoning: 'low' } })
    assert.ok(answer.ok)
    assert.equal(answer.value.preview, true)
    assert.equal(answer.value.pick?.model, 'sample-model-1')
    assert.equal(answer.value.previewedAt, fake.clock.now)
    flags.push(answer.value.unexpectedReservation)
  }
  // A reservation in a dry run's answer is surfaced as a fault, never hidden.
  assert.deepEqual(flags, [false, false, true, false, false, false])
  const routes = fake.calls.filter((call) => call.args[0] === 'route')
  assert.equal(routes.length, 6)
  for (const call of routes) {
    assert.deepEqual(call.args.slice(-2), ['--dry-run', '--json'], call.line)
    assert.ok(!call.args.includes('--launch') && !call.args.includes('--reserve'), call.line)
  }
  assert.deepEqual(fake.lines().filter((line) => line !== 'cli --help' && !line.startsWith('cli route ')), [])
  assert.deepEqual(fake.unscripted, [])
})

test('a preview names what was asked, in words', async () => {
  const { fake, compass } = setup()
  fake.when((call) => call.tool === 'cli' && call.args[0] === 'route', json(sampleRoute({ status: 'decide', route: null, options: { wait: { reason: 'synthetic: resets soon' }, use: [{ agent: 'sample-coder', model: 'sample-model-2', reason: 'synthetic' }] } })))
  const tier = await compass.routePreview({ tier: 'frontier', demand: 'top' })
  assert.ok(tier.ok)
  assert.equal(tier.value.requested, 'frontier, demand top')
  assert.equal(tier.value.pick, null)
  assert.equal(tier.value.status, 'decide')
  assert.deepEqual(tier.value.options, [
    { kind: 'wait', text: 'synthetic: resets soon' },
    { kind: 'use', text: 'sample-coder · sample-model-2 · synthetic' }
  ])
  const needs = await compass.routePreview({ needs: { coding: 'top', agentic: 'min', reasoning: 'mid' } })
  assert.ok(needs.ok)
  assert.equal(needs.value.requested, 'coding top, agentic min, reasoning mid')
  assert.deepEqual(fake.calls.at(-1)!.args, ['route', '--need', 'coding=top,agentic=min,reasoning=mid', '--dry-run', '--json'])
})

test('priority uses first bucket appearances, never the selected route’s own windows or local scores', async () => {
  const { fake, compass } = setup()
  fake.on('cli', 'status --json', json(sampleStatus()))
  fake.on('cli', 'route --tier daily --dry-run --json', json({
    quota: { buckets: [{ agent: 'other' }] },
    buckets: [{ agent: 'sample-coder', score: -8 }, null, { agent: 9 }, { agent: 'example-agent', score: 99 }, { agent: 'sample-coder' }]
  }))
  const result = await compass.overview()
  assert.ok(result.ok)
  assert.deepEqual(result.value.priority, ['sample-coder', 'example-agent'])
  for (const call of fake.calls.filter((item) => /cli (status|route)/.test(item.line))) {
    assert.equal(call.env.ORCACOMPASS_UPDATE, 'off')
    assert.match(call.env.NODE_OPTIONS!, /globalThis.fetch=undefined/)
  }
  assert.deepEqual(fake.unscripted, [])
})

test('a failed priority dry run leaves the status usable', async () => {
  const { fake, compass } = setup()
  fake.on('cli', 'status --json', json(sampleStatus()))
  fake.on('cli', 'route --tier daily --dry-run --json', exit(1))
  const result = await compass.overview()
  assert.ok(result.ok)
  assert.deepEqual(result.value.priority, [])
  assert.equal(result.value.agents.length, 3)
})

test('the ranking is one fixed command per axis, and anything else is refused before the CLI runs', async () => {
  for (const axis of AXES) assert.deepEqual(rankingArgs(axis), ['ranking', '--axis', axis, '--json'])
  for (const bad of ['overall', 'coding --json; rm', '', null, undefined, 3, ['coding']]) assert.equal(rankingArgs(bad), null)

  const { fake, compass } = setup()
  fake.when((call) => call.tool === 'cli' && call.args[0] === 'ranking', json(sampleRanking()))
  const refused = await compass.ranking('coding; echo')
  assert.equal(refused.ok, false)
  assert.equal(!refused.ok && refused.error.code, 'invalid_input')
  assert.equal(fake.calls.filter((call) => call.args[0] === 'ranking').length, 0)

  const answer = await compass.ranking('agentic')
  assert.ok(answer.ok)
  const call = fake.calls.find((item) => item.args[0] === 'ranking')!
  assert.deepEqual(call.args, ['ranking', '--axis', 'agentic', '--json'])
  // Like every read, it cannot start a release lookup or fetch evidence from the panel.
  assert.equal(call.env?.ORCACOMPASS_UPDATE, 'off')
  assert.match(String(call.env?.NODE_OPTIONS), /fetch=undefined/)
  if (!answer.ok) return
  assert.equal(answer.value.axis, 'agentic')
  // The order is the CLI's, kept as given.
  assert.deepEqual(answer.value.models.map((model) => model.id), ['sample-model-9', 'sample-model-1', 'sample-model-x'])
  assert.deepEqual(answer.value.models[0]!.axes.agentic, { score: 84, band: 'frontier', label: 'measured', benchmarks: 3 })
  assert.equal(answer.value.models[2]!.axes.coding.score, null)
  assert.deepEqual(answer.value.source, { label: 'Sample Benchmarks', license: 'CC BY 4.0', dataDate: Date.parse('2025-12-31T00:00:00.000Z') })
})

test('a release without a ranking, or one that answers nonsense, is a typed failure', async () => {
  const old = setup()
  old.fake.when((call) => call.tool === 'cli' && call.args[0] === '--help', ok(helpText(['ranking'])))
  assert.equal((await old.compass.capabilities()).ranking, false)
  const unsupported = await old.compass.ranking('coding')
  assert.equal(!unsupported.ok && unsupported.error.code, 'unsupported')
  assert.equal(old.fake.calls.filter((call) => call.args[0] === 'ranking').length, 0)

  const odd = setup()
  odd.fake.when((call) => call.tool === 'cli' && call.args[0] === 'ranking', json({ models: 'none' }))
  const answer = await odd.compass.ranking('coding')
  assert.equal(!answer.ok && answer.error.code, 'invalid_json')
})
