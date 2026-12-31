// Test-only stand-in for the machine the worker runs on. Everything is synthetic: a temporary
// home, an invented OrcaCompass package, invented agents and versions, and a scripted runner that
// records what it was asked to start. Nothing here runs a real tool, reads the real profile or
// uses the network. Not part of the built plugin.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import type { RunOptions, RunResult } from '../worker/exec.ts'
import type { System } from '../worker/system.ts'
import type { ActiveWorkspace } from '../worker/workspace.ts'

export type FakeTool = 'node' | 'npm' | 'npx' | 'cli' | 'orca' | 'other'

/** One process the code under test asked for. */
export interface FakeCall {
  tool: FakeTool
  /** Arguments after the tool (for the CLI: after its entry file). */
  args: string[]
  /** `tool args…`, for compact assertions. */
  line: string
  file: string
  /** The package the CLI call belongs to, when it could be told. */
  packageDir: string | null
  cwd: string | undefined
  input: string | undefined
  env: { NODE_OPTIONS: string | undefined; ORCACOMPASS_UPDATE: string | undefined; DISABLE_TELEMETRY: string | undefined; DO_NOT_TRACK: string | undefined }
  timeoutMs: number | undefined
}

export type FakeReply = Partial<RunResult> | ((call: FakeCall, options: RunOptions) => Partial<RunResult> | Promise<Partial<RunResult>>)

export interface InventoryRow {
  /** The Skill folder the installer reports. */
  path: string
  agents: { id: string; name: string }[]
}

export interface FakeSystemOptions {
  /** Version of the synthetic global CLI, or null for a machine without it. */
  cliVersion?: string | null
  /** Tools on the search path besides the CLI. */
  tools?: readonly ('node' | 'npm' | 'npx')[]
  nodeVersion?: string
  npmVersion?: string
}

const SKILL = 'orcacompass'
const roots: string[] = []
let exitHook = false

function write(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

function commandFile(name: string): string {
  if (process.platform !== 'win32') return name
  return name === 'node' ? 'node.exe' : `${name}.cmd`
}

/** A synthetic Skill file carrying the version stamp releases use. */
export function skillText(version: string | null, extra = ''): string {
  const stamp = version === null ? '' : ` --skill ${version}`
  return `---\nname: orcacompass\ndescription: Synthetic fixture Skill, not the released one.\n---\n\nRun \`orcacompass route --tier daily${stamp} --json\` before starting a worker.\n${extra}`
}

/** Help lines shaped like the command forms the adapter looks for. Synthetic. */
export const HELP_LINES: Record<string, string> = {
  status: '  status [--json]                       Show agents, quota and routes',
  setupJson: '  setup --json                          Print the saved preferences',
  setupPreview: '  setup --preview [--stdin] --json      Show what a patch would change',
  setupApply: '  setup --apply --stdin --json          Save a patch',
  updateCheck: '  update --check [--json]               Ask the registry for the latest release',
  updateMode: '  update-mode [notify|off] [--json]     Show or set update checks',
  noQuota: '  no-quota [on|off] [--json]            Allow accounts without quota data',
  route: '  route --tier <tier> [--dry-run] [--json]',
  routeNeeds: '  route --need coding=<l>,agentic=<l>,reasoning=<l> [--demand <d>]',
  install: '  install [--skill-only] [--global] [--yes] [--agent <id>]',
  ranking: '  ranking [--axis <coding|agentic|reasoning>] [--json]'
}

export function helpText(omit: readonly string[] = []): string {
  return ['orcacompass (synthetic fixture help)', '', 'Commands:', ...Object.entries(HELP_LINES).filter(([key]) => !omit.includes(key)).map(([, line]) => line), ''].join('\n')
}

export function ok(stdout = ''): Partial<RunResult> {
  return { code: 0, stdout }
}

export function json(value: unknown): Partial<RunResult> {
  return { code: 0, stdout: `${JSON.stringify(value)}\n` }
}

export function exit(code: number, stderr = ''): Partial<RunResult> {
  return { code, stderr }
}

/** A reply that stays running until the caller's signal aborts, like a slow installer. */
export const untilAborted: FakeReply = (_call, options) =>
  new Promise<Partial<RunResult>>((resolve) => {
    const done = () => resolve({ code: null, cancelled: true })
    if (options.signal?.aborted) done()
    else options.signal?.addEventListener('abort', done, { once: true })
  })

export interface FakeSystem {
  sys: System
  /** The temporary home folder (a real path). */
  home: string
  /** Where the synthetic global CLI lives: the shim, and the package under node_modules. */
  prefix: string
  packageDir: string
  calls: FakeCall[]
  /** Calls no script answered; a test that expects none asserts this stays empty. */
  unscripted: FakeCall[]
  inventory: { global: InventoryRow[] | null; project: Record<string, InventoryRow[] | null> }
  /** Lines of help the synthetic CLI prints; drop entries to stand in for an older release. */
  help: { omit: string[] }
  clock: { now: number; advance(ms: number): void }
  on(tool: FakeTool, args: string | readonly string[], reply: FakeReply): void
  /** A reply for every call the predicate matches, tried after exact scripts; newest first. */
  when(match: (call: FakeCall) => boolean, reply: FakeReply): void
  lines(tool?: FakeTool): string[]
  clearCalls(): void
  /** Installs (or replaces) the synthetic global CLI and its bundled Skill. */
  installCli(version: string, prefix?: string): string
  removeCli(): void
  cliVersion(): string | null
  bundledSkill(): string
  /** Writes a Skill copy under `<root>/<folder>/skills/orcacompass` and returns its real folder. */
  writeSkill(root: string, folder: string, text: string): string
  /** A fresh project folder outside the home. */
  project(name: string): string
  workspace(key: string, name: string, path: string | null, location?: 'local' | 'remote' | 'none', note?: string | null): ActiveWorkspace
  addPathDir(dir: string): void
  placeTool(dir: string, name: string): string
  cleanup(): void
}

export function createFakeSystem(options: FakeSystemOptions = {}): FakeSystem {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'compass-companion-worker-test-')))
  roots.push(root)
  if (!exitHook) {
    exitHook = true
    process.on('exit', () => {
      for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
    })
  }
  const home = join(root, 'home')
  const prefix = join(home, 'synthetic-npm-global')
  const toolsDir = join(root, 'tools')
  const packageDir = join(prefix, 'node_modules', SKILL)
  mkdirSync(home, { recursive: true })
  mkdirSync(toolsDir, { recursive: true })
  mkdirSync(prefix, { recursive: true })

  const placeTool = (dir: string, name: string) => write(join(dir, commandFile(name)), 'synthetic fixture, never executed\n')
  for (const tool of options.tools ?? ['node', 'npm', 'npx']) placeTool(toolsDir, tool)

  const installCli = (version: string, into = prefix): string => {
    const dir = join(into, 'node_modules', SKILL)
    write(join(dir, 'package.json'), JSON.stringify({ name: SKILL, version }))
    write(join(dir, 'dist', 'cli.js'), '// synthetic fixture, never executed\n')
    write(join(dir, 'skills', SKILL, 'SKILL.md'), skillText(version))
    placeTool(into, SKILL)
    return dir
  }
  const versionIn = (dir: string | null): string | null => {
    if (!dir) return null
    try {
      const data = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version?: unknown }
      return typeof data.version === 'string' ? data.version : null
    } catch {
      return null
    }
  }
  if (options.cliVersion !== null) installCli(options.cliVersion ?? '1.2.3')

  const env: Record<string, string | undefined> = { PATH: [prefix, toolsDir].join(delimiter), PATHEXT: '.EXE;.CMD' }
  const exact = new Map<string, FakeReply>()
  const predicates: { match: (call: FakeCall) => boolean; reply: FakeReply }[] = []
  const calls: FakeCall[] = []
  const unscripted: FakeCall[] = []
  const clock = {
    now: 1_800_000_000_000,
    advance(ms: number) {
      clock.now += ms
    }
  }
  const inventory: FakeSystem['inventory'] = { global: null, project: {} }
  const help = { omit: [] as string[] }

  const inventoryReply = (rows: InventoryRow[] | null | undefined, scope: 'global' | 'project'): Partial<RunResult> => {
    if (!rows) return exit(1, 'synthetic: the installer is unavailable')
    return json([
      // An unrelated Skill the reader must ignore.
      { name: 'sample-other-skill', path: join(home, '.agents', 'skills', 'sample-other-skill'), scope, agents: ['Example Agent'], agentIds: ['example-agent'] },
      ...rows.map((row) => ({ name: SKILL, path: row.path, scope, agents: row.agents.map((agent) => agent.name), agentIds: row.agents.map((agent) => agent.id) }))
    ])
  }

  const defaults = (call: FakeCall): Partial<RunResult> | null => {
    if (call.tool === 'node' && call.line === 'node --version') return ok(`v${options.nodeVersion ?? '24.1.0'}\n`)
    if (call.tool === 'npm' && call.line === 'npm --version') return ok(`${options.npmVersion ?? '11.0.0'}\n`)
    if (call.tool === 'cli' && call.line === 'cli --version') {
      const version = versionIn(call.packageDir)
      return version === null ? exit(1, 'synthetic: no package') : ok(`${version}\n`)
    }
    if (call.tool === 'cli' && call.line === 'cli --help') return ok(helpText(help.omit))
    if (call.tool === 'cli' && call.line === 'cli update-mode --json') {
      return json({ configPath: join(home, 'synthetic-config', 'config.json'), mode: 'notify', source: 'default', configured: 'notify', modes: ['notify', 'off'] })
    }
    if (call.tool === 'npx' && call.line === 'npx -y skills@1 list --global --json') return inventoryReply(inventory.global, 'global')
    if (call.tool === 'npx' && call.line === 'npx -y skills@1 list --json') return inventoryReply(call.cwd ? inventory.project[call.cwd] : null, 'project')
    return null
  }

  const run = async (file: string, args: readonly string[], runOptions: RunOptions = {}): Promise<RunResult> => {
    const name = basename(file).toLowerCase().replace(/\.(exe|cmd)$/, '')
    let tool: FakeTool = name === 'node' || name === 'npm' || name === 'npx' || name === 'orca' ? name : name === SKILL ? 'cli' : 'other'
    let rest = [...args]
    let pkg: string | null = tool === 'cli' ? join(dirname(file), 'node_modules', SKILL) : null
    if (tool === 'node' && rest[0] && /[\\/]dist[\\/]cli\.js$/.test(rest[0])) {
      tool = 'cli'
      pkg = dirname(dirname(rest[0]))
      rest = rest.slice(1)
    }
    const call: FakeCall = {
      tool,
      args: rest,
      line: [tool, ...rest].join(' '),
      file,
      packageDir: pkg,
      cwd: runOptions.cwd,
      input: runOptions.input,
      env: {
        NODE_OPTIONS: runOptions.env?.NODE_OPTIONS,
        ORCACOMPASS_UPDATE: runOptions.env?.ORCACOMPASS_UPDATE,
        DISABLE_TELEMETRY: runOptions.env?.DISABLE_TELEMETRY,
        DO_NOT_TRACK: runOptions.env?.DO_NOT_TRACK
      },
      timeoutMs: runOptions.timeoutMs
    }
    calls.push(call)
    const base: RunResult = { code: 0, stdout: '', stderr: '', timedOut: false, cancelled: false, truncated: false, error: null, durationMs: 1 }
    // The real runner answers an already-aborted signal without starting anything.
    if (runOptions.signal?.aborted) return { ...base, code: null, cancelled: true }
    const scripted = exact.get(call.line) ?? predicates.find((item) => item.match(call))?.reply
    if (scripted !== undefined) return { ...base, ...(typeof scripted === 'function' ? await scripted(call, runOptions) : scripted) }
    const fallback = defaults(call)
    if (fallback) return { ...base, ...fallback }
    unscripted.push(call)
    return { ...base, code: 1, stderr: `synthetic: no script for "${call.line}"` }
  }

  const fake: FakeSystem = {
    sys: { platform: process.platform, env, home, run, now: () => clock.now },
    home,
    prefix,
    packageDir,
    calls,
    unscripted,
    inventory,
    help,
    clock,
    on(tool, args, reply) {
      exact.set([tool, ...(typeof args === 'string' ? [args] : args)].join(' '), reply)
    },
    when(match, reply) {
      predicates.unshift({ match, reply })
    },
    lines(tool) {
      return calls.filter((call) => tool === undefined || call.tool === tool).map((call) => call.line)
    },
    clearCalls() {
      calls.length = 0
      unscripted.length = 0
    },
    installCli,
    removeCli() {
      rmSync(join(prefix, commandFile(SKILL)), { force: true })
      rmSync(packageDir, { recursive: true, force: true })
    },
    cliVersion: () => versionIn(packageDir),
    bundledSkill: () => readFileSync(join(packageDir, 'skills', SKILL, 'SKILL.md'), 'utf8'),
    writeSkill(base, folder, text) {
      const dir = join(base, folder, 'skills', SKILL)
      write(join(dir, 'SKILL.md'), text)
      return realpathSync.native(dir)
    },
    project(name) {
      const dir = join(root, 'projects', name)
      mkdirSync(dir, { recursive: true })
      return realpathSync.native(dir)
    },
    workspace(key, name, path, location = path === null ? 'remote' : 'local', note = null) {
      return { info: { key, name, location, note }, path }
    },
    addPathDir(dir) {
      env.PATH = [env.PATH, dir].join(delimiter)
    },
    placeTool,
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    }
  }
  return fake
}

const AT = 1_799_999_000_000

/** A synthetic `status --json` document: invented agents, models and numbers. */
export function sampleStatus(): Record<string, unknown> {
  return {
    evidence: { source: 'cache', fetchedAt: AT, models: 3 },
    placements: { builtAt: AT, version: '1.2.3' },
    orcaAgents: { known: true, disabled: ['quiet-agent'] },
    riskThresholds: { cautionPercent: 70, highPercent: 90 },
    agents: [
      // A real zero: the account reported that nothing is used.
      { agent: 'example-agent', installed: true, enabledInOrca: 'yes', models: 2, usage: { status: 'ok', updatedAt: AT, pools: [{ name: 'weekly', reported: 0, reserved: 0, effective: 0, remaining: 100, status: 'ok', resetsAt: AT + 86_400_000 }] } },
      // Unknown: a pool with no numbers at all.
      { agent: 'sample-coder', installed: true, enabledInOrca: 'yes', models: 1, usage: { status: 'unknown', pools: [{ name: 'weekly' }] } },
      // No usage object.
      { agent: 'quiet-agent', installed: false, enabledInOrca: 'no' }
    ],
    tiers: {
      daily: { status: 'ok', pick: { agent: 'example-agent', model: 'sample-model-1', effort: 'low', tier: 'economy', quota: { score: 61.5, prospective: 4 } }, alternatives: [{ agent: 'sample-coder', model: 'sample-model-2', blocked: false }] }
    },
    reservations: [{ id: 'sample-reservation-1', state: 'running', live: true, agent: 'example-agent', model: 'sample-model-1', effort: 'low', tier: 'economy', dispatchId: 'dsp_sample0001', createdAt: AT, startedAt: AT + 1000 }],
    banned: [],
    rejected: [],
    // The status reflects this process's off switch; the saved mode comes from update-mode.
    update: { mode: 'off', latest: '1.2.3', lastCheckAt: AT, available: false, automatic: { on: false } }
  }
}

/** A synthetic `setup --json` document for a config file at `configPath`. */
export function sampleSetup(configPath: string): { configPath: string; configExists: boolean; config: { pins: Record<string, unknown>; banModels: string[]; preferRiskLimit: number }; agents: { agent: string; chosen: boolean; installed: boolean; enabledInOrca: string; verdict: string; models: number }[]; tiers: Record<string, unknown>; families: unknown[]; defaultPreferRiskLimit: number } {
  return {
    configPath,
    configExists: true,
    config: { pins: {}, banModels: [], preferRiskLimit: 90 },
    agents: [
      { agent: 'example-agent', chosen: true, installed: true, enabledInOrca: 'yes', verdict: 'used', models: 2 },
      { agent: 'sample-coder', chosen: true, installed: true, enabledInOrca: 'yes', verdict: 'used', models: 1 }
    ],
    tiers: { daily: { options: [{ agent: 'example-agent', model: 'sample-model-1', blocked: false, usagePercent: 4 }] } },
    families: [{ family: 'sample-family', models: ['sample-model-1', 'sample-model-2'], banned: false }],
    defaultPreferRiskLimit: 90
  }
}

/** A synthetic `route … --dry-run --json` answer. */
export function sampleRoute(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'ok',
    route: { agent: 'example-agent', model: 'sample-model-1', effort: 'low' },
    tier: 'economy',
    confidence: 'high',
    quota: { score: 61.5, prospective: 4 },
    quality: { axes: { coding: { score: 60, band: 'daily' } } },
    reasons: ['synthetic reason'],
    warnings: [],
    alternatives: [{ agent: 'sample-coder', model: 'sample-model-2', blocked: false }],
    skipped: [{ agent: 'quiet-agent', reason: 'not installed' }],
    evidenceSource: 'cache',
    ...extra
  }
}

/** A synthetic `ranking --axis … --json` answer: two scored models and one without scores. */
export function sampleRanking(): Record<string, unknown> {
  const axis = (score: number, band: string) => ({ score, evidence: score, benchmarks: 3, label: 'measured', band })
  return {
    generatedAt: '2026-01-01T00:00:00.000Z',
    sources: [{ id: 'sample', label: 'Sample Benchmarks', url: 'https://benchmarks.example', license: 'CC BY 4.0', dataDate: '2025-12-31T00:00:00.000Z' }],
    models: [
      { id: 'sample-model-9', class: 'frontier', cost: { tier: 'xpremium', blended: 16 }, axes: { coding: axis(91.5, 'frontier'), agentic: axis(84, 'frontier'), reasoning: axis(93, 'frontier') }, agents: ['sample-coder'] },
      { id: 'sample-model-1', class: 'light', cost: { tier: 'economy', blended: 0.5 }, axes: { coding: axis(41, 'light'), agentic: axis(22.5, 'light'), reasoning: axis(55, 'light') }, agents: ['example-agent'] },
      { id: 'sample-model-x', class: null, cost: null, axes: { coding: { score: null, band: null, label: null }, agentic: { score: null, band: null, label: null }, reasoning: { score: null, band: null, label: null } }, agents: ['sample-coder'] }
    ]
  }
}
