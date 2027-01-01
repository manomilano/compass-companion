// The typed adapter between the panel's requests and the OrcaCompass CLI. Routing, scoring,
// quota math, preference validation and update policy all stay in the CLI: this file only picks
// one of a fixed set of command lines, runs it, and validates what comes back.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { buildPatch, describeChanges, isEmptyPatch, validateDraft, type SettingsDraft } from '../shared/settings.ts'
import {
  AXES,
  DEMANDS,
  LEVELS,
  TIERS,
  type Capabilities,
  type Axis,
  type Failure,
  type ModelRanking,
  type Overview,
  type ReservationView,
  type Result,
  type RoutePreview,
  type RoutePreviewRequest,
  type SettingsPreview,
  type SettingsSnapshot,
  type UpdateInfo
} from '../shared/types.ts'
import { CLI_NAME, cliTarget, discoverCli, type CliTarget } from './discover.ts'
import { displayCommand } from './exec.ts'
import { bucketOrder, overview, ranking, rec, routePreview, settingsSnapshot, str, tierPicks, updateInfo, bool } from './model.ts'
import { briefError } from './redact.ts'
import type { System } from './system.ts'

/** Every command line this plugin can send to OrcaCompass without a confirmation. */
export const READ_COMMANDS = {
  version: ['--version'],
  help: ['--help'],
  status: ['status', '--json'],
  setup: ['setup', '--json'],
  setupPreview: ['setup', '--preview', '--stdin', '--json'],
  updateMode: ['update-mode', '--json'],
  noQuota: ['no-quota', '--json']
} as const

/** An explicit lookup the person asked for: it contacts the npm registry once. */
export const UPDATE_CHECK = ['update', '--check', '--json'] as const

/** How long an explicit lookup may still be described as made just now. */
export const FRESH_CHECK_MS = 2 * 60_000

export function routeArgs(request: RoutePreviewRequest): string[] | null {
  const tail = ['--dry-run', '--json']
  if (request.needs) {
    const { coding, agentic, reasoning } = request.needs
    if (![coding, agentic, reasoning].every((level) => (LEVELS as readonly string[]).includes(level))) return null
    if (request.demand !== undefined && !(DEMANDS as readonly string[]).includes(request.demand)) return null
    return ['route', '--need', `coding=${coding},agentic=${agentic},reasoning=${reasoning}`, ...(request.demand ? ['--demand', request.demand] : []), ...tail]
  }
  if (!request.tier || !(TIERS as readonly string[]).includes(request.tier)) return null
  if (request.demand !== undefined && !(DEMANDS as readonly string[]).includes(request.demand)) return null
  return ['route', '--tier', request.tier, ...(request.demand ? ['--demand', request.demand] : []), ...tail]
}

/** The ranking for one axis; null for anything that is not an axis. */
export function rankingArgs(axis: unknown): string[] | null {
  return (AXES as readonly unknown[]).includes(axis) ? ['ranking', '--axis', axis as string, '--json'] : null
}

function fail(code: Failure['code'], message: string, extra: Partial<Failure> = {}): { ok: false; error: Failure } {
  return { ok: false, error: { code, message, ...extra } }
}

export class Compass {
  private target: CliTarget | null | undefined
  private capabilityCache: { key: string; value: Capabilities } | null = null
  /** The newest update facts seen from any command, so the Install tab can show them. */
  lastUpdate: UpdateInfo | null = null
  /** The routed-worker records of the last status read, for the history to join with Orca's. */
  lastReservations: ReservationView[] = []
  /** When this worker itself last asked the registry (its own clock), or null. */
  private checkedNowAt: number | null = null
  /** Where OrcaCompass keeps its settings, as its last `setup --json` said; undefined until asked. */
  private configPath: string | null | undefined

  private readonly sys: System
  private readonly redact: (text: string) => string

  constructor(sys: System, redact: (text: string) => string) {
    this.sys = sys
    this.redact = redact
  }

  /** Forget the resolved executable; the next command looks on the search path again. */
  forget(): void {
    this.target = undefined
    this.capabilityCache = null
  }

  resolve(): CliTarget | null {
    if (this.target === undefined) this.target = cliTarget(discoverCli(this.sys), this.sys)
    return this.target
  }

  /** Runs one command line and returns its parsed JSON, or why there is none. */
  async json(
    args: readonly string[],
    options: { input?: string; signal?: AbortSignal; timeoutMs?: number; allowUpdateCheck?: boolean } = {}
  ): Promise<Result<unknown>> {
    const result = await this.raw(args, options)
    if (!result.ok) return result
    try {
      return { ok: true, value: JSON.parse(result.value) }
    } catch {
      return fail('invalid_json', `OrcaCompass answered ${displayCommand(CLI_NAME, args)} with something that is not JSON.`)
    }
  }

  async raw(
    args: readonly string[],
    options: { input?: string; signal?: AbortSignal; timeoutMs?: number; allowUpdateCheck?: boolean } = {}
  ): Promise<Result<string>> {
    const target = this.resolve()
    const command = displayCommand(CLI_NAME, args)
    if (!target) return fail('not_installed', 'OrcaCompass is not installed on this computer.', { command })
    // The panel's own reads never start OrcaCompass's daily registry lookup: only the explicit
    // Check for updates does. The variable can only turn checks off, never on.
    const env = { ...this.sys.env }
    if (!options.allowUpdateCheck) env.ORCACOMPASS_UPDATE = 'off'
    // Status, rankings and dry runs may fetch evidence on a cache miss even with release checks off.
    // Disable Node's fetch in these child processes only, so the CLI uses its offline fallback.
    if (args[0] === 'status' || args[0] === 'route' || args[0] === 'ranking') {
      env.NODE_OPTIONS = [env.NODE_OPTIONS, '--import=data:text/javascript,globalThis.fetch=undefined'].filter(Boolean).join(' ')
    }
    const result = await this.sys.run(target.file, [...target.prefix, ...args], {
      env,
      cwd: this.sys.home,
      input: options.input,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 60_000
    })
    if (result.cancelled) return fail('cancelled', 'Cancelled.', { command })
    if (result.timedOut) return fail('timeout', `${command} did not finish in time.`, { command })
    if (result.truncated) return fail('too_large', `${command} printed more than this panel reads.`, { command })
    if (result.error) return fail('spawn_failed', `Could not start OrcaCompass: ${this.redact(result.error)}`, { command })
    if (result.code !== 0) {
      const detail = briefError(result.stderr || result.stdout, this.redact)
      return fail(result.code === 2 ? 'config_error' : 'exit_nonzero', detail || `${command} exited with code ${result.code}.`, { command, exitCode: result.code })
    }
    return { ok: true, value: result.stdout }
  }

  /** What the installed release supports, read from its own help text. */
  async capabilities(signal?: AbortSignal): Promise<Capabilities> {
    const target = this.resolve()
    const key = `${target?.file ?? ''}|${target?.prefix.join('|') ?? ''}|${target?.candidate.version ?? ''}`
    if (this.capabilityCache?.key === key) return this.capabilityCache.value
    const help = target ? await this.raw(READ_COMMANDS.help, { signal, timeoutMs: 15_000 }) : null
    const text = help?.ok ? help.value : ''
    const has = (pattern: RegExp) => pattern.test(text)
    const value: Capabilities = {
      cliVersion: target?.candidate.version ?? null,
      status: has(/^\s*status\s+\[--json\]/m),
      setupJson: has(/setup --json/),
      setupPreview: has(/setup --preview \[--stdin\] --json/),
      setupApply: has(/setup --apply --stdin --json/),
      updateCheck: has(/update --check \[--json\]/),
      updateMode: has(/update-mode \[notify\|off\] \[--json\]/),
      noQuota: has(/no-quota \[on\|off\] \[--json\]/),
      routeDryRun: has(/--dry-run/) && has(/^\s*route\b/m),
      routeNeeds: has(/route --need/),
      skillOnlyInstall: has(/--skill-only/),
      ranking: has(/^\s*ranking \[--axis/m),
      history: false
    }
    if (help?.ok) this.capabilityCache = { key, value }
    return value
  }

  private unsupported(what: string): { ok: false; error: Failure } {
    return fail('unsupported', `The installed OrcaCompass does not offer ${what}. Update it to use this.`)
  }

  async overview(signal?: AbortSignal): Promise<Result<Overview>> {
    if (!(await this.capabilities(signal)).status) return this.resolve() ? this.unsupported('status as JSON') : fail('not_installed', 'OrcaCompass is not installed on this computer.')
    const status = await this.json(READ_COMMANDS.status, { signal, timeoutMs: 75_000 })
    if (!status.ok) return status
    const view = overview(status.value, this.sys.now())
    if (!view) return fail('invalid_json', 'OrcaCompass answered status with an unexpected document.')
    // Older releases expose the ordered buckets on a dry run only. A failed preview
    // must not hide an otherwise usable status or leave a slow read past the panel timeout.
    if (!view.priority.length && (await this.capabilities(signal)).routeDryRun && !signal?.aborted) {
      const order = await this.json(routeArgs({ tier: 'daily' })!, { signal, timeoutMs: 12_000 })
      if (order.ok) view.priority = bucketOrder(order.value)
    }
    // The mode in the status reflects this process's off switch; report the saved one instead.
    view.update = await this.mergeConfiguredMode(view.update, signal)
    this.lastUpdate = view.update
    this.lastReservations = view.reservations
    return { ok: true, value: view }
  }

  private async mergeConfiguredMode(update: UpdateInfo, signal?: AbortSignal): Promise<UpdateInfo> {
    if (!(await this.capabilities(signal)).updateMode) return { ...update, configuredMode: null }
    const mode = await this.json(READ_COMMANDS.updateMode, { signal, timeoutMs: 20_000 })
    return { ...update, configuredMode: mode.ok ? (str(rec(mode.value)?.configured) ?? null) : null }
  }

  /** The saved update mode only: fast, local, and no registry lookup. */
  async updatePreference(signal?: AbortSignal): Promise<UpdateInfo> {
    let base: UpdateInfo = this.lastUpdate ?? { configuredMode: null, automaticOn: null, latest: null, lastCheckAt: null, lastError: null, source: 'none', available: false }
    // A lookup stops being "just now" after a short while: later reads call it the last recorded one.
    if (base.source === 'checked-now' && (this.checkedNowAt === null || this.sys.now() - this.checkedNowAt > FRESH_CHECK_MS)) base = { ...base, source: 'last-recorded' }
    const merged = await this.mergeConfiguredMode(base, signal)
    this.lastUpdate = merged
    return merged
  }

  /** Asks npm for the latest release now. Only ever called from the person's own press. */
  async checkForUpdates(signal?: AbortSignal): Promise<Result<UpdateInfo>> {
    if (!(await this.capabilities(signal)).updateCheck) return this.resolve() ? this.unsupported('an update check') : fail('not_installed', 'OrcaCompass is not installed on this computer.')
    const answer = await this.json(UPDATE_CHECK, { signal, timeoutMs: 60_000, allowUpdateCheck: true })
    if (!answer.ok) return answer
    const checked = updateInfo(answer.value, 'checked-now')
    const merged: UpdateInfo = { ...checked, configuredMode: this.lastUpdate?.configuredMode ?? null, automaticOn: this.lastUpdate?.automaticOn ?? null }
    this.lastUpdate = merged
    this.checkedNowAt = this.sys.now()
    return { ok: true, value: merged }
  }

  private fingerprint(configPath: string | null): string {
    if (!configPath) return 'unknown'
    try {
      return createHash('sha256').update(readFileSync(configPath)).digest('hex')
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unreadable'
    }
  }

  /**
   * The settings file's fingerprint and nothing else: the panel looks at it often, to notice a
   * change made by an agent or in a terminal. It reads one small file and starts no process, except
   * the first time, when OrcaCompass is asked once where that file is. Null when that is unknown.
   */
  async settingsMark(signal?: AbortSignal): Promise<{ mark: string | null }> {
    if (this.configPath === undefined) {
      if (!(await this.capabilities(signal)).setupJson) return { mark: null }
      const setup = await this.json(READ_COMMANDS.setup, { signal, timeoutMs: 90_000 })
      if (!setup.ok) return { mark: null }
      this.configPath = str(rec(setup.value)?.configPath)
    }
    return { mark: this.configPath ? this.fingerprint(this.configPath) : null }
  }

  async settings(signal?: AbortSignal): Promise<Result<SettingsSnapshot>> {
    const capabilities = await this.capabilities(signal)
    if (!capabilities.setupJson) return this.resolve() ? this.unsupported('settings as JSON') : fail('not_installed', 'OrcaCompass is not installed on this computer.')
    // Taken before the values are read: if the file changes while OrcaCompass is answering, the
    // fingerprint stays the older one, so the next look sees a difference and reads again.
    const before = this.configPath ? this.fingerprint(this.configPath) : null
    const setup = await this.json(READ_COMMANDS.setup, { signal, timeoutMs: 90_000 })
    if (!setup.ok) return setup
    const configPath = str(rec(setup.value)?.configPath)
    const sameFile = configPath !== null && configPath === this.configPath
    this.configPath = configPath
    const unsupported: string[] = []
    const mode = capabilities.updateMode ? await this.json(READ_COMMANDS.updateMode, { signal, timeoutMs: 20_000 }) : null
    const noQuota = capabilities.noQuota ? await this.json(READ_COMMANDS.noQuota, { signal, timeoutMs: 20_000 }) : null
    if (!mode?.ok) unsupported.push('Update checks')
    if (!noQuota?.ok) unsupported.push('Accounts without quota data')
    if (!capabilities.setupApply) unsupported.push('Saving from this panel')
    const snapshot = settingsSnapshot(
      setup.value,
      {
        updateMode: mode?.ok ? mode.value : null,
        noQuota: noQuota?.ok ? noQuota.value : null,
        automaticOn: this.lastUpdate?.automaticOn ?? (mode?.ok ? str(rec(mode.value)?.configured) === 'auto' : null),
        fingerprint: sameFile && before !== null ? before : this.fingerprint(configPath),
        fetchedAt: this.sys.now(),
        unsupported
      },
      this.redact
    )
    return snapshot ? { ok: true, value: snapshot } : fail('invalid_json', 'OrcaCompass answered setup with an unexpected document.')
  }

  /** The diff for a draft and, when the CLI can, its own read-only preview of the patch. */
  async previewSettings(draft: SettingsDraft, signal?: AbortSignal): Promise<Result<SettingsPreview>> {
    const invalid = validateDraft(draft)
    if (invalid) return fail('invalid_input', invalid)
    const current = await this.settings(signal)
    if (!current.ok) return current
    const changes = describeChanges(current.value.values, draft)
    const patch = buildPatch(current.value.values, draft)
    if (isEmptyPatch(patch) || !(await this.capabilities(signal)).setupPreview) return { ok: true, value: { changes, tiers: null, warnings: [] } }
    const preview = await this.json(READ_COMMANDS.setupPreview, { input: JSON.stringify(patch), signal, timeoutMs: 90_000 })
    if (!preview.ok) return preview
    const document = rec(preview.value)
    const warnings = Array.isArray(document?.warnings) ? document.warnings.filter((item): item is string => typeof item === 'string') : []
    return { ok: true, value: { changes, tiers: tierPicks(document?.tiers ?? document?.preview), warnings: warnings.map(this.redact) } }
  }

  /**
   * Saves a draft. Refuses when the config file is not the one the draft started from, applies
   * each part through the CLI's own command, then reloads so the panel shows what is saved.
   */
  async saveSettings(draft: SettingsDraft, baseFingerprint: string, signal?: AbortSignal): Promise<Result<{ snapshot: SettingsSnapshot; notes: string[] }>> {
    const invalid = validateDraft(draft)
    if (invalid) return fail('invalid_input', invalid)
    const capabilities = await this.capabilities(signal)
    if (!capabilities.setupApply) return this.unsupported('saving settings from a patch')
    const current = await this.settings(signal)
    if (!current.ok) return current
    if (current.value.fingerprint !== baseFingerprint) {
      return fail('changed_externally', 'The settings changed outside this panel since you started editing. Nothing was saved: reload, then make your changes again.')
    }
    const base = current.value.values
    const notes: string[] = []
    const patch = buildPatch(base, draft)
    if (!isEmptyPatch(patch)) {
      const applied = await this.json(['setup', '--apply', '--stdin', '--json'], { input: JSON.stringify(patch), signal, timeoutMs: 90_000 })
      if (!applied.ok) return applied
      notes.push('Routing preferences saved.')
    }
    if (draft.updateMode !== base.updateMode && (draft.updateMode === 'notify' || draft.updateMode === 'off')) {
      const set = capabilities.updateMode ? await this.json(['update-mode', draft.updateMode, '--json'], { signal, timeoutMs: 20_000 }) : this.unsupported('changing update checks')
      notes.push(set.ok ? `Update checks set to ${draft.updateMode}.` : `Update checks were not changed: ${set.error.message}`)
    }
    if (draft.noQuota !== null && draft.noQuota !== base.noQuota) {
      const set = capabilities.noQuota ? await this.json(['no-quota', draft.noQuota ? 'on' : 'off', '--json'], { signal, timeoutMs: 20_000 }) : this.unsupported('changing the rule for unknown usage')
      notes.push(set.ok ? `Accounts without quota data: ${draft.noQuota ? 'on' : 'off'}.` : `The rule for unknown usage was not changed: ${set.error.message}`)
    }
    const reloaded = await this.settings(signal)
    if (!reloaded.ok) return reloaded
    const left = describeChanges(reloaded.value.values, { ...draft, agentsReset: false })
    if (left.length) notes.push(`Not saved as requested: ${left.map((change) => change.label).join(', ')}. The panel shows what OrcaCompass reports now.`)
    return { ok: true, value: { snapshot: reloaded.value, notes } }
  }

  async routePreview(request: RoutePreviewRequest, signal?: AbortSignal): Promise<Result<RoutePreview>> {
    const args = routeArgs(request)
    if (!args) return fail('invalid_input', 'Choose a tier, or a level for each of coding, agentic and reasoning.')
    const capabilities = await this.capabilities(signal)
    if (!capabilities.routeDryRun) return this.resolve() ? this.unsupported('dry-run routing') : fail('not_installed', 'OrcaCompass is not installed on this computer.')
    if (request.needs && !capabilities.routeNeeds) return this.unsupported('custom needs')
    const answer = await this.json(args, { signal, timeoutMs: 90_000 })
    if (!answer.ok) return answer
    const requested = request.needs
      ? `coding ${request.needs.coding}, agentic ${request.needs.agentic}, reasoning ${request.needs.reasoning}${request.demand ? `, demand ${request.demand}` : ''}`
      : `${request.tier}${request.demand ? `, demand ${request.demand}` : ''}`
    const view = routePreview(answer.value, requested, this.sys.now())
    return view ? { ok: true, value: view } : fail('invalid_json', 'OrcaCompass answered route with an unexpected document.')
  }

  /** The models this computer can route to, ordered by OrcaCompass on one axis. Read-only. */
  async ranking(axis: unknown, signal?: AbortSignal): Promise<Result<ModelRanking>> {
    const args = rankingArgs(axis)
    if (!args) return fail('invalid_input', 'Choose coding, agentic or reasoning.')
    if (!(await this.capabilities(signal)).ranking) return this.resolve() ? this.unsupported('a model ranking') : fail('not_installed', 'OrcaCompass is not installed on this computer.')
    const answer = await this.json(args, { signal, timeoutMs: 45_000 })
    if (!answer.ok) return answer
    const view = ranking(answer.value, axis as Axis, this.sys.now())
    return view ? { ok: true, value: view } : fail('invalid_json', 'OrcaCompass answered ranking with an unexpected document.')
  }

  /** Whether automatic updates are on, from the last status seen; null when not known. */
  automaticOn(): boolean | null {
    return bool(this.lastUpdate?.automaticOn)
  }
}
