// Scenarios for `orca plugin check`: the panel drawn once per state, with every worker request
// answered from synthetic fixtures so a check never reads the real profile or starts a process.
import { defineCheck, type CheckScenario } from 'orca/testing'
import { workspaceContext } from './fixtures/panel-harness.ts'
import {
  capabilities,
  cleanInstall,
  conflictInstall,
  healthyInstall,
  history,
  noNodeInstall,
  overview,
  partlyFailedOperation,
  plan,
  remoteInstall,
  routePreview,
  settingsPreview,
  settingsSnapshot,
  staleCliInstall,
  staleProjectInstall,
  updateInfo,
  workerDetail,
  WORKSPACE_A
} from './fixtures/views.ts'
import type { InstallState } from './shared/types.ts'

const ok = <T>(value: T) => ({ ok: true as const, value })

/** Every request the panel can send, so none falls through to the real worker. */
function scenario(install: InstallState, tab?: string): CheckScenario {
  return {
    results: { 'workspace.readContext': workspaceContext(WORKSPACE_A) },
    requests: {
      'install.state': install,
      'install.check': ok(updateInfo({ latest: '1.2.0', source: 'checked-now' })),
      'install.plan': ok(plan()),
      'install.retry': ok(plan()),
      'install.run': ok(partlyFailedOperation()),
      'install.wait': ok({ operation: partlyFailedOperation(), revision: 1 }),
      'install.cancel': ok(partlyFailedOperation()),
      'compass.capabilities': capabilities(),
      'compass.overview': ok(overview()),
      'settings.read': ok(settingsSnapshot()),
      'settings.preview': ok(settingsPreview()),
      'settings.save': ok({ snapshot: settingsSnapshot(), notes: ['Routing preferences saved.'] }),
      'route.preview': ok(routePreview('ok')),
      'history.read': history(),
      'history.detail': ok(workerDetail())
    },
    ...(tab ? { persisted: { plugin: { tab } } } : {})
  }
}

export default defineCheck({
  clean: scenario(cleanInstall()),
  noNode: scenario(noNodeInstall()),
  healthy: scenario(healthyInstall()),
  staleProject: scenario(staleProjectInstall()),
  staleCli: scenario(staleCliInstall()),
  conflict: scenario(conflictInstall()),
  remote: scenario(remoteInstall()),
  agents: scenario(healthyInstall(), 'overview'),
  routing: scenario(healthyInstall(), 'routing'),
  settings: scenario(healthyInstall(), 'settings')
})
