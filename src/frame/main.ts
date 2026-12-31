// Compass Companion's panel: a page of its own inside Orca's sidebar. It only draws and asks;
// src/worker.ts does the work. This file is the only one that touches the page or `window.orca`.
import { App, type Bridge, type WorkspaceContext } from './app.ts'
import { draw } from './dom.ts'
import { panel } from './views/shell.ts'

const TAB_KEY = 'compass-companion.tab'

const bridge: Bridge = {
  request: (name, input, timeoutMs) => orca.plugin.request(name as never, input as never, { timeoutMs }) as never,
  readContext: async () => (orca.host.has('workspace.readContext') ? ((await orca.host.call('workspace.readContext', {})) as WorkspaceContext) : null),
  onWorkspaceChanged: (handler) => void orca.on('workspace.changed', (payload) => handler((payload as { context?: WorkspaceContext }).context ?? null)),
  loadTab: () => {
    try {
      return localStorage.getItem(TAB_KEY)
    } catch {
      return null
    }
  },
  saveTab: (tab) => {
    try {
      localStorage.setItem(TAB_KEY, tab)
    } catch {
      // Without storage the panel simply opens on Install next time.
    }
  }
}

const root = document.getElementById('app')!
const app = new App(bridge, Date.now())
let queued = false
const render = (): void => {
  queued = false
  try {
    draw(root, panel(app))
  } catch (error) {
    // A drawing fault must not leave a half-drawn page that looks like it is still loading.
    console.error(error)
    const note = document.createElement('p')
    note.className = 'fault'
    note.setAttribute('role', 'alert')
    note.textContent = `Compass Companion could not draw this view: ${error instanceof Error ? error.message : String(error)}`
    root.replaceChildren(note)
  }
}
app.subscribe(() => {
  if (queued) return
  queued = true
  queueMicrotask(render)
})
render()
app.start()
// Relative times ("5 min ago") move on without anything being read again.
setInterval(() => app.set({ now: Date.now() }), 30_000)
