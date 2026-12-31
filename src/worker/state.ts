// Assembles what is installed right now. Called on open, on Refresh and after every operation:
// the panel never shows a state that was not just read from disk.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareVersions } from '../shared/semver.ts'
import type { CliState, InstallState, Scope, UpdateInfo } from '../shared/types.ts'
import type { Compass } from './compass.ts'
import { checkPrerequisites, describeCli, discoverCli, findOnPath, type CliCandidate } from './discover.ts'
import { describeCopies, parseInventory, parseSkillVersion, scanSkillCopies, SKILL_NAME, type FoundCopy, type InventoryEntry, type SkillInventory } from './skills.ts'
import type { System } from './system.ts'
import type { ActiveWorkspace } from './workspace.ts'

/** The pinned Skill installer OrcaCompass itself uses. */
export const SKILLS_CLI = 'skills@1'

/** Telemetry stays off in every installer process this plugin starts. */
export function quietEnv(sys: System): Record<string, string | undefined> {
  return { ...sys.env, DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' }
}

export interface Snapshot {
  state: InstallState
  candidates: CliCandidate[]
  found: FoundCopy[]
  bundledVersion: string | null
}

function bundledSkill(candidate: CliCandidate | undefined): Buffer | null {
  if (!candidate?.packageDir) return null
  try {
    return readFileSync(join(candidate.packageDir, 'skills', SKILL_NAME, 'SKILL.md'))
  } catch {
    return null
  }
}

function withRelease(cli: CliState, update: UpdateInfo): CliState {
  if (cli.status !== 'unknown' || cli.reportedVersion === null || update.latest === null) return cli
  const order = compareVersions(cli.reportedVersion, update.latest)
  if (order === null) return cli
  const when = update.source === 'checked-now' ? 'checked just now' : 'from the last recorded check'
  if (order < 0) return { ...cli, status: 'stale', statusText: `${update.latest} is available (${when}).` }
  if (order > 0) return { ...cli, status: 'current', statusText: `Installed ${cli.reportedVersion} is newer than the latest release on record, ${update.latest} (${when}).` }
  return { ...cli, status: 'current', statusText: `Up to date with the latest release, ${update.latest} (${when}).` }
}

export class InstallReader {
  /** The installer's inventory, kept until the next load. Project entries belong to one workspace. */
  private inventory: SkillInventory = { global: null, project: null }
  private inventoryWorkspace: string | null = null
  private inventoryNote: string | null = null

  private readonly sys: System
  private readonly compass: Compass
  private readonly redact: (text: string) => string
  private readonly pluginVersion: string

  constructor(sys: System, compass: Compass, redact: (text: string) => string, pluginVersion: string) {
    this.sys = sys
    this.compass = compass
    this.redact = redact
    this.pluginVersion = pluginVersion
  }

  /** Asks the Skill installer which agents use each copy. Runs npx, which may contact npm. */
  async loadInventory(workspace: ActiveWorkspace, signal?: AbortSignal): Promise<void> {
    const npx = findOnPath('npx', this.sys)[0]
    this.inventory = { global: null, project: null }
    this.inventoryWorkspace = workspace.info.key
    if (!npx) {
      this.inventoryNote = 'Agent details are unavailable: npx was not found.'
      return
    }
    const list = async (scope: Scope, cwd: string): Promise<InventoryEntry[] | null> => {
      const args = ['-y', SKILLS_CLI, 'list', ...(scope === 'global' ? ['--global'] : []), '--json']
      const result = await this.sys.run(npx, args, { env: quietEnv(this.sys), cwd, signal, timeoutMs: 90_000 })
      return result.error || result.code !== 0 ? null : parseInventory(result.stdout, scope)
    }
    this.inventory.global = await list('global', this.sys.home)
    this.inventory.project = workspace.path ? await list('project', workspace.path) : null
    this.inventoryNote = this.inventory.global === null ? 'The Skill installer did not answer, so agent details are unavailable. Press Show which agents use each copy to retry.' : null
  }

  async read(workspace: ActiveWorkspace, signal?: AbortSignal): Promise<Snapshot> {
    this.compass.forget()
    const candidates = discoverCli(this.sys)
    const [prerequisites, described] = await Promise.all([checkPrerequisites(this.sys), describeCli(candidates, this.sys, this.redact)])
    const bundled = bundledSkill(candidates[0])
    const bundledVersion = bundled ? parseSkillVersion(bundled.toString('utf8')) : null
    const update: UpdateInfo = candidates.length
      ? await this.compass.updatePreference(signal)
      : { configuredMode: null, automaticOn: null, latest: null, lastCheckAt: null, lastError: null, source: 'none', available: false }
    const cli = withRelease({ ...described, bundledSkillVersion: bundledVersion }, update)

    const found = [...scanSkillCopies(this.sys.home, 'global'), ...(workspace.path ? scanSkillCopies(workspace.path, 'project') : [])]
    // Project inventory read for another workspace must never label this one's copies.
    const inventory: SkillInventory = {
      global: this.inventory.global,
      project: this.inventoryWorkspace === workspace.info.key ? this.inventory.project : null
    }
    const skills = describeCopies(found, bundled, cli.reportedVersion, inventory, this.redact)

    const agents = new Map<string, string>()
    for (const entries of [inventory.global, inventory.project]) for (const entry of entries ?? []) for (const agent of entry.agents) agents.set(agent.id, agent.name)
    const warnings: string[] = []
    if (cli.installs.length > 1) warnings.push('More than one OrcaCompass installation is on the search path. Which one a tool runs depends on its own search path.')
    if (skills.some((copy) => copy.overlap)) warnings.push('An agent folder has the Skill in both the project and your user folder. Which one an agent loads is not verified here.')
    if (!bundled && candidates.length) warnings.push('The Skill bundled with the installed CLI could not be read, so copies cannot be compared with it.')

    return {
      state: {
        generatedAt: this.sys.now(),
        workspace: workspace.info,
        prerequisites,
        cli,
        skills,
        knownAgents: inventory.global === null ? null : [...agents].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
        inventoryNote: this.inventoryNote,
        update,
        pluginVersion: this.pluginVersion,
        warnings
      },
      candidates,
      found,
      bundledVersion
    }
  }
}
