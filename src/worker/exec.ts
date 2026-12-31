// Process execution for the worker: fixed executables, argument arrays, no shell interpolation.
import { spawn } from 'node:child_process'

export interface RunOptions {
  cwd?: string
  env?: Record<string, string | undefined>
  /** Written to stdin, which is then closed. */
  input?: string
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputBytes?: number
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  cancelled: boolean
  truncated: boolean
  /** Set when the process could not be started at all. */
  error: string | null
  durationMs: number
}

export type Runner = (file: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>

export const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_OUTPUT = 8 * 1024 * 1024

// Windows command shims (.cmd) only run through cmd.exe, which has no escape for a double quote
// inside a quoted argument and expands %NAME% and !NAME! even there. Rather than escape, refuse
// everything outside a small alphabet: every argument this plugin passes is from a fixed table or
// a validated identifier, so a refusal here is a bug or an attack, never a normal request.
const CMD_SAFE = /^[A-Za-z0-9 _@=.,:+~()\\/-]+$/

export function isCommandShim(file: string): boolean {
  return /\.(cmd|bat)$/i.test(file)
}

export function quoteForCmd(token: string): string {
  if (!CMD_SAFE.test(token) || token.endsWith('\\')) {
    throw new Error('refused an argument that cannot be passed safely through cmd.exe')
  }
  return `"${token}"`
}

/** The single `/c` argument for cmd.exe: the outer quotes are the pair `/s` strips. */
export function cmdLine(file: string, args: readonly string[]): string {
  return `"${[file, ...args].map(quoteForCmd).join(' ')}"`
}

/** A display form of a command for a person to read or copy. Never executed. */
export function displayCommand(name: string, args: readonly string[]): string {
  return [name, ...args].map((part) => (/^[A-Za-z0-9_@=.,:+~\\/-]+$/.test(part) ? part : `"${part}"`)).join(' ')
}

function killTree(pid: number | undefined, platform: NodeJS.Platform, env: Record<string, string | undefined>): void {
  if (pid === undefined) return
  try {
    if (platform === 'win32') {
      // The child may be cmd.exe; /T also ends what it started.
      const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR ?? 'C:\\Windows'
      spawn(`${root}\\System32\\taskkill.exe`, ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
    } else {
      process.kill(-pid, 'SIGTERM')
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          // already gone
        }
      }, 2000).unref()
    }
  } catch {
    // already gone
  }
}

export function createRunner(platform: NodeJS.Platform = process.platform): Runner {
  return (file, args, options = {}) =>
    new Promise<RunResult>((resolve) => {
      const started = Date.now()
      const env = options.env ?? (process.env as Record<string, string | undefined>)
      const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT
      const done = (partial: Partial<RunResult>) =>
        resolve({ code: null, stdout: '', stderr: '', timedOut: false, cancelled: false, truncated: false, error: null, durationMs: Date.now() - started, ...partial })

      if (options.signal?.aborted) return done({ cancelled: true })

      let command = file
      let argv: string[] = [...args]
      let verbatim = false
      try {
        if (platform === 'win32' && isCommandShim(file)) {
          command = env.ComSpec ?? env.COMSPEC ?? 'cmd.exe'
          argv = ['/d', '/s', '/c', cmdLine(file, args)]
          verbatim = true
        }
      } catch (error) {
        return done({ error: error instanceof Error ? error.message : String(error) })
      }

      let child: ReturnType<typeof spawn>
      try {
        child = spawn(command, argv, {
          cwd: options.cwd,
          env: env as NodeJS.ProcessEnv,
          windowsHide: true,
          windowsVerbatimArguments: verbatim,
          detached: platform !== 'win32',
          stdio: ['pipe', 'pipe', 'pipe']
        })
      } catch (error) {
        return done({ error: error instanceof Error ? error.message : String(error) })
      }

      const out: Buffer[] = []
      const err: Buffer[] = []
      let outBytes = 0
      let errBytes = 0
      let truncated = false
      let timedOut = false
      let cancelled = false
      let settled = false

      const stop = () => killTree(child.pid, platform, env)
      const timer = setTimeout(() => {
        timedOut = true
        stop()
      }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      const onAbort = () => {
        cancelled = true
        stop()
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const finish = (partial: Partial<RunResult>) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        done({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut, cancelled, truncated, ...partial })
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        outBytes += chunk.length
        if (outBytes <= limit) out.push(chunk)
        else if (!truncated) {
          truncated = true
          stop()
        }
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        errBytes += chunk.length
        if (errBytes <= 256 * 1024) err.push(chunk)
      })
      child.on('error', (error) => finish({ error: error.message }))
      child.on('close', (code) => finish({ code }))
      child.stdin?.on('error', () => {})
      child.stdin?.end(options.input ?? '')
    })
}
