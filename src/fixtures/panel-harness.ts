// Test harness for the panel: a stand-in host whose worker answers come from synthetic fixtures
// and which records every plugin.request the panel sends, in order.
import { mockHost, mount, type MockRequests, type TestPanel } from 'orca/testing'
import * as panelModule from '../panel.tsx'
import { capabilities, healthyInstall, history, WORKSPACE_A } from './views.ts'

export interface Sent {
  name: string
  input: unknown
}

export interface Opened {
  panel: TestPanel
  sent: Sent[]
  /** Names of the requests sent so far, in order. */
  names(): string[]
  /** Inputs of every request with this name. */
  inputs(name: string): unknown[]
}

export function workspaceContext(workspaceId: string) {
  return { workspaceId, branch: 'main', displayName: 'sample-project', terminals: [] }
}

/** A promise settled from outside, to hold a worker answer back until the test releases it. */
export function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

export async function open(options: { requests?: MockRequests; tab?: string; workspaceId?: string | null } = {}): Promise<Opened> {
  const sent: Sent[] = []
  const answers: MockRequests = {
    'install.state': healthyInstall(options.workspaceId ?? WORKSPACE_A),
    'compass.capabilities': capabilities(),
    'history.read': history(),
    ...options.requests
  }
  // Wrap every answer so the request is recorded before it is answered.
  const requests: Record<string, unknown> = {}
  for (const [name, answer] of Object.entries(answers)) {
    requests[name] = (input: unknown) => {
      sent.push({ name, input })
      return typeof answer === 'function' ? (answer as (input: unknown) => unknown)(input) : answer
    }
  }
  const host = mockHost({
    requests: requests as MockRequests,
    results: { 'workspace.readContext': options.workspaceId === null ? null : workspaceContext(options.workspaceId ?? WORKSPACE_A) }
  })
  const panel = await mount(panelModule, { host, ...(options.tab ? { persisted: { plugin: { tab: options.tab } } } : {}) })
  return {
    panel,
    sent,
    names: () => sent.map((item) => item.name),
    inputs: (name) => sent.filter((item) => item.name === name).map((item) => item.input)
  }
}

/** Whether some element Orca draws now reads like this. Unselected tabs and closed sections do not count. */
export function sees(panel: TestPanel, text: string | RegExp): boolean {
  return panel.find({ text }) !== null
}

/** The words of every element Orca draws now, one element per line. */
export function screen(panel: TestPanel): string {
  return panel
    .findAll({})
    .map((element) => [element.label, element.text].filter(Boolean).join(' '))
    .join('\n')
}

/** Resolves when `check` holds, letting queued answers land; fails after a short wait. */
export async function until(panel: TestPanel, check: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
    await panel.rerender()
  }
  throw new Error(`Timed out waiting for: ${what}`)
}
