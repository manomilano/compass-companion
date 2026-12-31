// The panel <-> worker contract, declared once: src/frame/app.ts and src/worker.ts both read it.
import type { SettingsDraft } from './shared/settings.ts'
import type {
  Axis,
  Capabilities,
  InstallState,
  ModelRanking,
  OperationState,
  Overview,
  Plan,
  PlanRequest,
  Result,
  RoutePreview,
  RoutePreviewRequest,
  SettingsPreview,
  SettingsSnapshot,
  UpdateInfo,
  WorkerDetail,
  WorkerHistory
} from './shared/types.ts'

declare module 'orca' {
  interface PluginRequests {
    /** Reads what is installed. `inventory` also asks the Skill installer which agents use each copy. */
    'install.state': { input: { inventory?: boolean }; output: InstallState }
    /** Asks npm for the latest release now; only sent from the person's own press. */
    'install.check': { input: { confirmed: boolean }; output: Result<UpdateInfo> | { confirm: true } }
    'install.plan': { input: PlanRequest; output: Result<Plan> }
    'install.retry': { input: { operationId: string }; output: Result<Plan> }
    /** Runs a plan the person confirmed. */
    'install.run': { input: { planId: string }; output: Result<OperationState> }
    'install.wait': { input: { operationId: string; revision: number }; output: Result<{ operation: OperationState; revision: number }> }
    'install.cancel': { input: { operationId: string }; output: Result<OperationState> }
    'compass.capabilities': { output: Capabilities }
    'compass.overview': { output: Result<Overview> }
    'settings.read': { output: Result<SettingsSnapshot> }
    /** The settings file's fingerprint only, to notice a change made outside the panel. Read-only. */
    'settings.mark': { output: { mark: string | null } }
    'settings.preview': { input: { draft: SettingsDraft }; output: Result<SettingsPreview> }
    'settings.save': { input: { draft: SettingsDraft; fingerprint: string }; output: Result<{ snapshot: SettingsSnapshot; notes: string[] }> }
    /** Always a dry run: nothing is reserved and no worker is launched. */
    'route.preview': { input: RoutePreviewRequest; output: Result<RoutePreview> }
    /** The models this computer can route to, in OrcaCompass's order on one axis. Read-only. */
    'models.read': { input: { axis: Axis }; output: Result<ModelRanking> }
    /** Orca's newest workers, joined with the routes of the last status read. Read-only. */
    'history.read': { output: WorkerHistory }
    /** The model one worker ran with, asked when its row is opened. */
    'history.detail': { input: { dispatchId: string }; output: Result<WorkerDetail> }
  }
}
