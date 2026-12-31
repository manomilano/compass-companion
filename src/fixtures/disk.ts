// Test-only helpers for the disk-reading worker modules. Everything here is synthetic: temporary
// folders, invented versions and a stand-in runner. Nothing reads the real profile or starts the
// real tools. Not part of the built plugin.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import type { RunResult } from '../worker/exec.ts'
import type { System } from '../worker/system.ts'

const created: string[] = []

/** A fresh temporary folder, as its real path so comparisons with scanned paths hold. */
export function tempDir(label: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `companion-test-${label}-`)))
  created.push(dir)
  return dir
}

/** Removes every folder `tempDir` made. Safe to call more than once. */
export function cleanupTemp(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
}

export function writeFile(path: string, content: string | Buffer = ''): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

/** The file name a command has on this platform's search path. */
export function commandFile(name: string): string {
  if (process.platform !== 'win32') return name
  return name === 'node' ? 'node.exe' : `${name}.cmd`
}

/** A command on the search path that is never executed: the stand-in runner answers for it. */
export function placeCommand(dir: string, name: string): string {
  return writeFile(join(dir, commandFile(name)), 'synthetic fixture, never executed\n')
}

/** A synthetic OrcaCompass package folder: metadata, an entry file and, optionally, its Skill. */
export function placePackage(dir: string, version: string | null, options: { entry?: boolean; skill?: string } = {}): string {
  writeFile(join(dir, 'package.json'), JSON.stringify(version === null ? { name: 'orcacompass' } : { name: 'orcacompass', version }))
  if (options.entry !== false) writeFile(join(dir, 'dist', 'cli.js'), '// synthetic fixture\n')
  if (options.skill !== undefined) writeFile(join(dir, 'skills', 'orcacompass', 'SKILL.md'), options.skill)
  return dir
}

/** A global npm layout: the shim in `prefix`, the package beside it under node_modules. */
export function placeGlobalInstall(prefix: string, version: string | null, options: { entry?: boolean; skill?: string } = {}): { shim: string; packageDir: string } {
  const packageDir = placePackage(join(prefix, 'node_modules', 'orcacompass'), version, options)
  return { shim: placeCommand(prefix, 'orcacompass'), packageDir }
}

/** Links `path` to the folder `target`; false when this machine refuses to create links. */
export function linkDir(target: string, path: string): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
    return true
  } catch {
    return false
  }
}

export interface RunCall {
  file: string
  args: string[]
  cwd: string | undefined
  env: Record<string, string | undefined> | undefined
}

export type Answer = Partial<RunResult> | ((call: RunCall) => Partial<RunResult>)

export function result(partial: Partial<RunResult> = {}): RunResult {
  return { code: 0, stdout: '', stderr: '', timedOut: false, cancelled: false, truncated: false, error: null, durationMs: 1, ...partial }
}

/** The command a call is for, whatever the platform's file extension: `node`, `npm`, `orcacompass`. */
export function commandOf(file: string): string {
  return basename(file).replace(/\.(?:exe|cmd|bat|com)$/i, '').toLowerCase()
}

export interface FakeSystem extends System {
  calls: RunCall[]
}

/**
 * A stand-in machine. `answers` is keyed by command name; a command without an answer fails to
 * start, as a missing executable would.
 */
export function fakeSystem(options: { path?: string[]; home?: string; env?: Record<string, string | undefined>; answers?: Record<string, Answer>; pathKey?: string } = {}): FakeSystem {
  const calls: RunCall[] = []
  const answers = options.answers ?? {}
  return {
    platform: process.platform,
    env: { [options.pathKey ?? 'PATH']: (options.path ?? []).join(delimiter), PATHEXT: '.COM;.EXE;.BAT;.CMD', ...options.env },
    home: options.home ?? join(tmpdir(), 'companion-test-no-such-home'),
    now: () => 1_700_000_000_000,
    calls,
    run: async (file, args, runOptions) => {
      const call: RunCall = { file, args: [...args], cwd: runOptions?.cwd, env: runOptions?.env }
      calls.push(call)
      const answer = answers[commandOf(file)]
      if (answer === undefined) return result({ code: null, error: 'synthetic: no such executable' })
      return result(typeof answer === 'function' ? answer(call) : answer)
    }
  }
}

/** A synthetic Skill file stamped the way releases stamp it: in the route template. */
export function skillText(version: string | null, extra = ''): string {
  const stamp = version === null ? '' : ` --skill ${version}`
  return ['---', 'name: orcacompass', 'description: Synthetic fixture, not the real Skill.', '---', '', '# Sample Skill', '', `Run \`orcacompass route --tier daily${stamp} --json\` before delegating.`, extra, ''].join('\n')
}
