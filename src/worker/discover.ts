// Finds what is installed on this machine by reading the filesystem and asking the local
// executables for their version. Nothing here contacts a registry.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { compareVersions, isVersion } from '../shared/semver.ts'
import type { CliInstall, CliState, Prerequisite } from '../shared/types.ts'
import { searchPath, type System } from './system.ts'

export const CLI_NAME = 'orcacompass'

export interface CliCandidate {
  /** The file found on the search path. */
  file: string
  packageDir: string | null
  /** The CLI's JavaScript entry, run with Node directly when known. */
  entry: string | null
  version: string | null
  kind: CliInstall['kind']
}

/** What to spawn to run the active CLI: an executable and the arguments that come first. */
export interface CliTarget {
  file: string
  prefix: string[]
  candidate: CliCandidate
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Every match on the search path, in order, as the shell would find them. */
export function findOnPath(name: string, sys: System): string[] {
  const dirs = searchPath(sys.env).split(delimiter).filter(Boolean)
  const extensions = sys.platform === 'win32' ? (sys.env.PATHEXT ?? sys.env.Pathext ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : ['']
  const found: string[] = []
  const seen = new Set<string>()
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = join(dir, name + extension.toLowerCase())
      const key = sys.platform === 'win32' ? candidate.toLowerCase() : candidate
      if (seen.has(key) || !isFile(candidate)) continue
      seen.add(key)
      found.push(candidate)
    }
  }
  return found
}

function readPackage(dir: string): { name?: unknown; version?: unknown } | null {
  try {
    const data: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return data && typeof data === 'object' ? (data as { name?: unknown; version?: unknown }) : null
  } catch {
    return null
  }
}

function packageDirFor(file: string): string | null {
  const beside = join(dirname(file), 'node_modules', CLI_NAME)
  if (readPackage(beside)?.name === CLI_NAME) return beside
  let dir = dirname(real(file))
  for (let depth = 0; depth < 4; depth++) {
    if (readPackage(dir)?.name === CLI_NAME) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

export function discoverCli(sys: System): CliCandidate[] {
  const candidates: CliCandidate[] = []
  const seen = new Set<string>()
  for (const file of findOnPath(CLI_NAME, sys)) {
    const packageDir = packageDirFor(file)
    const identity = real(packageDir ?? file)
    const key = sys.platform === 'win32' ? identity.toLowerCase() : identity
    if (seen.has(key)) continue
    seen.add(key)
    const version = packageDir ? readPackage(packageDir)?.version : undefined
    const entry = packageDir ? join(packageDir, 'dist', 'cli.js') : null
    // npx's cache and a project's own node_modules are not installations npm lists as global.
    const transient = /[\\/]_npx[\\/]|[\\/]node_modules[\\/]\.bin[\\/]/.test(real(file)) || /[\\/]_npx[\\/]/.test(identity)
    candidates.push({
      file,
      packageDir,
      entry: entry && existsSync(entry) ? entry : null,
      version: isVersion(typeof version === 'string' ? version : null) ? (version as string) : null,
      kind: transient ? 'transient' : packageDir ? 'global' : 'unresolved'
    })
  }
  return candidates
}

export function cliTarget(candidates: CliCandidate[], sys: System): CliTarget | null {
  const active = candidates[0]
  if (!active) return null
  const node = findOnPath('node', sys)[0]
  if (active.entry && node) return { file: node, prefix: [active.entry], candidate: active }
  return { file: active.file, prefix: [], candidate: active }
}

async function versionOf(file: string, prefix: string[], sys: System): Promise<string | null> {
  const result = await sys.run(file, [...prefix, '--version'], { env: sys.env, cwd: sys.home, timeoutMs: 15_000 })
  if (result.error || result.code !== 0) return null
  const text = result.stdout.trim().replace(/^v/, '')
  return isVersion(text) ? text : null
}

export async function checkPrerequisites(sys: System): Promise<Prerequisite[]> {
  const node = findOnPath('node', sys)[0]
  const npm = findOnPath('npm', sys)[0]
  const [nodeVersion, npmVersion] = await Promise.all([node ? versionOf(node, [], sys) : null, npm ? versionOf(npm, [], sys) : null])
  const nodeOk = nodeVersion !== null && (compareVersions(nodeVersion, '20.0.0') ?? -1) >= 0
  let nodeNote: string | null = null
  if (!node) nodeNote = 'Node.js was not found. Install Node.js 24, then press Recheck.'
  else if (nodeVersion === null) nodeNote = 'Node.js was found but did not report a version.'
  else if (!nodeOk) nodeNote = 'OrcaCompass needs Node.js 20 or newer; Node.js 24 is recommended.'
  else if ((compareVersions(nodeVersion, '22.15.0') ?? 0) < 0) nodeNote = 'Works, but reading Orca’s agent switches and model catalog needs Node.js 22.15 or newer.'
  return [
    { name: 'node', found: Boolean(node), version: nodeVersion, ok: nodeOk, note: nodeNote },
    {
      name: 'npm',
      found: Boolean(npm),
      version: npmVersion,
      ok: Boolean(npm) && npmVersion !== null,
      note: !npm ? 'npm was not found. It is installed with Node.js.' : npmVersion === null ? 'npm was found but did not report a version.' : null
    }
  ]
}

export async function describeCli(candidates: CliCandidate[], sys: System, redact: (text: string) => string): Promise<CliState> {
  const target = cliTarget(candidates, sys)
  const reported = target ? await versionOf(target.file, target.prefix, sys) : null
  const active = candidates[0] ?? null
  const installs: CliInstall[] = candidates.map((candidate, index) => ({
    location: redact(candidate.packageDir ?? candidate.file),
    version: candidate.version,
    active: index === 0,
    kind: candidate.kind
  }))
  const base = { installs, installedVersion: active?.version ?? null, reportedVersion: reported, bundledSkillVersion: null }
  if (!active) return { ...base, status: 'missing', statusText: 'Not installed: no orcacompass executable is on the search path.' }
  if (candidates.length > 1) {
    return {
      ...base,
      status: 'conflict',
      statusText: `${candidates.length} installations are on the search path. The first one runs; the others may be used by other tools.`
    }
  }
  if (reported === null) return { ...base, status: 'unreadable', statusText: 'Found, but it did not answer --version.' }
  if (active.version !== null && active.version !== reported) {
    return { ...base, status: 'conflict', statusText: `Its package says ${active.version} but the executable reports ${reported}.` }
  }
  if (active.kind === 'transient') return { ...base, status: 'unknown', statusText: 'Found only in a temporary or project-local folder, not as a global installation.' }
  return { ...base, status: 'unknown', statusText: `Installed (${reported}). Press Check for updates to compare it with the latest release.` }
}
