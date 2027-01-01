// SYNTHETIC FIXTURES. Every name, path, version and number below is invented for tests and
// check scenarios: no real agent, model, project, account or quota reading appears here.
import type {
  AgentView,
  Axis,
  AxisScore,
  Capabilities,
  CliState,
  InstallState,
  ModelRanking,
  OperationState,
  Overview,
  Plan,
  PlanStep,
  PoolView,
  RankedModel,
  ReservationView,
  RouteOption,
  RoutePreview,
  SettingsPreview,
  SettingsSnapshot,
  SkillCopy,
  StepOutcome,
  TierPick,
  UpdateInfo,
  WorkerDetail,
  WorkerEntry,
  WorkerHistory
} from '../shared/types.ts'

/** A fixed instant (2026-01-01T00:00:00Z) so rendered trees do not depend on the clock. */
export const NOW = 1_767_225_600_000
export const WORKSPACE_A = 'sample-workspace-a'
export const WORKSPACE_B = 'sample-workspace-b'
export const SAMPLE_PROJECT = 'sample-project'

export const EXAMPLE_AGENT = { id: 'example-agent', name: 'Example Agent' }
export const SAMPLE_CODER = { id: 'sample-coder', name: 'Sample Coder' }

export const GLOBAL_COPY_KEY = 'global-copy-1'
export const PROJECT_COPY_KEY = 'project-copy-1'

export function updateInfo(patch: Partial<UpdateInfo> = {}): UpdateInfo {
  return { configuredMode: 'notify', automaticOn: false, latest: null, lastCheckAt: null, lastError: null, source: 'none', available: false, ...patch }
}

function cli(patch: Partial<CliState> = {}): CliState {
  return {
    status: 'unknown',
    statusText: 'Installed. Press Check for updates to compare it with the latest release.',
    installs: [{ location: '~/sample-prefix/node_modules/orcacompass', version: '1.2.0', active: true, kind: 'global' }],
    installedVersion: '1.2.0',
    reportedVersion: '1.2.0',
    bundledSkillVersion: '1.2.0',
    ...patch
  }
}

export function globalCopy(patch: Partial<SkillCopy> = {}): SkillCopy {
  return {
    key: GLOBAL_COPY_KEY,
    scope: 'global',
    location: '~/.agents/skills/orcacompass',
    folders: ['.agents', '.example-agent'],
    agents: null,
    version: '1.2.0',
    status: 'current',
    statusText: 'Matches the Skill bundled with the installed CLI.',
    overlap: false,
    ...patch
  }
}

export function projectCopy(patch: Partial<SkillCopy> = {}): SkillCopy {
  return {
    key: PROJECT_COPY_KEY,
    scope: 'project',
    location: 'C:\\Users\\sample\\sample-project\\.sample-coder\\skills\\orcacompass',
    folders: ['.sample-coder'],
    agents: [SAMPLE_CODER],
    version: '1.1.0',
    status: 'stale',
    statusText: 'Older than the Skill bundled with the installed CLI (1.2.0).',
    overlap: false,
    ...patch
  }
}

function base(workspaceKey: string, patch: Partial<InstallState> = {}): InstallState {
  return {
    generatedAt: NOW,
    workspace: { key: workspaceKey, name: SAMPLE_PROJECT, location: 'local', note: null },
    prerequisites: [
      { name: 'node', found: true, version: '24.0.0', ok: true, note: null },
      { name: 'npm', found: true, version: '11.0.0', ok: true, note: null }
    ],
    cli: cli(),
    skills: [],
    knownAgents: null,
    inventoryNote: null,
    update: updateInfo(),
    pluginVersion: '0.1.0',
    warnings: [],
    ...patch
  }
}

/** A clean profile: Node.js and npm are present, OrcaCompass and its Skill are not. */
export function cleanInstall(workspaceKey = WORKSPACE_A): InstallState {
  return base(workspaceKey, {
    cli: cli({ status: 'missing', statusText: 'OrcaCompass is not installed.', installs: [], installedVersion: null, reportedVersion: null, bundledSkillVersion: null }),
    update: updateInfo({ configuredMode: null, automaticOn: null })
  })
}

/** A clean profile after the person asked for agent details: the installer knows two agents. */
export function cleanInstallWithAgents(workspaceKey = WORKSPACE_A): InstallState {
  return { ...cleanInstall(workspaceKey), knownAgents: [EXAMPLE_AGENT, SAMPLE_CODER] }
}

/** A clean profile without Node.js: nothing can be installed yet. */
export function noNodeInstall(workspaceKey = WORKSPACE_A): InstallState {
  return {
    ...cleanInstall(workspaceKey),
    prerequisites: [
      { name: 'node', found: false, version: null, ok: false, note: 'Node.js was not found. OrcaCompass needs Node.js 20 or newer.' },
      { name: 'npm', found: false, version: null, ok: false, note: 'npm was not found. It comes with Node.js.' }
    ]
  }
}

/** The CLI and one current global copy; agent details not loaded. */
export function healthyInstall(workspaceKey = WORKSPACE_A): InstallState {
  return base(workspaceKey, { skills: [globalCopy()] })
}

/** A stale project copy beside a current global copy, with agent details loaded. */
export function staleProjectInstall(workspaceKey = WORKSPACE_A): InstallState {
  return base(workspaceKey, {
    cli: cli({ status: 'current', statusText: 'Up to date with the latest release, 1.2.0 (checked just now).' }),
    update: updateInfo({ latest: '1.2.0', lastCheckAt: NOW - 60_000, source: 'checked-now' }),
    skills: [globalCopy({ agents: [EXAMPLE_AGENT] }), projectCopy()],
    knownAgents: [EXAMPLE_AGENT, SAMPLE_CODER]
  })
}

/** Two OrcaCompass installations on the search path. */
export function conflictInstall(workspaceKey = WORKSPACE_A): InstallState {
  return base(workspaceKey, {
    cli: cli({
      status: 'conflict',
      statusText: 'Two installations answer to orcacompass; the first one on the search path runs.',
      installs: [
        { location: '~/sample-prefix/node_modules/orcacompass', version: '1.2.0', active: true, kind: 'global' },
        { location: '~/other-prefix/node_modules/orcacompass', version: '1.0.0', active: false, kind: 'global' }
      ]
    }),
    skills: [globalCopy()],
    warnings: ['More than one OrcaCompass installation is on the search path. Which one a tool runs depends on its own search path.']
  })
}

/** A CLI that would not report a version and a copy with no version stamp. */
export function unknownVersionInstall(workspaceKey = WORKSPACE_A): InstallState {
  return base(workspaceKey, {
    cli: cli({ status: 'unknown', statusText: 'The installed CLI did not report a version.', installedVersion: null, reportedVersion: null, bundledSkillVersion: null, installs: [{ location: '~/sample-prefix/node_modules/orcacompass', version: null, active: true, kind: 'unresolved' }] }),
    skills: [globalCopy({ version: null, status: 'unknown', statusText: 'No version stamp was found in this copy.' })]
  })
}

/** Update checks turned off in OrcaCompass. */
export function checksOffInstall(workspaceKey = WORKSPACE_A): InstallState {
  return { ...healthyInstall(workspaceKey), update: updateInfo({ configuredMode: 'off' }) }
}

/** A newer CLI release is known, so the CLI row is selectable. */
export function staleCliInstall(workspaceKey = WORKSPACE_A): InstallState {
  return base(workspaceKey, {
    cli: cli({ status: 'stale', statusText: '1.3.0 is available (checked just now).' }),
    update: updateInfo({ latest: '1.3.0', lastCheckAt: NOW - 60_000, source: 'checked-now', available: true }),
    skills: [globalCopy({ agents: [EXAMPLE_AGENT] })],
    knownAgents: [EXAMPLE_AGENT, SAMPLE_CODER]
  })
}

/** A project on another machine: project actions are unavailable. */
export function remoteInstall(workspaceKey = WORKSPACE_A): InstallState {
  return {
    ...healthyInstall(workspaceKey),
    workspace: { key: workspaceKey, name: SAMPLE_PROJECT, location: 'remote', note: 'This project runs on another machine. Commands for it are never run on this computer.' }
  }
}

export function skillStep(patch: Partial<PlanStep> = {}): PlanStep {
  return {
    id: 'step-skill-1',
    kind: 'skill',
    title: 'Refresh the Skill for Sample Coder',
    scope: 'project',
    agent: SAMPLE_CODER,
    targetVersion: '1.2.0',
    command: 'orcacompass install --skill-only --yes --agent sample-coder',
    runsIn: SAMPLE_PROJECT,
    warnings: [],
    ...patch
  }
}

export function cliStep(patch: Partial<PlanStep> = {}): PlanStep {
  return {
    id: 'step-cli',
    kind: 'cli',
    title: 'Install the OrcaCompass CLI',
    scope: 'shared',
    agent: null,
    targetVersion: null,
    command: 'npm install -g orcacompass@latest',
    runsIn: 'Your user folder',
    warnings: [],
    ...patch
  }
}

export function plan(steps: PlanStep[] = [skillStep()], workspaceKey = WORKSPACE_A): Plan {
  return { id: 'plan-1', workspaceKey, createdAt: NOW, steps, notes: ['The installed state is read again after each step.'] }
}

/** A finished operation over the given steps, each with the outcome named for it. */
export function finishedOperation(steps: PlanStep[], outcomes: StepOutcome[], status: OperationState['status'] = 'done'): OperationState {
  return {
    id: 'operation-1',
    planId: 'plan-1',
    status,
    startedAt: NOW,
    finishedAt: NOW + 5_000,
    steps,
    results: steps.map((step, index) => ({ stepId: step.id, outcome: outcomes[index] ?? 'skipped', detail: '' }))
  }
}

export const TWO_STEPS = [
  skillStep({ id: 'step-skill-1', title: 'Refresh the Skill for Example Agent', scope: 'global', agent: EXAMPLE_AGENT, command: 'orcacompass install --skill-only --global --yes --agent example-agent', runsIn: 'Your user folder' }),
  skillStep({ id: 'step-skill-2' })
]

export function runningOperation(): OperationState {
  return {
    id: 'operation-1',
    planId: 'plan-1',
    status: 'running',
    startedAt: NOW,
    finishedAt: null,
    steps: TWO_STEPS,
    results: [
      { stepId: 'step-skill-1', outcome: 'running', detail: '' },
      { stepId: 'step-skill-2', outcome: 'pending', detail: '' }
    ]
  }
}

/** Two agents, one verified and one failed. */
export function partlyFailedOperation(): OperationState {
  return {
    id: 'operation-1',
    planId: 'plan-1',
    status: 'done',
    startedAt: NOW,
    finishedAt: NOW + 5_000,
    steps: TWO_STEPS,
    results: [
      { stepId: 'step-skill-1', outcome: 'verified', detail: 'The copy now matches the bundled Skill.' },
      { stepId: 'step-skill-2', outcome: 'failed', detail: 'The installer exited with code 1 (synthetic failure).' }
    ]
  }
}

function pool(patch: Partial<PoolView> = {}): PoolView {
  return { name: 'weekly', windowMinutes: 10_080, reported: 40, reserved: 0, effective: 40, remaining: 60, status: 'ok', resetsAt: NOW + 86_400_000, snapshotAt: NOW - 120_000, stale: false, workers: 0, ...patch }
}

function agent(id: string, patch: Partial<AgentView> = {}): AgentView {
  return { id, installed: true, enabledInOrca: 'yes', models: 3, note: null, skipped: null, usage: { status: 'ok', updatedAt: NOW - 120_000, retained: false, error: null, pools: [pool()] }, ...patch }
}

export function routeOption(patch: Partial<RouteOption> = {}): RouteOption {
  return { agent: 'example-agent', model: 'sample-model-1', effort: 'low', costTier: 'economy', confidence: 'high', blocked: false, reason: null, score: 61.4567, prospective: 41.5, ...patch }
}

function tier(name: TierPick['tier'], patch: Partial<TierPick> = {}): TierPick {
  return { tier: name, status: 'ok', pick: routeOption(), alternatives: [], warnings: [], ...patch }
}

/**
 * Four agents: one with ordinary usage, one at a genuine 0%, one whose quota window reports no
 * number, and one OrcaCompass reported no usage object for at all.
 */
export function overview(): Overview {
  return {
    fetchedAt: NOW,
    cliVersion: '1.2.0',
    evidence: { source: 'cache', fetchedAt: NOW - 3_600_000, models: 12 },
    evidenceWarning: null,
    placements: { builtAt: NOW - 3_600_000, version: '1' },
    orcaAgents: { known: true, disabled: [] },
    thresholds: { caution: 70, high: 90 },
    priority: ['sample-coder', 'example-agent'],
    agents: [
      agent('example-agent'),
      agent('sample-coder', { usage: { status: 'ok', updatedAt: NOW - 120_000, retained: false, error: null, pools: [pool({ name: 'session', reported: 0, effective: 0, remaining: 100 })] } }),
      agent('sample-reviewer', { usage: { status: 'unavailable', updatedAt: null, retained: false, error: null, pools: [pool({ name: 'daily', reported: null, reserved: null, effective: null, remaining: null, status: null, resetsAt: null, snapshotAt: null, workers: null })] } }),
      agent('sample-planner', { installed: null, enabledInOrca: null, models: null, usage: null })
    ],
    tiers: [tier('light'), tier('daily'), tier('advanced', { status: 'decide', pick: null }), tier('frontier', { status: 'none', pick: null })],
    reservations: [reservation(), reservation({ id: 'reservation-2', state: 'released', live: false, agent: 'sample-coder', model: 'sample-model-2', effort: null, dispatchId: 'dsp_sample0009', createdAt: NOW - 900_000, startedAt: NOW - 890_000, endedAt: NOW - 700_000 })],
    banned: 0,
    rejected: 0,
    update: updateInfo(),
    warnings: []
  }
}

export function reservation(patch: Partial<ReservationView> = {}): ReservationView {
  return { id: 'reservation-1', state: 'running', live: true, agent: 'example-agent', model: 'sample-model-1', effort: 'low', costTier: 'economy', dispatchId: 'dsp_sample0001', createdAt: NOW - 600_000, startedAt: NOW - 590_000, endedAt: null, ...patch }
}

export function workerEntry(patch: Partial<WorkerEntry> = {}): WorkerEntry {
  return {
    key: 'dsp_sample0001',
    dispatchId: 'dsp_sample0001',
    request: 'Add a sample export button',
    requestDetail: 'Synthetic task text: add an export button to the sample toolbar and cover it with a test.',
    from: 'sample-project',
    workspace: 'export-button',
    startedBy: 'sample-planner',
    location: '~/sample-code/sample-project',
    host: null,
    outcome: 'running',
    taskCreatedAt: NOW - 620_000,
    taskEndedAt: null,
    route: reservation(),
    ...patch
  }
}

/**
 * Three workers: one running with a route on record, one finished long ago that only Orca still
 * remembers, and one whose task Orca did not return.
 */
export function history(patch: Partial<WorkerHistory> = {}): WorkerHistory {
  return {
    entries: [
      workerEntry(),
      workerEntry({
        key: 'dsp_sample0002',
        dispatchId: 'dsp_sample0002',
        request: 'Review the sample parser',
        requestDetail: 'Synthetic task text: read the sample parser and list what could go wrong.',
        from: 'sample-library',
        workspace: 'parser-review',
        startedBy: null,
        location: '~/sample-code/sample-library',
        outcome: 'succeeded',
        taskCreatedAt: NOW - 7_200_000,
        taskEndedAt: NOW - 7_000_000,
        route: null
      }),
      workerEntry({ key: 'dsp_sample0003', dispatchId: 'dsp_sample0003', request: null, requestDetail: null, from: null, workspace: null, startedBy: null, location: null, outcome: 'failed', taskCreatedAt: null, taskEndedAt: null, route: null })
    ],
    note: null,
    more: true,
    fetchedAt: NOW,
    ...patch
  }
}

export function workerDetail(patch: Partial<WorkerDetail> = {}): WorkerDetail {
  return {
    dispatchId: 'dsp_sample0002',
    model: 'sample-model-2',
    effort: 'mid',
    task: 'Synthetic task text: read the sample parser and list what could go wrong.\n\n## Where to look\n\n- sample-library/parser.ts\n- sample-library/parser.test.ts\n\n## Report\n\nThree lines at most, worst problem first.',
    taskCut: false,
    orchestrator: 'sample-session-0001',
    ...patch
  }
}

export function settingsSnapshot(patch: Partial<SettingsSnapshot> = {}): SettingsSnapshot {
  return {
    fetchedAt: NOW,
    fingerprint: 'sample-fingerprint-1',
    configExists: true,
    configLocation: '~/sample-config/orcacompass/config.json',
    values: {
      agents: { 'example-agent': true, 'sample-coder': true },
      pins: { light: null, daily: { agent: 'example-agent', model: null }, advanced: null, frontier: null },
      banModels: ['sample-family-b'],
      preferRiskLimit: 80,
      updateMode: 'notify',
      noQuota: false
    },
    defaultPreferRiskLimit: 90,
    agentRows: [
      { id: 'example-agent', installed: true, enabledInOrca: 'yes', verdict: 'used', models: 3 },
      { id: 'sample-coder', installed: true, enabledInOrca: 'yes', verdict: 'used', models: 2 }
    ],
    tierOptions: {
      light: [{ agent: 'example-agent', model: 'sample-model-1', blocked: false, usagePercent: 40 }],
      daily: [
        { agent: 'example-agent', model: 'sample-model-1', blocked: false, usagePercent: 40 },
        { agent: 'sample-coder', model: 'sample-model-2', blocked: false, usagePercent: null }
      ],
      advanced: [{ agent: 'example-agent', model: 'sample-model-3', blocked: false, usagePercent: 40 }],
      frontier: []
    },
    families: [
      { family: 'sample-family-a', models: 2, banned: false },
      { family: 'sample-family-b', models: 1, banned: true }
    ],
    updateModeSource: 'config',
    automaticOn: false,
    unsupported: [],
    ...patch
  }
}

export function settingsPreview(patch: Partial<SettingsPreview> = {}): SettingsPreview {
  return {
    changes: [{ label: 'Agent sample-coder', before: 'used', after: 'not used', billing: false }],
    tiers: [tier('light'), tier('daily')],
    warnings: [],
    ...patch
  }
}

/** What an answer without a route leaves empty. */
const NO_ROUTE = { pick: null, costTier: null, how: null, limits: [], price: null, effort: null, effortFrom: null, said: { needs: null, selection: null, next: null } } satisfies Partial<RoutePreview>

export function routePreview(kind: 'ok' | 'decide' | 'none' = 'ok', patch: Partial<RoutePreview> = {}): RoutePreview {
  const shared: RoutePreview = {
    preview: true,
    requested: 'daily',
    previewedAt: NOW,
    status: 'ok',
    pick: routeOption(),
    costTier: 'economy',
    reasons: ['Synthetic reason: the sample model meets every need.'],
    warnings: [],
    alternatives: [routeOption({ agent: 'sample-coder', model: 'sample-model-2', effort: 'mid', costTier: 'standard' })],
    skipped: [{ agent: 'sample-reviewer', model: null, reason: 'Synthetic reason: not signed in.' }],
    scores: [
      { axis: 'coding', score: 63.6, band: 'daily', cut: 55, evidence: 'measured' },
      { axis: 'agentic', score: 58.2, band: 'daily', cut: 50, evidence: 'partial' },
      { axis: 'reasoning', score: 71, band: 'advanced', cut: 60, evidence: null }
    ],
    how: 'automatic',
    limits: [
      { name: 'session', windowMinutes: 300, reported: 10, reserved: 0, workers: 0, buffer: 1.5, prospective: 11.5, elapsed: null, score: 90, resetsAt: NOW + 3 * 3_600_000, ranked: false },
      { name: 'weekly', windowMinutes: 10_080, reported: 38, reserved: 2, workers: 1, buffer: 1.5, prospective: 41.5, elapsed: 60.25, score: 20.25, resetsAt: NOW + 43 * 3_600_000, ranked: true }
    ],
    price: { blended: 0.8, source: 'price' },
    effort: 'low',
    effortFrom: { demand: 'low', policy: 'balanced', applied: 'flag' },
    said: { needs: 'coding=low agentic=low reasoning=low; eligible routes: 4 across all cost tiers', selection: 'Synthetic selection: the sample window has the best pace score.', next: 'sample-coder sample-model-2 (synthetic runner-up)' },
    notes: [],
    options: [],
    evidenceSource: 'cache',
    unexpectedReservation: false
  }
  if (kind === 'decide') {
    return { ...shared, ...NO_ROUTE, status: 'decide', options: [{ kind: 'wait', text: 'Synthetic option: wait for the sample quota to reset.' }], ...patch }
  }
  if (kind === 'none') return { ...shared, ...NO_ROUTE, status: 'none', alternatives: [], reasons: [], scores: [], ...patch }
  return { ...shared, ...patch }
}

export function capabilities(patch: Partial<Capabilities> = {}): Capabilities {
  return {
    cliVersion: '1.2.0',
    status: true,
    setupJson: true,
    setupPreview: true,
    setupApply: true,
    updateCheck: true,
    updateMode: true,
    noQuota: true,
    routeDryRun: true,
    routeNeeds: true,
    skillOnlyInstall: true,
    ranking: true,
    history: false,
    ...patch
  }
}

const measured = (score: number, band: string, label = 'measured'): AxisScore => ({ score, band, label, benchmarks: label === 'measured' ? 3 : 1 })
const UNRANKED: AxisScore = { score: null, band: null, label: null, benchmarks: null }

/** Five invented models: two strong, one middling, one light, one OrcaCompass has no scores for. */
export function rankedModels(): RankedModel[] {
  return [
    { id: 'sample-model-9', class: 'frontier', costTier: 'xpremium', agents: ['sample-coder'], axes: { coding: measured(91.5, 'frontier'), agentic: measured(84, 'frontier'), reasoning: measured(93, 'frontier') } },
    { id: 'sample-model-7', class: 'frontier', costTier: 'premium', agents: ['example-agent', 'sample-coder'], axes: { coding: measured(82, 'frontier'), agentic: measured(88.2, 'frontier', 'partial'), reasoning: measured(90, 'frontier') } },
    { id: 'sample-model-4', class: 'advanced', costTier: 'standard', agents: ['example-agent'], axes: { coding: measured(74.3, 'advanced'), agentic: measured(66, 'daily', 'estimated'), reasoning: measured(81, 'advanced') } },
    { id: 'sample-model-1', class: 'light', costTier: 'economy', agents: ['example-agent'], axes: { coding: measured(41, 'light'), agentic: measured(22.5, 'light'), reasoning: measured(55, 'light') } },
    { id: 'sample-model-x', class: null, costTier: null, agents: ['sample-coder'], axes: { coding: UNRANKED, agentic: UNRANKED, reasoning: UNRANKED } }
  ]
}

/** The same models in the order OrcaCompass would give for one axis: unranked last. */
export function ranking(axis: Axis = 'coding', patch: Partial<ModelRanking> = {}): ModelRanking {
  const models = rankedModels().sort((a, b) => (b.axes[axis].score ?? -1) - (a.axes[axis].score ?? -1))
  return { axis, models, source: { label: 'Sample Benchmarks', license: 'CC BY 4.0', dataDate: NOW - 86_400_000 }, fetchedAt: NOW, ...patch }
}
