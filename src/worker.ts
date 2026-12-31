// The plugin's worker: a separate Node.js process on the Orca host. It is the only part that
// reads the disk or starts a process, and everything it returns is validated and redacted.
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol.ts'
import { Compass } from './worker/compass.ts'
import { Operations } from './worker/ops.ts'
import { OrcaWorkers } from './worker/orca.ts'
import { createRedactor, redactDeep } from './worker/redact.ts'
import { InstallReader } from './worker/state.ts'
import { realSystem, type System } from './worker/system.ts'
import { activeWorkspace, knownWorkspaces, type WorkspaceHost } from './worker/workspace.ts'

export const PLUGIN_VERSION = '0.1.0'

let stop: (() => void) | null = null

/** Wires the handlers to a system; tests pass a temporary profile and a recorded runner. */
export function wire(orca: OrcaWorkerApi, sys: System): void {
  const redact = createRedactor(sys.home)
  const compass = new Compass(sys, redact)
  const reader = new InstallReader(sys, compass, redact, PLUGIN_VERSION)
  const workspace = () => activeWorkspace(orca.host as unknown as WorkspaceHost)
  const operations = new Operations(sys, compass, reader, redact, workspace)
  const workers = new OrcaWorkers(sys, redact, () => knownWorkspaces(orca.host as unknown as WorkspaceHost))
  const clean = <T>(value: T): T => redactDeep(value, redact)
  stop = () => operations.shutdown()

  orca.panels.handle('install.state', async (input, { signal }) => {
    const active = await workspace()
    // The installer is only asked when the person pressed for it, never while it may be writing.
    if (input?.inventory && !operations.isBusy()) await reader.loadInventory(active, signal)
    return clean((await reader.read(active, signal)).state)
  })
  orca.panels.handle('install.check', async (input, { signal }) => {
    // Preferences may have changed in a terminal since the panel last read them.
    if (input?.confirmed !== true) {
      const { configuredMode } = await compass.updatePreference(signal)
      if (configuredMode !== 'notify' && configuredMode !== 'auto') return { confirm: true as const }
    }
    return clean(await compass.checkForUpdates(signal))
  })
  orca.panels.handle('install.plan', async (input, { signal }) => clean(await operations.createPlan(input, signal)))
  orca.panels.handle('install.retry', (input) => clean(operations.retryPlan(input.operationId)))
  orca.panels.handle('install.run', async (input) => clean(await operations.start(input.planId)))
  orca.panels.handle('install.wait', async (input, { signal }) => clean(await operations.wait(input.operationId, input.revision, 25_000, signal)))
  orca.panels.handle('install.cancel', (input) => clean(operations.cancel(input.operationId)))
  orca.panels.handle('compass.capabilities', async (_input, { signal }) => clean(await compass.capabilities(signal)))
  orca.panels.handle('compass.overview', async (_input, { signal }) => clean(await compass.overview(signal)))
  orca.panels.handle('settings.read', async (_input, { signal }) => clean(await compass.settings(signal)))
  orca.panels.handle('settings.mark', async (_input, { signal }) => clean(await compass.settingsMark(signal)))
  orca.panels.handle('settings.preview', async (input, { signal }) => clean(await compass.previewSettings(input.draft, signal)))
  orca.panels.handle('settings.save', async (input, { signal }) => {
    if (operations.isBusy()) return { ok: false as const, error: { code: 'busy' as const, message: 'An installation is running. Save again when it has finished.' } }
    return clean(await compass.saveSettings(input.draft, input.fingerprint, signal))
  })
  orca.panels.handle('route.preview', async (input, { signal }) => clean(await compass.routePreview(input, signal)))
  orca.panels.handle('models.read', async (input, { signal }) => clean(await compass.ranking(input?.axis, signal)))
  orca.panels.handle('history.read', async (_input, { signal }) => clean(await workers.history(compass.lastReservations, signal)))
  orca.panels.handle('history.detail', async (input, { signal }) => clean(await workers.detail(input?.dispatchId, signal)))
}

export default function activate(orca: OrcaWorkerApi): void {
  wire(orca, realSystem())
}

export function deactivate(): void {
  stop?.()
  stop = null
}
