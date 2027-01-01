// Compass Companion's panel: a page of its own inside Orca's sidebar. It only draws and asks;
// src/worker.ts does the work. This file is the only one that touches the page or `window.orca`.
import { App, type Bridge, type WorkspaceContext } from './app.ts'
import { draw } from './dom.ts'
import { panel } from './views/shell.ts'

const bridge: Bridge = {
  request: (name, input, timeoutMs) => orca.plugin.request(name as never, input as never, { timeoutMs }) as never,
  readContext: async () => (orca.host.has('workspace.readContext') ? ((await orca.host.call('workspace.readContext', {})) as WorkspaceContext) : null),
  onWorkspaceChanged: (handler) => void orca.on('workspace.changed', (payload) => handler((payload as { context?: WorkspaceContext }).context ?? null)),
  // Only Orca's desktop app can hand a page to the browser, and only from a press in this page.
  open: orca.shell
    ? async (url) => {
        const answer = await orca.shell!.openExternal(url)
        return answer.opened ? 'opened' : answer.reason === 'cancelled' ? 'cancelled' : 'failed'
      }
    : undefined,
  copy: async (text) => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // A panel page may be denied the clipboard API; the older command still works in most hosts.
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
      document.body.append(area)
      area.select()
      try {
        return document.execCommand('copy')
      } catch {
        return false
      } finally {
        area.remove()
      }
    }
  }
}

const root = document.getElementById('app')!
const app = new App(bridge, Date.now())
let queued = false
let lastReview: unknown = null
let lastWorker: string | null = null
let lastModel: string | null = null
const render = (): void => {
  queued = false
  try {
    draw(root, panel(app))
    const review = app.state.plan ?? app.state.planError ?? app.state.confirmCheck
    if (review && review !== lastReview) {
      const target = root.querySelector<HTMLElement>('.tab-body .plan, .tab-body .callout')
      target?.scrollIntoView({ block: 'start' })
      target?.setAttribute('tabindex', '-1')
      target?.focus({ preventScroll: true })
    }
    lastReview = review
    if (app.state.workerFocus && lastWorker !== app.state.workerFocus) root.querySelector('.worker-detail')?.scrollIntoView({ block: 'nearest' })
    lastWorker = app.state.workerFocus
    if (app.state.modelFocus && lastModel !== app.state.modelFocus) root.querySelector('.model-detail')?.scrollIntoView({ block: 'nearest' })
    lastModel = app.state.modelFocus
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
// Keep relative times current. The app gates the much less frequent status read.
const tick = () => app.tick(Date.now(), document.visibilityState === 'visible')
setInterval(tick, 30_000)
document.addEventListener('visibilitychange', tick)
// Settings changed by an agent or in a terminal show up here on their own: a cheap look every few
// seconds while the panel is in view, and at once when it comes back into view.
const watch = () => void app.watchSettings(document.visibilityState === 'visible')
setInterval(watch, 5_000)
document.addEventListener('visibilitychange', watch)
