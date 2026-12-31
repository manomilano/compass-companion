// Install, update and repair: a plan the person confirms, then one step at a time, then a fresh
// read of what is really installed. A step counts as done only when that read agrees.
import { compareVersions, isVersion } from '../shared/semver.ts'
import type { Failure, OperationState, Plan, PlanRequest, PlanStep, Result, Scope, StepOutcome, StepResult } from '../shared/types.ts'
import type { Compass } from './compass.ts'
import { CLI_NAME, findOnPath } from './discover.ts'
import { displayCommand } from './exec.ts'
import { briefError } from './redact.ts'
import { isAgentId } from './skills.ts'
import { quietEnv, type InstallReader, type Snapshot } from './state.ts'
import type { System } from './system.ts'
import type { ActiveWorkspace } from './workspace.ts'

const PLAN_TTL_MS = 10 * 60_000
const STEP_TIMEOUT_MS = 10 * 60_000

interface StoredStep extends PlanStep {
  /** What to run: npm for the CLI, the CLI itself for a Skill. */
  run: { tool: 'npm' | 'cli'; args: string[]; cwd: 'home' | 'project' }
  /** The version the CLI must report afterwards, when the plan names one. */
  expectVersion: string | null
}

interface StoredPlan extends Plan {
  stored: StoredStep[]
}

function fail(code: Failure['code'], message: string, extra: Partial<Failure> = {}): { ok: false; error: Failure } {
  return { ok: false, error: { code, message, ...extra } }
}

function publicStep(step: StoredStep): PlanStep {
  const { run: _run, expectVersion: _expect, ...rest } = step
  return rest
}

export function skillArgs(scope: Scope, agentId: string): string[] {
  return ['install', '--skill-only', ...(scope === 'global' ? ['--global'] : []), '--yes', '--agent', agentId]
}

export class Operations {
  private plans = new Map<string, StoredPlan>()
  private operations = new Map<string, OperationState & { stored: StoredStep[]; workspaceKey: string; revision: number }>()
  private running: { id: string; abort: AbortController } | null = null
  private waiters = new Set<() => void>()
  private counter = 0

  private readonly sys: System
  private readonly compass: Compass
  private readonly reader: InstallReader
  private readonly redact: (text: string) => string
  private readonly currentWorkspace: () => Promise<ActiveWorkspace>

  constructor(sys: System, compass: Compass, reader: InstallReader, redact: (text: string) => string, currentWorkspace: () => Promise<ActiveWorkspace>) {
    this.sys = sys
    this.compass = compass
    this.reader = reader
    this.redact = redact
    this.currentWorkspace = currentWorkspace
  }

  private nextId(prefix: string): string {
    this.counter += 1
    return `${prefix}-${this.sys.now().toString(36)}-${this.counter}`
  }

  isBusy(): boolean {
    return this.running !== null
  }

  /** Builds the exact steps for a request, from the state on disk right now. */
  async createPlan(request: PlanRequest, signal?: AbortSignal): Promise<Result<Plan>> {
    const workspace = await this.currentWorkspace()
    if (workspace.info.key !== request.workspaceKey) return fail('stale_plan', 'The focused workspace changed. Review the current state and choose again.')
    const snapshot = await this.reader.read(workspace, signal)
    const { state } = snapshot
    const steps: StoredStep[] = []
    const notes: string[] = []
    const names = new Map((state.knownAgents ?? []).map((agent) => [agent.id, agent.name]))
    const npm = findOnPath('npm', this.sys)[0]

    let cliTargetVersion: string | null = state.cli.reportedVersion
    if (request.cli) {
      if (!npm) return fail('invalid_input', 'npm was not found, so the CLI cannot be installed from here. Install Node.js 24, then press Refresh.')
      const installed = state.cli.reportedVersion
      const latest = state.update.latest
      let target: string
      if (installed === null) {
        target = 'latest'
      } else {
        if (!isVersion(latest)) return fail('invalid_input', 'Press Check for updates first: the latest release is not known yet.')
        if ((compareVersions(installed, latest) ?? 0) >= 0) return fail('invalid_input', `The installed CLI (${installed}) is already the latest known release.`)
        target = latest
      }
      const args = ['install', '-g', `${CLI_NAME}@${target}`]
      const warnings: string[] = ['The CLI is shared: every project and agent on this computer uses the new version at once.']
      if (state.update.automaticOn) warnings.push('Unattended updates are on. OrcaCompass may be installing this release itself; a manual install can overlap with it.')
      if (state.cli.installs.length > 1) warnings.push('More than one installation is on the search path. npm changes its own global one, which may not be the one that runs.')
      // Only copies left out of this plan fall behind; the ones listed are updated right after the CLI.
      if (state.skills.some((copy) => !request.copies.some((selection) => selection.key === copy.key))) {
        warnings.push('Skill copies not listed here are not changed and will then be older than the CLI until they are updated.')
      }
      steps.push({
        id: 'cli',
        kind: 'cli',
        title: installed === null ? 'Install the OrcaCompass CLI' : `Update the OrcaCompass CLI from ${installed}`,
        scope: 'shared',
        agent: null,
        targetVersion: target === 'latest' ? null : target,
        command: displayCommand('npm', args),
        runsIn: 'your user folder, as a global npm package',
        warnings,
        run: { tool: 'npm', args, cwd: 'home' },
        expectVersion: target === 'latest' ? null : target
      })
      cliTargetVersion = target === 'latest' ? null : target
    } else if (state.cli.reportedVersion === null && (request.copies.length || request.install)) {
      return fail('not_installed', 'The Skill is installed by the CLI, which is not installed. Include the CLI in this operation.')
    }

    const skillTargets: { scope: Scope; agentId: string; warnings: string[] }[] = []
    for (const selection of request.copies) {
      const copy = state.skills.find((candidate) => candidate.key === selection.key)
      if (!copy) return fail('stale_plan', 'A selected Skill copy is no longer there. Press Refresh and choose again.')
      if (copy.agents === null) return fail('invalid_input', 'Show which agents use each copy first, so the operation names exactly the agents it changes.')
      const chosen = selection.agentIds.length ? selection.agentIds : copy.agents.map((agent) => agent.id)
      if (!chosen.length) return fail('invalid_input', 'The Skill installer lists no agent for this copy. Install the Skill for an agent instead.')
      const warnings: string[] = []
      if (copy.status === 'modified') warnings.push('This copy was edited locally. The installer replaces it with the released Skill; your edits are lost.')
      if (copy.status === 'incompatible') warnings.push('This copy is newer than the CLI. This replaces it with the older Skill the CLI bundles.')
      if (copy.status === 'unknown') warnings.push('This copy has no reliable version. It may contain local changes, which the installer replaces.')
      const others = copy.agents.filter((agent) => !chosen.includes(agent.id))
      if (others.length) warnings.push(`This folder is shared: ${others.map((agent) => agent.name).join(', ')} read the same files and get the new Skill too.`)
      for (const agentId of chosen) {
        if (!copy.agents.some((agent) => agent.id === agentId)) return fail('invalid_input', 'An agent was selected that does not use this copy.')
        skillTargets.push({ scope: copy.scope, agentId, warnings })
      }
    }
    if (request.install) {
      for (const agentId of request.install.agentIds) skillTargets.push({ scope: request.install.scope, agentId, warnings: [] })
      if (!request.install.agentIds.length) return fail('invalid_input', 'Choose at least one agent to install the Skill for.')
    }

    const seen = new Set<string>()
    for (const target of skillTargets) {
      if (!isAgentId(target.agentId)) return fail('invalid_input', 'An agent id is not one the Skill installer uses.')
      const id = `skill:${target.scope}:${target.agentId}`
      if (seen.has(id)) continue
      seen.add(id)
      if (target.scope === 'project' && workspace.info.location !== 'local') {
        return fail('remote_workspace', workspace.info.note ?? 'Project actions are unavailable for this workspace.', {
          command: displayCommand(CLI_NAME, skillArgs('project', target.agentId))
        })
      }
      const args = skillArgs(target.scope, target.agentId)
      const name = names.get(target.agentId) ?? target.agentId
      steps.push({
        id,
        kind: 'skill',
        title: `Install the Skill for ${name}`,
        scope: target.scope,
        agent: { id: target.agentId, name },
        targetVersion: cliTargetVersion,
        command: displayCommand(CLI_NAME, args),
        runsIn: target.scope === 'global' ? 'your user folder (every project)' : `the project “${workspace.info.name ?? 'focused workspace'}” only`,
        warnings: target.warnings,
        run: { tool: 'cli', args, cwd: target.scope === 'global' ? 'home' : 'project' },
        expectVersion: null
      })
    }

    if (!steps.length) return fail('invalid_input', 'Nothing was selected.')
    if (steps.some((step) => step.kind === 'skill')) notes.push(`Skills are installed with the pinned installer OrcaCompass uses (${'skills@1'}), which may download it from npm. Telemetry is turned off for it.`)
    notes.push('Settings, preferences and caches are not changed. Skills that are not listed stay as they are.')
    const plan: StoredPlan = { id: this.nextId('plan'), workspaceKey: workspace.info.key, createdAt: this.sys.now(), steps: steps.map(publicStep), notes, stored: steps }
    this.plans.clear()
    this.plans.set(plan.id, plan)
    const { stored: _stored, ...shown } = plan
    return { ok: true, value: shown }
  }

  /** A new plan with only the steps of an earlier operation that did not end verified. */
  retryPlan(operationId: string): Result<Plan> {
    const operation = this.operations.get(operationId)
    if (!operation || operation.status === 'running') return fail('stale_plan', 'That operation is not available to retry.')
    const failed = operation.stored.filter((step) => operation.results.find((result) => result.stepId === step.id)?.outcome !== 'verified')
    if (!failed.length) return fail('invalid_input', 'Every step was verified; there is nothing to retry.')
    const plan: StoredPlan = {
      id: this.nextId('plan'),
      workspaceKey: operation.workspaceKey,
      createdAt: this.sys.now(),
      steps: failed.map(publicStep),
      notes: ['Only the steps that did not succeed are retried.'],
      stored: failed
    }
    this.plans.clear()
    this.plans.set(plan.id, plan)
    const { stored: _stored, ...shown } = plan
    return { ok: true, value: shown }
  }

  /** Starts a confirmed plan and returns at once; `wait` follows it. */
  async start(planId: string): Promise<Result<OperationState>> {
    if (this.running) return fail('busy', 'Another operation is still running. Wait for it to finish or cancel it.')
    const plan = this.plans.get(planId)
    if (!plan || this.sys.now() - plan.createdAt > PLAN_TTL_MS) return fail('stale_plan', 'This confirmation is out of date. Review the operation again.')
    const workspace = await this.currentWorkspace()
    const needsProject = plan.stored.some((step) => step.run.cwd === 'project')
    if (needsProject && (workspace.info.key !== plan.workspaceKey || workspace.path === null)) {
      return fail('stale_plan', 'The focused workspace changed since you confirmed. Nothing was run; review the operation for this workspace.')
    }
    this.plans.delete(planId)
    const abort = new AbortController()
    const operation = {
      id: this.nextId('op'),
      planId,
      status: 'running' as OperationState['status'],
      startedAt: this.sys.now(),
      finishedAt: null as number | null,
      steps: plan.steps,
      results: plan.stored.map((step): StepResult => ({ stepId: step.id, outcome: 'pending', detail: '' })),
      stored: plan.stored,
      workspaceKey: plan.workspaceKey,
      revision: 0
    }
    this.operations.clear()
    this.operations.set(operation.id, operation)
    this.running = { id: operation.id, abort }
    void this.execute(operation, workspace, abort.signal)
      .catch((error: unknown) => {
        // Whatever went wrong inside, the operation must not look as if it were still running.
        const detail = this.redact(`Stopped by an internal error: ${error instanceof Error ? error.message : String(error)}`)
        for (const result of operation.results) {
          if (result.outcome === 'pending' || result.outcome === 'running') {
            result.outcome = 'failed'
            result.detail = detail
          }
        }
      })
      .finally(() => {
        // Ended and no longer busy in the same step, so no reader sees one without the other.
        operation.status = abort.signal.aborted ? 'cancelled' : 'done'
        operation.finishedAt = this.sys.now()
        this.running = null
        this.touch(operation)
      })
    return { ok: true, value: this.view(operation) }
  }

  private touch(operation: { revision: number }): void {
    operation.revision += 1
    for (const wake of [...this.waiters]) wake()
  }

  private view(operation: OperationState & { stored: StoredStep[]; workspaceKey: string; revision: number }): OperationState {
    const { stored: _stored, workspaceKey: _key, revision: _revision, ...shown } = operation
    return { ...shown, results: shown.results.map((result) => ({ ...result })) }
  }

  private set(operation: { results: StepResult[]; revision: number }, stepId: string, outcome: StepOutcome, detail: string): void {
    const result = operation.results.find((item) => item.stepId === stepId)
    if (result) {
      result.outcome = outcome
      result.detail = this.redact(detail)
    }
    this.touch(operation)
  }

  private async execute(
    operation: OperationState & { stored: StoredStep[]; workspaceKey: string; revision: number },
    workspace: ActiveWorkspace,
    signal: AbortSignal
  ): Promise<void> {
    const exits = new Map<string, string | null>()
    for (const step of operation.stored) {
      if (signal.aborted) {
        this.set(operation, step.id, 'skipped', 'Not started: the operation was cancelled.')
        continue
      }
      this.set(operation, step.id, 'running', '')
      let file: string | undefined
      let prefix: string[] = []
      if (step.run.tool === 'npm') {
        file = findOnPath('npm', this.sys)[0]
      } else {
        this.compass.forget()
        const target = this.compass.resolve()
        file = target?.file
        prefix = target?.prefix ?? []
      }
      if (!file) {
        exits.set(step.id, step.run.tool === 'npm' ? 'npm was not found.' : 'The OrcaCompass CLI was not found.')
        continue
      }
      const cwd = step.run.cwd === 'project' ? workspace.path : this.sys.home
      if (!cwd) {
        exits.set(step.id, 'The project folder is not available.')
        continue
      }
      const result = await this.sys.run(file, [...prefix, ...step.run.args], { cwd, env: quietEnv(this.sys), signal, timeoutMs: STEP_TIMEOUT_MS })
      if (result.cancelled) {
        this.set(operation, step.id, 'cancelled', 'Cancelled while running. It may have changed some files; the state below was read again.')
        exits.set(step.id, 'cancelled')
      } else if (result.timedOut) exits.set(step.id, 'It did not finish in time and was stopped.')
      else if (result.error) exits.set(step.id, `It could not be started: ${result.error}`)
      else if (result.code !== 0) exits.set(step.id, `It exited with code ${result.code}. ${briefError(result.stderr || result.stdout, this.redact, 300)}`)
      else exits.set(step.id, null)
    }

    // Read again, with the installer's own inventory, and judge every step by what is there now.
    let after: Snapshot | null = null
    try {
      const now = await this.currentWorkspace()
      const same = now.info.key === operation.workspaceKey ? now : workspace
      await this.reader.loadInventory(same)
      after = await this.reader.read(same)
    } catch {
      after = null
    }
    for (const step of operation.stored) {
      const current = operation.results.find((result) => result.stepId === step.id)
      if (!current || current.outcome === 'skipped' || current.outcome === 'cancelled') continue
      const problem = exits.get(step.id)
      if (problem) {
        this.set(operation, step.id, 'failed', problem)
        continue
      }
      const verdict = after ? verifyStep(step, after) : { outcome: 'unverified' as StepOutcome, detail: 'It exited normally, but the installed state could not be read again to confirm it.' }
      this.set(operation, step.id, verdict.outcome, verdict.detail)
    }
  }

  cancel(operationId: string): Result<OperationState> {
    const operation = this.operations.get(operationId)
    if (!operation) return fail('stale_plan', 'That operation is no longer tracked.')
    if (this.running?.id === operationId) this.running.abort.abort()
    return { ok: true, value: this.view(operation) }
  }

  /** Resolves when the operation changed since `revision`, or after `maxMs`. */
  async wait(operationId: string, revision: number, maxMs = 25_000, signal?: AbortSignal): Promise<Result<{ operation: OperationState; revision: number }>> {
    const operation = this.operations.get(operationId)
    if (!operation) return fail('stale_plan', 'That operation is no longer tracked.')
    if (operation.revision === revision && operation.status === 'running') {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          this.waiters.delete(wake)
          signal?.removeEventListener('abort', wake)
          resolve()
        }
        const timer = setTimeout(wake, maxMs)
        this.waiters.add(wake)
        signal?.addEventListener('abort', wake, { once: true })
      })
    }
    return { ok: true, value: { operation: this.view(operation), revision: operation.revision } }
  }

  /** Stops whatever is running; used when the worker shuts down. */
  shutdown(): void {
    this.running?.abort.abort()
  }
}

/** Whether the state read after an operation shows what the step was meant to do. */
export function verifyStep(step: { kind: PlanStep['kind']; scope: PlanStep['scope']; agent: PlanStep['agent']; expectVersion: string | null }, after: Snapshot): { outcome: StepOutcome; detail: string } {
  const { state } = after
  if (step.kind === 'cli') {
    const reported = state.cli.reportedVersion
    if (reported === null) return { outcome: 'failed', detail: 'It exited normally, but no working CLI is on the search path afterwards.' }
    if (step.expectVersion !== null && reported !== step.expectVersion) {
      return { outcome: 'failed', detail: `It exited normally, but the CLI that runs reports ${reported}, not ${step.expectVersion}.` }
    }
    return { outcome: 'verified', detail: `The CLI that runs now reports ${reported}.` }
  }
  const scope = step.scope === 'shared' ? 'global' : step.scope
  const copies = state.skills.filter((copy) => copy.scope === scope)
  if (!copies.length) return { outcome: 'failed', detail: 'It exited normally, but no Skill copy is in that scope afterwards.' }
  if (copies.some((copy) => copy.agents === null)) return { outcome: 'unverified', detail: 'It exited normally, but the installer’s inventory could not be read to confirm the agent.' }
  const mine = copies.filter((copy) => copy.agents!.some((agent) => agent.id === step.agent?.id))
  if (!mine.length) return { outcome: 'failed', detail: 'It exited normally, but the installer does not list this agent for the Skill.' }
  const current = mine.find((copy) => copy.status === 'current')
  if (!current) return { outcome: 'failed', detail: `It exited normally, but the copy this agent uses is still ${mine[0]!.status} (${mine[0]!.version ?? 'unknown version'}).` }
  return { outcome: 'verified', detail: `The copy this agent uses matches the installed CLI${current.version ? ` (${current.version})` : ''}.` }
}
