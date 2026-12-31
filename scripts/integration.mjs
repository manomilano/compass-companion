// Optional end-to-end run against the real OrcaCompass CLI in a throwaway profile.
//
//   node scripts/integration.mjs [--keep]
//
// Everything it installs or writes goes under one temporary folder: its own home, npm prefix,
// npm cache, OrcaCompass config and a sample project. The search path it uses holds only that
// prefix, Node.js and the system folders, so the OrcaCompass you really use is never run or
// changed. It downloads OrcaCompass and the Skill installer from the npm registry.
//
// It drives the same worker modules the panel uses (no Orca needed) and prints one line per
// check. Nothing it prints or keeps contains a real profile.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { Compass } from '../src/worker/compass.ts'
import { findOnPath } from '../src/worker/discover.ts'
import { createRunner } from '../src/worker/exec.ts'
import { Operations } from '../src/worker/ops.ts'
import { createRedactor } from '../src/worker/redact.ts'
import { InstallReader } from '../src/worker/state.ts'

const keep = process.argv.includes('--keep')
const windows = process.platform === 'win32'
const AGENT = 'claude-code'

const profile = mkdtempSync(join(tmpdir(), 'compass-companion-it-'))
const home = join(profile, 'home')
const prefix = join(profile, 'npm-global')
const project = join(profile, 'sample-project')
const compassHome = join(profile, 'orcacompass')
for (const dir of [home, prefix, project, compassHome]) mkdirSync(dir, { recursive: true })

const nodeDir = dirname(process.execPath)
const systemDirs = windows
  ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'), process.env.SystemRoot ?? 'C:\\Windows']
  : ['/usr/local/bin', '/usr/bin', '/bin']
const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (/^(path|npm_config_.*|orcacompass_.*|claude_config_dir|codex_home|grok_home|xdg_.*)$/i.test(key)) delete env[key]
}
Object.assign(env, {
  PATH: [windows ? prefix : join(prefix, 'bin'), nodeDir, ...systemDirs].join(delimiter),
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  ORCACOMPASS_HOME: compassHome,
  npm_config_prefix: prefix,
  npm_config_cache: join(profile, 'npm-cache'),
  npm_config_update_notifier: 'false',
  npm_config_fund: 'false',
  npm_config_audit: 'false'
})

const realRun = createRunner(process.platform)
/** Every process the worker modules start, in order, for the report. */
const commands = []
const sys = {
  platform: process.platform,
  env,
  home,
  now: () => Date.now(),
  run: (file, args, options) => {
    commands.push([file, ...args].join(' '))
    return realRun(file, args, options)
  }
}

const redactHome = createRedactor(home)
const tidy = (text) => redactHome(String(text)).split(profile).join('<profile>')
const workspace = { info: { key: 'integration-workspace', name: 'sample-project', location: 'local', note: null }, path: project }
const compass = new Compass(sys, redactHome)
const reader = new InstallReader(sys, compass, redactHome, '0.0.0-integration')
const operations = new Operations(sys, compass, reader, redactHome, async () => workspace)

let failures = 0
function check(name, ok, detail = '') {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${tidy(detail)}` : ''}`)
}
function section(title) {
  console.log(`\n== ${title}`)
}
function mark() {
  return commands.length
}
function since(index) {
  return commands.slice(index)
}
function hashDir(dir) {
  const hash = createHash('sha256')
  const walk = (current, relative) => {
    for (const name of readdirSync(current).sort()) {
      const full = join(current, name)
      const stats = statSync(full)
      if (stats.isDirectory()) walk(full, `${relative}${name}/`)
      else hash.update(`${relative}${name}\0`).update(readFileSync(full))
    }
  }
  walk(dir, '')
  return hash.digest('hex')
}
async function runPlan(request, label) {
  const plan = await operations.createPlan({ workspaceKey: workspace.info.key, cli: false, copies: [], install: null, ...request })
  if (!plan.ok) {
    check(`${label}: plan`, false, plan.error.message)
    return null
  }
  console.log(plan.value.steps.map((step) => `      plan: ${step.title} [${step.scope}] -> ${step.command}`).join('\n'))
  return finish(await operations.start(plan.value.id), label)
}
async function finish(started, label) {
  if (!started.ok) {
    check(`${label}: start`, false, started.error.message)
    return null
  }
  let revision = -1
  let current = started.value
  while (current.status === 'running') {
    const answer = await operations.wait(current.id, revision, 20_000)
    if (!answer.ok) {
      check(`${label}: wait`, false, answer.error.message)
      return null
    }
    revision = answer.value.revision
    current = answer.value.operation
  }
  for (const result of current.results) console.log(`      ${result.stepId}: ${result.outcome}${result.detail ? ` (${tidy(result.detail)})` : ''}`)
  return current
}
const allVerified = (operation) => operation !== null && operation.results.length > 0 && operation.results.every((result) => result.outcome === 'verified')
const globalCopies = (state) => state.skills.filter((copy) => copy.scope === 'global')
const projectCopies = (state) => state.skills.filter((copy) => copy.scope === 'project')
const copyFor = (copies) => copies.find((copy) => copy.agents?.some((agent) => agent.id === AGENT))

async function main() {
  console.log('Compass Companion integration run in a throwaway profile (<profile>).')
  if (!home.startsWith(profile) || findOnPath('orcacompass', sys).length) {
    throw new Error('The isolated profile already resolves an OrcaCompass CLI; refusing to continue.')
  }

  section('Clean profile')
  let at = mark()
  let snapshot = await reader.read(workspace)
  check('CLI reported as not installed', snapshot.state.cli.status === 'missing', snapshot.state.cli.statusText)
  check('no Skill copy found', snapshot.state.skills.length === 0)
  check('Node.js and npm found', snapshot.state.prerequisites.every((item) => item.ok))
  check('reading the state ran no installer and no registry lookup', since(at).every((line) => !/\b(install|add|update|npx)\b/.test(line.replace(/^\S+/, ''))), since(at).length ? `${since(at).length} read-only commands` : 'no commands')
  const overviewBefore = await compass.overview()
  check('overview explains the missing CLI instead of failing', !overviewBefore.ok && overviewBefore.error.code === 'not_installed')

  section('First install: CLI and one global Skill')
  const installed = await runPlan({ cli: true, install: { scope: 'global', agentIds: [AGENT] } }, 'install')
  check('every step verified by re-reading the state', allVerified(installed))
  snapshot = await reader.read(workspace)
  const version = snapshot.state.cli.reportedVersion
  check('CLI now reports a version', typeof version === 'string', version ?? 'none')
  check('CLI lives in the temporary prefix only', snapshot.state.cli.installs.length === 1 && snapshot.candidates[0]?.file.startsWith(profile))
  check('global Skill copy is current for the agent', copyFor(globalCopies(snapshot.state))?.status === 'current')

  section('Settings through the CLI')
  const configPath = join(compassHome, 'config.json')
  writeFileSync(configPath, `${JSON.stringify({ sampleUnknownKey: { keep: true, list: [1, 2, 3] } }, null, 2)}\n`)
  let settings = await compass.settings()
  check('settings read', settings.ok, settings.ok ? '' : settings.error.message)
  if (settings.ok) {
    const draft = { ...structuredClone(settings.value.values), banModels: [...settings.value.values.banModels, 'sample-family'], preferRiskLimit: 80 }
    const before = readFileSync(configPath, 'utf8')
    const preview = await compass.previewSettings(draft)
    check('preview lists both changes', preview.ok && preview.value.changes.length === 2, preview.ok ? preview.value.changes.map((change) => change.label).join(', ') : preview.error.message)
    check('preview wrote nothing', readFileSync(configPath, 'utf8') === before)
    const saved = await compass.saveSettings(draft, settings.value.fingerprint)
    check('save applied', saved.ok, saved.ok ? saved.value.notes.join(' ') : saved.error.message)
    const after = JSON.parse(readFileSync(configPath, 'utf8'))
    check('saved values are in the config', after.preferRiskLimit === 80 && Array.isArray(after.banModels) && after.banModels.includes('sample-family'))
    check('unfamiliar key preserved', JSON.stringify(after.sampleUnknownKey) === JSON.stringify({ keep: true, list: [1, 2, 3] }))

    settings = await compass.settings()
    if (settings.ok) {
      // Someone edits the file by hand after the draft was started.
      writeFileSync(configPath, `${JSON.stringify({ ...after, preferRiskLimit: 70 }, null, 2)}\n`)
      const edited = readFileSync(configPath, 'utf8')
      const refused = await compass.saveSettings({ ...structuredClone(settings.value.values), preferRiskLimit: 60 }, settings.value.fingerprint)
      check('external change detected, save refused', !refused.ok && refused.error.code === 'changed_externally')
      check('refused save left the file alone', readFileSync(configPath, 'utf8') === edited)
    }
    const invalid = await compass.saveSettings({ ...structuredClone(draft), preferRiskLimit: -5 }, 'anything')
    check('invalid draft rejected before any command', !invalid.ok && invalid.error.code === 'invalid_input')
  }

  section('Routing previews')
  const ledger = join(compassHome, 'cache', 'reservations.json')
  const ledgerBefore = existsSync(ledger) ? readFileSync(ledger, 'utf8') : null
  at = mark()
  let flagged = false
  let answered = 0
  for (let index = 0; index < 3; index += 1) {
    const preview = await compass.routePreview({ tier: 'daily' })
    if (preview.ok) {
      answered += 1
      flagged = flagged || preview.value.unexpectedReservation
    }
  }
  const routeCommands = since(at).filter((line) => / route /.test(line))
  check('three previews answered', answered === 3)
  check('every route command was a dry run', routeCommands.length === 3 && routeCommands.every((line) => line.endsWith('--dry-run --json')))
  check('no preview reported a reservation', !flagged)
  check('reservation ledger unchanged', (existsSync(ledger) ? readFileSync(ledger, 'utf8') : null) === ledgerBefore)

  section('Recovery: a locally edited global copy')
  await reader.loadInventory(workspace)
  snapshot = await reader.read(workspace)
  let copy = copyFor(globalCopies(snapshot.state))
  const found = snapshot.found.find((item) => item.scope === 'global')
  if (!copy || !found) check('global copy listed with its agent', false)
  else {
    const skillFile = join(found.realDir, 'SKILL.md')
    writeFileSync(skillFile, `${readFileSync(skillFile, 'utf8')}\nA local note that is not part of the release.\n`)
    snapshot = await reader.read(workspace)
    copy = copyFor(globalCopies(snapshot.state))
    check('edit detected as a local change', copy?.status === 'modified', copy?.statusText ?? '')
    const plan = await operations.createPlan({ workspaceKey: workspace.info.key, cli: false, copies: [{ key: copy.key, agentIds: [AGENT] }], install: null })
    check('repair plan warns that edits are lost', plan.ok && plan.value.steps.length === 1 && plan.value.steps[0].warnings.some((warning) => /edit/i.test(warning)))
    check('nothing ran before confirmation', (await reader.read(workspace)).state.skills.find((item) => item.key === copy.key)?.status === 'modified')
    if (plan.ok) {
      const repaired = await finish(await operations.start(plan.value.id), 'repair')
      check('repair verified', allVerified(repaired))
    }
  }

  section('A stale project copy beside a current global copy')
  snapshot = await reader.read(workspace)
  const bundled = snapshot.candidates[0]?.packageDir ? join(snapshot.candidates[0].packageDir, 'skills', 'orcacompass') : null
  const globalFound = snapshot.found.find((item) => item.scope === 'global')
  if (!bundled || !globalFound || !version) check('bundled Skill available', false)
  else {
    const stale = join(project, '.claude', 'skills', 'orcacompass')
    cpSync(bundled, stale, { recursive: true })
    const skillFile = join(stale, 'SKILL.md')
    writeFileSync(skillFile, readFileSync(skillFile, 'utf8').split(`--skill ${version}`).join('--skill 0.0.1'))
    await reader.loadInventory(workspace)
    snapshot = await reader.read(workspace)
    const staleCopy = projectCopies(snapshot.state)[0]
    check('project copy reported stale', staleCopy?.status === 'stale', `${staleCopy?.status ?? 'none'} ${staleCopy?.version ?? ''}`)
    check('global copy still current', copyFor(globalCopies(snapshot.state))?.status === 'current')
    const globalHash = hashDir(globalFound.realDir)
    if (staleCopy) {
      at = mark()
      const agentIds = staleCopy.agents?.some((agent) => agent.id === AGENT) ? [AGENT] : []
      const updated = await runPlan({ copies: [{ key: staleCopy.key, agentIds }] }, 'project update')
      check('project update verified', allVerified(updated))
      check('only the project Skill command ran', since(at).filter((line) => / install /.test(line)).length === 1 && since(at).every((line) => !/install -g/.test(line) && !/--global --yes/.test(line)))
      snapshot = await reader.read(workspace)
      check('project copy now current', projectCopies(snapshot.state).some((item) => item.status === 'current'))
      check('global copy untouched (same bytes)', hashDir(globalFound.realDir) === globalHash)
      check('CLI version untouched', snapshot.state.cli.reportedVersion === version)
    }
  }

  section('Cancel and busy')
  const again = await operations.createPlan({ workspaceKey: workspace.info.key, cli: false, copies: [], install: { scope: 'global', agentIds: [AGENT] } })
  if (!again.ok) check('second plan', false, again.error.message)
  else {
    const started = await operations.start(again.value.id)
    const second = await operations.start(again.value.id)
    check('a second start is refused while one runs', !second.ok && (second.error.code === 'busy' || second.error.code === 'stale_plan'))
    if (started.ok) operations.cancel(started.value.id)
    const cancelled = await finish(started, 'cancel')
    check('operation ends as cancelled with a per-step outcome', cancelled?.status === 'cancelled' && cancelled.results.every((result) => ['cancelled', 'skipped'].includes(result.outcome)))
    snapshot = await reader.read(workspace)
    check('state readable after a cancel', snapshot.state.cli.reportedVersion === version)
    const retry = cancelled ? operations.retryPlan(cancelled.id) : null
    check('retry offers only the unfinished step', retry?.ok === true && retry.value.steps.length === 1)
    if (retry?.ok) check('retry verified', allVerified(await finish(await operations.start(retry.value.id), 'retry')))
  }

  section('Removed copy')
  snapshot = await reader.read(workspace)
  for (const item of snapshot.found.filter((entry) => entry.scope === 'global')) {
    for (const path of new Set([...item.paths, item.realDir])) rmSync(path, { recursive: true, force: true })
  }
  await reader.loadInventory(workspace)
  snapshot = await reader.read(workspace)
  check('global copy reported gone', globalCopies(snapshot.state).length === 0)
  check('reinstall verified', allVerified(await runPlan({ install: { scope: 'global', agentIds: [AGENT] } }, 'reinstall')))

  console.log(`\n${commands.length} processes were started, all inside the throwaway profile.`)
}

try {
  await main()
} catch (error) {
  failures += 1
  console.log(`FAIL  the run stopped: ${tidy(error instanceof Error ? (error.stack ?? error.message) : String(error))}`)
} finally {
  operations.shutdown()
  if (keep) console.log(`Profile kept at ${profile}`)
  else {
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    } catch {
      console.log('The temporary profile could not be removed completely; it is in the system temp folder.')
    }
  }
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.')
process.exitCode = failures ? 1 : 0
