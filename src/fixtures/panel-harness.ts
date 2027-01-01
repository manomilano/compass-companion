// Test harness for the panel: the real state, actions and views on a stand-in bridge whose worker
// answers come from synthetic fixtures. It records every request the panel sends, in order, and
// reads the view tree the page would be drawn from, so no browser is involved.
import { App, type Bridge, type WorkspaceContext } from '../frame/app.ts'
import { panel as view } from '../frame/views/shell.ts'
import { textOf, walk, type VNode } from '../frame/vnode.ts'
import type { Axis } from '../shared/types.ts'
import { capabilities, healthyInstall, history, NOW, overview, ranking, settingsSnapshot, WORKSPACE_A } from './views.ts'

export interface Sent {
  name: string
  input: unknown
}

type Answer = unknown | ((input: unknown) => unknown)
type Match = string | RegExp

export interface Opened {
  app: App
  sent: Sent[]
  /** Every text a Copy button put on the clipboard. */
  copied: string[]
  /** Every page a link asked the browser for. */
  opened: string[]
  /** Names of the requests sent so far, in order. */
  names(): string[]
  /** Inputs of every request with this name. */
  inputs(name: string): unknown[]
  /** The view tree as it is now. */
  tree(): VNode
  /** Whether some element drawn now reads like this: all of its text for a string, any text for a pattern. */
  sees(text: Match): boolean
  /** A button by its words or its accessible name; null when it is not drawn. */
  button(text: Match): VNode | null
  /** Presses a button. Fails when it is not drawn or is disabled, as a person could not press it. */
  press(text: Match): Promise<void>
  /** Ticks or clears the checkbox or switch with this label. */
  toggle(label: Match): Promise<void>
  /** Whether the checkbox or switch with this label is on. */
  checked(label: Match): boolean
  /** Picks a value in the select with this label. */
  choose(label: Match, value: string): Promise<void>
  /** Row keys of the table with this name; fails when the table is not drawn. */
  rows(label: string): string[]
  /** Cell texts of one row, in column order. */
  cells(label: string, key: string): string[]
  /** Makes exactly these rows selected, by pressing rows or their checkboxes as a person would. */
  selectRows(label: string, keys: string[]): Promise<void>
  /** A note by its title; null when it is not drawn. */
  titled(title: Match): VNode | null
  /** Changes the focused workspace, as Orca's `workspace.changed` does. */
  focusWorkspace(context: WorkspaceContext): void
  /** Lets queued worker answers land. */
  settle(): Promise<void>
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

const fits = (text: string, match: Match): boolean => (typeof match === 'string' ? text.trim() === match : match.test(text))

export async function open(options: { requests?: Record<string, Answer>; tab?: string; workspaceId?: string | null; clipboard?: boolean; browser?: 'opened' | 'cancelled' | 'failed' | null } = {}): Promise<Opened> {
  const sent: Sent[] = []
  const copied: string[] = []
  const opened: string[] = []
  const answers: Record<string, Answer> = {
    'install.state': healthyInstall(options.workspaceId ?? WORKSPACE_A),
    'compass.capabilities': capabilities(),
    'history.read': history(),
    'compass.overview': { ok: true, value: overview() },
    'settings.read': { ok: true, value: settingsSnapshot() },
    'settings.mark': { mark: settingsSnapshot().fingerprint },
    'models.read': (input: unknown) => ({ ok: true, value: ranking((input as { axis: Axis }).axis) }),
    ...options.requests
  }
  let pending = 0
  let changed: ((context: WorkspaceContext) => void) | null = null
  const bridge: Bridge = {
    request: (async (name: string, input: unknown) => {
      // Recorded before it is answered, so a request that never returns still counts as sent.
      sent.push({ name, input })
      if (!(name in answers)) throw Object.assign(new Error(`no answer for ${name}`), { code: 'unknown_method' })
      pending += 1
      try {
        const answer = answers[name]
        return await (typeof answer === 'function' ? (answer as (input: unknown) => unknown)(input) : answer)
      } finally {
        pending -= 1
      }
    }) as Bridge['request'],
    readContext: async () => (options.workspaceId === null ? null : workspaceContext(options.workspaceId ?? WORKSPACE_A)),
    onWorkspaceChanged: (handler) => {
      changed = handler
    },
    // `browser: null` is an Orca without a browser to hand a page to.
    ...(options.browser === null
      ? {}
      : {
          open: async (url: string) => {
            opened.push(url)
            return options.browser ?? 'opened'
          }
        }),
    // A page that is refused the clipboard answers false.
    copy: async (text) => {
      if (options.clipboard === false) return false
      copied.push(text)
      return true
    }
  }
  const app = new App(bridge, NOW)

  const tree = (): VNode => view(app)
  const all = (): VNode[] => walk(tree())
  const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
  /** Waits until no request is in flight for a few turns in a row; a held-back answer ends the wait. */
  const settle = async (): Promise<void> => {
    let quiet = 0
    for (let turns = 0; turns < 60 && quiet < 3; turns += 1) {
      await turn()
      quiet = pending === 0 ? quiet + 1 : 0
    }
  }
  const button = (text: Match): VNode | null =>
    all().find((node) => node.tag === 'button' && (fits(textOf(node), text) || (typeof node.props['aria-label'] === 'string' && fits(node.props['aria-label'], text)))) ?? null
  const control = (label: Match, tag: string): VNode => {
    // A control is named by the caption beside it, not by the choices inside it.
    const caption = (node: VNode): string => node.children.filter((child): child is VNode => typeof child !== 'string' && child.tag === 'span').map((child) => textOf(child)).join(' ')
    const holder = all().find((node) => node.tag === 'label' && fits(caption(node), label) && walk(node).some((inner) => inner.tag === tag))
    if (!holder) throw new Error(`no ${tag} labelled ${String(label)}`)
    return walk(holder).find((inner) => inner.tag === tag)!
  }
  const tableOf = (label: string): VNode => {
    const found = all().find((node) => node.tag === 'table' && node.props['aria-label'] === label)
    if (!found) throw new Error(`no table named ${label}`)
    return found
  }
  const rowsOf = (label: string): VNode[] => walk(tableOf(label)).filter((node) => node.tag === 'tr' && typeof node.props['data-row'] === 'string')
  const fire = (node: VNode, name: string, event: unknown = {}): void => {
    if (node.props.disabled === true) throw new Error(`${node.tag} is disabled`)
    const handler = node.props[name]
    if (typeof handler !== 'function') throw new Error(`${node.tag} has no ${name}`)
    ;(handler as (event: unknown) => void)(event)
  }

  app.start()
  if (options.tab) app.openTab(options.tab as Parameters<App['openTab']>[0])
  await settle()

  return {
    app,
    sent,
    copied,
    opened,
    names: () => sent.map((item) => item.name),
    inputs: (name) => sent.filter((item) => item.name === name).map((item) => item.input),
    tree,
    sees: (text) => all().some((node) => (typeof text === 'string' ? textOf(node).trim() === text : node.children.some((child) => typeof child === 'string' && text.test(child)) || text.test(textOf(node)))),
    button,
    press: async (text) => {
      const found = button(text)
      if (!found) throw new Error(`no button ${String(text)}`)
      fire(found, 'onclick')
      await settle()
    },
    toggle: async (label) => {
      const input = control(label, 'input')
      fire(input, 'onchange', { target: { checked: input.props.checked !== true } })
      await settle()
    },
    checked: (label) => control(label, 'input').props.checked === true,
    choose: async (label, value) => {
      fire(control(label, 'select'), 'onchange', { target: { value } })
      await settle()
    },
    rows: (label) => rowsOf(label).map((row) => row.props['data-row'] as string),
    cells: (label, key) => {
      const row = rowsOf(label).find((item) => item.props['data-row'] === key)
      if (!row) throw new Error(`no row ${key} in ${label}`)
      return row.children.filter((cell): cell is VNode => typeof cell !== 'string' && cell.tag === 'td' && cell.props.class !== 'tick').map((cell) => textOf(cell))
    },
    selectRows: async (label, keys) => {
      // One row at a time, re-reading the tree: each press changes what the next one sees.
      for (const key of rowsOf(label).map((row) => row.props['data-row'] as string)) {
        const row = rowsOf(label).find((item) => item.props['data-row'] === key)!
        if ((row.props['aria-selected'] === 'true') === keys.includes(key)) continue
        const box = walk(row).find((node) => node.tag === 'input')
        if (box) fire(box, 'onchange', { target: { checked: keys.includes(key) } })
        else fire(row, 'onclick')
        await settle()
      }
    },
    titled: (title) => all().find((node) => typeof node.props['aria-label'] === 'string' && /callout/.test(String(node.props.class)) && fits(node.props['aria-label'], title)) ?? null,
    focusWorkspace: (context) => changed?.(context),
    settle
  }
}
