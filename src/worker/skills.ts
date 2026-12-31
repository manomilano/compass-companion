// Read-only inventory of OrcaCompass Skill copies on disk, for the user (global) and for one
// project. It reads files and follows links; it never writes and never contacts a registry.
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { compareVersions, isVersion } from '../shared/semver.ts'
import type { ComponentStatus, Scope, SkillCopy } from '../shared/types.ts'

export const SKILL_NAME = 'orcacompass'
const SKILL_FILE = 'SKILL.md'
const MAX_SKILL_BYTES = 1024 * 1024
const MAX_ENTRIES = 400
// Folders that never hold agent skills and can be large.
const SKIP = new Set(['.git', '.cache', '.npm', '.nvm', '.local', '.Trash', '.orca', '.vscode', '.idea', 'node_modules'])

export interface FoundCopy {
  scope: Scope
  /** The real folder, after links. */
  realDir: string
  /** Agent folders (relative to the scanned root) that hold or link to it. */
  folders: string[]
  /** Paths as found, before following links. */
  paths: string[]
  content: Buffer | null
  readError: string | null
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .slice(0, MAX_ENTRIES)
  } catch {
    return []
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

/** Agent folders under `root` that could hold skills: `.x`, `.x/y`, and `.config/x/y`. */
function agentFolders(root: string): string[] {
  const found: string[] = []
  for (const first of listDirs(root)) {
    if (!first.startsWith('.') || SKIP.has(first)) continue
    const firstPath = join(root, first)
    found.push(firstPath)
    for (const second of listDirs(firstPath)) {
      if (SKIP.has(second) || second === 'skills') continue
      const secondPath = join(firstPath, second)
      found.push(secondPath)
      if (first === '.config') {
        for (const third of listDirs(secondPath)) if (!SKIP.has(third) && third !== 'skills') found.push(join(secondPath, third))
      }
    }
  }
  return found
}

export function scanSkillCopies(root: string, scope: Scope): FoundCopy[] {
  const byReal = new Map<string, FoundCopy>()
  if (!isDir(root)) return []
  for (const folder of agentFolders(root)) {
    const dir = join(folder, 'skills', SKILL_NAME)
    if (!exists(dir)) continue
    let realDir = dir
    let readError: string | null = null
    let content: Buffer | null = null
    try {
      realDir = realpathSync(dir)
      const file = join(realDir, SKILL_FILE)
      const size = statSync(file).size
      if (size > MAX_SKILL_BYTES) throw new Error('the Skill file is larger than expected')
      content = readFileSync(file)
    } catch (error) {
      readError = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error))
    }
    const key = process.platform === 'win32' ? realDir.toLowerCase() : realDir
    const label = relative(root, folder).split(sep).join('/')
    const existing = byReal.get(key)
    if (existing) {
      existing.folders.push(label)
      existing.paths.push(dir)
    } else {
      byReal.set(key, { scope, realDir, folders: [label], paths: [dir], content, readError })
    }
  }
  return [...byReal.values()]
}

/**
 * The version a Skill file carries. Releases stamp it in the route template the Skill tells an
 * agent to run (`--skill <version>`); a front matter `version` wins when one exists. Anything
 * else, including two different stamps, is not reliable and reads as unknown.
 */
export function parseSkillVersion(text: string): string | null {
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (frontMatter) {
    const declared = /^\s*version:\s*["']?([0-9A-Za-z.+-]+)["']?\s*$/m.exec(frontMatter[1]!)
    if (declared && isVersion(declared[1])) return declared[1]!
  }
  const stamps = new Set<string>()
  for (const match of text.matchAll(/--skill\s+(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)) stamps.add(match[1]!)
  return stamps.size === 1 ? [...stamps][0]! : null
}

function normalized(content: Buffer): string {
  return content.toString('utf8').replace(/\r\n/g, '\n')
}

export function classifyCopy(
  copy: FoundCopy,
  bundled: Buffer | null,
  cliVersion: string | null
): { version: string | null; status: ComponentStatus; statusText: string } {
  if (copy.content === null) {
    return { version: null, status: 'unreadable', statusText: `Cannot be read (${copy.readError ?? 'unknown error'}).` }
  }
  const version = parseSkillVersion(copy.content.toString('utf8'))
  if (bundled && (copy.content.equals(bundled) || normalized(copy.content) === normalized(bundled))) {
    return { version, status: 'current', statusText: 'Matches the Skill bundled with the installed CLI.' }
  }
  if (version === null) {
    return { version, status: 'unknown', statusText: 'Unknown version: this copy carries no reliable version stamp.' }
  }
  if (cliVersion === null || bundled === null) {
    return { version, status: 'unknown', statusText: 'Cannot be compared: the installed CLI or its bundled Skill was not found.' }
  }
  const order = compareVersions(version, cliVersion)
  if (order === null) return { version, status: 'unknown', statusText: 'Cannot be compared with the installed CLI.' }
  if (order < 0) return { version, status: 'stale', statusText: `Older than the installed CLI (${cliVersion}).` }
  if (order > 0) return { version, status: 'incompatible', statusText: `Newer than the installed CLI (${cliVersion}); update the CLI first.` }
  return { version, status: 'modified', statusText: 'Same version as the CLI but different content: it was edited locally.' }
}

export function copyKey(copy: FoundCopy): string {
  const identity = process.platform === 'win32' ? copy.realDir.toLowerCase() : copy.realDir
  return `${copy.scope}:${createHash('sha256').update(identity).digest('hex').slice(0, 16)}`
}

/** One entry of the Skill installer's own inventory (`skills list --json`). */
export interface InventoryEntry {
  name: string
  path: string | null
  scope: Scope
  agents: { id: string; name: string }[]
}

/** Tolerant read of the installer's inventory: entries that do not look right are dropped. */
export function parseInventory(text: string, scope: Scope): InventoryEntry[] | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(data)) return null
  const entries: InventoryEntry[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.name !== 'string') continue
    const ids = Array.isArray(record.agentIds) ? record.agentIds.filter((id): id is string => typeof id === 'string') : []
    const names = Array.isArray(record.agents) ? record.agents.filter((name): name is string => typeof name === 'string') : []
    entries.push({
      name: record.name,
      path: typeof record.path === 'string' ? record.path : null,
      scope: record.scope === 'global' || record.scope === 'project' ? record.scope : scope,
      // Names are paired with ids before unsafe ids are dropped, so a dropped id never shifts them.
      agents: ids.map((id, index) => ({ id, name: names.length === ids.length ? names[index]! : id })).filter((agent) => isAgentId(agent.id))
    })
  }
  return entries
}

/** Agent ids are passed as command arguments, so only the installer's own spelling is accepted. */
export function isAgentId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)
}

function samePath(a: string, b: string): boolean {
  const left = safeReal(a)
  const right = safeReal(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function safeReal(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

export interface SkillInventory {
  global: InventoryEntry[] | null
  project: InventoryEntry[] | null
}

export function describeCopies(
  found: FoundCopy[],
  bundled: Buffer | null,
  cliVersion: string | null,
  inventory: SkillInventory,
  redact: (text: string) => string
): SkillCopy[] {
  const foldersByScope: Record<Scope, Set<string>> = { global: new Set(), project: new Set() }
  for (const copy of found) for (const folder of copy.folders) foldersByScope[copy.scope].add(folder)
  return found.map((copy) => {
    const entries = inventory[copy.scope]
    const entry = entries?.find((candidate) => candidate.name.toLowerCase() === SKILL_NAME && candidate.path !== null && samePath(candidate.path, copy.realDir))
    const other: Scope = copy.scope === 'global' ? 'project' : 'global'
    return {
      key: copyKey(copy),
      scope: copy.scope,
      location: redact(copy.realDir),
      folders: [...copy.folders].sort(),
      // A loaded inventory that does not list this folder: the installer links no agent to it.
      // That is not proof nobody reads it. An agent with its own skills folder can hold a real copy here.
      agents: entries === null ? null : (entry?.agents ?? []),
      ...classifyCopy(copy, bundled, cliVersion),
      overlap: copy.folders.some((folder) => foldersByScope[other].has(folder))
    }
  })
}
