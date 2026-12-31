// The line above the tabs: the installed release, one word on its health, and the one Refresh
// for whichever tab is open. Written the way OrcaCompass writes itself: the name, then the
// version in the code face.
import { Badge, Code, IconButton, read, Row, Text } from 'orca'
import { describeChanges } from '../shared/settings.ts'
import type { InstallState } from '../shared/types.ts'
import { STATUS_LABEL, type Tone } from './format.ts'
import {
  draft,
  historyBusy,
  installBusy,
  installState,
  loadInstall,
  loadOverview,
  loadRouting,
  loadSettings,
  operation,
  outdatedKeys,
  overviewBusy,
  settingsBusy,
  snapshot,
  type TabId
} from './state.ts'

/** The one-word answer to "is my installation fine?". */
export function headline(state: InstallState): { tone: Tone; label: string } {
  const { cli, skills } = state
  if (cli.status === 'missing') return { tone: 'neutral', label: 'Not installed' }
  if (cli.status === 'conflict' || cli.status === 'unreadable') return { tone: 'danger', label: STATUS_LABEL[cli.status] }
  const outdated = outdatedKeys(state).length
  if (outdated) return { tone: 'warning', label: outdated === 1 ? '1 update' : `${outdated} updates` }
  if (skills.some((copy) => copy.status !== 'current')) return { tone: 'warning', label: 'Check Skills' }
  if (skills.length === 0) return { tone: 'warning', label: 'No Skill' }
  return state.update.latest === null ? { tone: 'neutral', label: 'Installed' } : { tone: 'success', label: 'Up to date' }
}

/** What Refresh reads again on each tab, and when it has to wait. */
function refresh(tab: TabId): { tooltip: string; disabled: boolean; run: () => unknown } {
  if (tab === 'overview') return { tooltip: 'Read agents and usage again', disabled: read(overviewBusy), run: loadOverview }
  if (tab === 'routing') return { tooltip: 'Read routes and workers again', disabled: read(overviewBusy) || read(historyBusy), run: loadRouting }
  if (tab === 'settings') {
    const base = read(snapshot)
    const values = read(draft)
    const dirty = base !== null && values !== null && describeChanges(base.values, values).length > 0
    return { tooltip: dirty ? 'Save or discard your changes first' : 'Read the settings again', disabled: read(settingsBusy) !== null || dirty, run: loadSettings }
  }
  return { tooltip: 'Read again what is installed', disabled: read(installBusy) !== null || read(operation)?.status === 'running', run: () => loadInstall(false) }
}

export function Masthead({ tab }: { tab: TabId }) {
  const state = read(installState)
  const version = state ? (state.cli.reportedVersion ?? state.cli.installedVersion) : null
  const status = state ? headline(state) : null
  const again = refresh(tab)
  return (
    <Row justify="between" align="center" gap="xs">
      <Row gap="xs" align="center" wrap>
        <Text weight="semibold">OrcaCompass</Text>
        {version ? <Code>{version}</Code> : null}
        {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
      </Row>
      <IconButton icon="refresh" label="Refresh" tooltip={again.tooltip} size="sm" variant="ghost" disabled={again.disabled} onPress={again.run} />
    </Row>
  )
}
