// The machine the worker runs on, as one injectable value so tests use temporary profiles.
import { homedir } from 'node:os'
import { createRunner, type Runner } from './exec.ts'

export interface System {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  home: string
  run: Runner
  now: () => number
}

export function realSystem(): System {
  return {
    platform: process.platform,
    env: { ...(process.env as Record<string, string | undefined>) },
    home: homedir(),
    run: createRunner(process.platform),
    now: () => Date.now()
  }
}

/** The search path, whichever case the variable has (Windows spells it `Path`). */
export function searchPath(env: Record<string, string | undefined>): string {
  for (const [key, value] of Object.entries(env)) if (key.toUpperCase() === 'PATH' && value) return value
  return ''
}
