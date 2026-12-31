// The reader of Orca's worker records, against a synthetic machine: invented workers, Runs,
// tasks, workspaces and ids. No real Orca is asked.
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { createFakeSystem, exit, json, type FakeReply, type FakeSystem } from '../fixtures/fake-system.ts'
import type { ReservationView } from '../shared/types.ts'
import { HISTORY_ROWS, MAX_RUNS, ORCA_COMMANDS, OrcaWorkers } from './orca.ts'
import { createRedactor } from './redact.ts'
import type { Directory } from './workspace.ts'

const WORKERS = `orca ${ORCA_COMMANDS.workers.join(' ')}`
const RUNS = `orca ${ORCA_COMMANDS.runs.join(' ')}`
const tasksOf = (runId: string) => `orca ${ORCA_COMMANDS.tasks(runId).join(' ')}`
const AT = Date.parse('2026-01-01T10:00:00Z')

function setup(): { fake: FakeSystem; workers: OrcaWorkers; project: string; known: Directory } {
  const fake = createFakeSystem()
  const bin = join(fake.home, 'synthetic-orca-bin')
  fake.placeTool(bin, 'orca')
  fake.addPathDir(bin)
  const project = join(fake.home, 'synthetic-projects', 'sample-project')
  const known: Directory = { workspaces: [], projects: [] }
  return { fake, workers: new OrcaWorkers(fake.sys, createRedactor(fake.home), async () => known), project, known }
}

/** One row of `worker-list --full`, in the nested form Orca prints. */
function workerRow(n: number, patch: { runId?: string; taskId?: string; state?: string; workspace?: string; host?: { kind: string; id: string } } = {}) {
  const dispatchId = `dsp_sample${String(n).padStart(4, '0')}`
  const runId = patch.runId ?? 'run_sample0001'
  const taskId = patch.taskId ?? `task_sample${String(n).padStart(4, '0')}`
  return {
    dispatchId,
    taskId,
    runId,
    workerState: patch.state ?? 'succeeded',
    dispatchStatus: 'completed',
    projection: {
      dispatchId,
      taskId,
      runId,
      host: patch.host ?? { kind: 'local', id: 'local' },
      workspace: { id: patch.workspace ?? 'sample-project-id::/synthetic/elsewhere/sample-library', kind: 'folder_or_worktree' },
      outcome: patch.state ?? 'succeeded',
      liveness: { verdict: 'exited' }
    }
  }
}

function envelope(result: unknown) {
  return json({ id: 'sample-envelope', ok: true, result })
}

function task(n: number, patch: Record<string, unknown> = {}) {
  return {
    id: `task_sample${String(n).padStart(4, '0')}`,
    run_id: 'run_sample0001',
    task_title: `Synthetic task ${n}`,
    display_name: `Synthetic task ${n}`,
    spec: `Synthetic task text ${n}:\n\n   do the sample thing, then report.`,
    status: 'completed',
    result: 'Synthetic result that must never reach the panel.',
    created_at: '2026-01-01 10:00:00',
    completed_at: '2026-01-01T10:05:00.000Z',
    ...patch
  }
}

function route(patch: Partial<ReservationView> = {}): ReservationView {
  return { id: 'reservation-1', state: 'running', live: true, agent: 'example-agent', model: 'sample-model-1', effort: 'low', costTier: 'economy', dispatchId: 'dsp_sample0001', createdAt: AT, startedAt: AT + 1000, endedAt: null, ...patch }
}

function script(fake: FakeSystem, rows: unknown[], extra: Record<string, unknown> = {}, tasks: FakeReply = envelope({ runId: 'run_sample0001', tasks: [task(1), task(2)] })): void {
  fake.on('orca', ORCA_COMMANDS.workers, envelope({ workers: rows, page: { hasMore: false }, scope: { source: 'all' }, ...extra }))
  fake.on('orca', ORCA_COMMANDS.runs, envelope({ runs: [{ id: 'run_sample0001', objective: 'Ship the sample export feature' }] }))
  fake.on('orca', ORCA_COMMANDS.tasks('run_sample0001'), tasks)
}

test('every command is a fixed listing: nothing that starts, stops or changes a worker', () => {
  const lines = [ORCA_COMMANDS.workers, ORCA_COMMANDS.runs, ORCA_COMMANDS.tasks('run_sample0001'), ORCA_COMMANDS.worker('dsp_sample0001')]
  for (const args of lines) {
    assert.equal(args[0], 'orchestration')
    assert.ok(['worker-list', 'run-list', 'task-list', 'worker-show'].includes(args[1]!))
    assert.ok(args.includes('--json'))
    assert.ok(!args.some((arg) => /include-remote|pairing|environment|--on\b/.test(arg)), 'never another machine')
  }
})

test('each worker gets its workspace, its request and its Run from Orca, and its route from OrcaCompass', async () => {
  const { fake, workers, project, known } = setup()
  known.workspaces.push({ id: `sample-project-id::${project}`, name: 'worker-branch', project: 'Sample project', path: project, hostId: 'local' })
  script(fake, [workerRow(1, { state: 'running', workspace: `sample-project-id::${project}` }), workerRow(2)])
  const history = await workers.history([route()])

  assert.equal(history.note, null)
  assert.equal(history.more, false)
  assert.deepEqual(
    history.entries.map((entry) => [entry.key, entry.request, entry.from, entry.outcome, entry.route?.id ?? null]),
    [
      ['dsp_sample0001', 'Synthetic task 1', 'Sample project', 'running', 'reservation-1'],
      ['dsp_sample0002', 'Synthetic task 2', null, 'succeeded', null]
    ]
  )
  const first = history.entries[0]!
  assert.equal(first.workspace, 'worker-branch')
  assert.equal(first.run, 'Ship the sample export feature')
  assert.equal(first.location, project)
  assert.equal(first.host, null)
  // The task's text is flattened to one line; its result is never read into the answer.
  assert.equal(first.requestDetail, 'Synthetic task text 1: do the sample thing, then report.')
  assert.ok(!JSON.stringify(history).includes('Synthetic result'))
  // Orca's two time forms both mean UTC.
  assert.equal(first.taskCreatedAt, AT)
  assert.equal(first.taskEndedAt, AT + 300_000)
  assert.deepEqual([...new Set(fake.lines('orca'))].sort(), [RUNS, tasksOf('run_sample0001'), WORKERS].sort())
  assert.deepEqual(fake.unscripted, [])
})

test('a workspace Orca does not list keeps its project unknown, and another host is said', async () => {
  const { fake, workers } = setup()
  script(fake, [workerRow(1, { workspace: 'sample-project-id::C:\\synthetic\\Sample Repo\\', host: { kind: 'ssh', id: 'sample-host' } }), workerRow(2, { workspace: 'no-separator-here' })])
  const [first, second] = (await workers.history([])).entries
  assert.equal(first!.from, null)
  assert.equal(first!.host, 'sample-host')
  assert.equal(second!.from, null, 'an id without a folder gives no name rather than a guess')
  assert.equal(second!.location, null)
})

test('what Orca does not return stays unknown', async () => {
  const { fake, workers } = setup()
  // The second worker's task is not in the list; the third belongs to a Run whose tasks fail to load.
  script(fake, [workerRow(1), workerRow(7), workerRow(3, { runId: 'run_sample0002' })])
  fake.on('orca', ORCA_COMMANDS.tasks('run_sample0002'), exit(1))
  const history = await workers.history([])
  assert.deepEqual(
    history.entries.map((entry) => [entry.request, entry.run]),
    [
      ['Synthetic task 1', 'Ship the sample export feature'],
      [null, 'Ship the sample export feature'],
      [null, null]
    ]
  )
  assert.match(history.note!, /did not return the tasks of one Run/)
})

test('routes Orca did not list come first, newest first, with nothing invented', async () => {
  const { fake, workers } = setup()
  script(fake, [workerRow(1)])
  const history = await workers.history([
    route({ id: 'reservation-old', dispatchId: 'dsp_sample0900', createdAt: AT - 5000 }),
    route({ id: 'reservation-pending', dispatchId: null, state: 'pending', createdAt: AT + 5000 }),
    route()
  ])
  assert.deepEqual(
    history.entries.map((entry) => entry.key),
    ['route:reservation-pending', 'route:reservation-old', 'dsp_sample0001']
  )
  const pending = history.entries[0]!
  assert.deepEqual([pending.request, pending.from, pending.location, pending.run, pending.outcome], [null, null, null, null, null])
  assert.equal(pending.route?.state, 'pending')
})

test('without Orca the routes are listed alone, with the reason', async () => {
  for (const reply of [exit(1), json({ ok: false, error: { message: 'synthetic refusal' } }), { code: 0, stdout: 'not json' }, { code: null, timedOut: true }]) {
    const { fake, workers } = setup()
    fake.on('orca', ORCA_COMMANDS.workers, reply)
    const history = await workers.history([route()])
    assert.deepEqual(history.entries.map((entry) => entry.key), ['route:reservation-1'])
    assert.match(history.note!, /Orca did not list its workers/)
    assert.deepEqual(fake.lines('orca'), [WORKERS], 'nothing else is asked once the list failed')
  }
})

test('when Orca’s command line is not there, nothing is started', async () => {
  const fake = createFakeSystem()
  const workers = new OrcaWorkers(fake.sys, createRedactor(fake.home), async () => ({ workspaces: [], projects: [] }))
  const history = await workers.history([])
  assert.deepEqual(history.entries, [])
  assert.match(history.note!, /command line was not found/)
  assert.deepEqual(fake.calls, [])
  const detail = await workers.detail('dsp_sample0001')
  assert.ok(!detail.ok)
  assert.equal(detail.error.code, 'unsupported')
})

test('rows and Runs are bounded, and a narrowed or paged list is said', async () => {
  const { fake, workers } = setup()
  const rows = Array.from({ length: HISTORY_ROWS + 5 }, (_, index) => workerRow(index + 1, { runId: `run_sample${String(index % (MAX_RUNS + 3)).padStart(4, '0')}` }))
  script(fake, rows, { page: { hasMore: true }, scope: { source: 'bound' } })
  fake.when((call) => call.tool === 'orca' && call.args[1] === 'task-list', envelope({ tasks: [] }))
  const history = await workers.history([])
  assert.equal(history.entries.length, HISTORY_ROWS)
  assert.equal(history.more, true)
  assert.match(history.note!, /one Run only/)
  assert.equal(fake.lines('orca').filter((line) => line.includes('task-list')).length, MAX_RUNS)
})

test('rows that are not workers, and ids that could not be passed safely, are dropped', async () => {
  const { fake, workers } = setup()
  script(fake, [null, 7, { taskId: 'task_sample0001' }, { dispatchId: 'bad id; rm' }, { ...workerRow(1), runId: 'run & more', projection: null }])
  const history = await workers.history([])
  assert.deepEqual(history.entries.map((entry) => entry.key), ['dsp_sample0001'])
  // The unusable Run id was never put on a command line.
  assert.ok(!fake.lines('orca').some((line) => line.includes('task-list')))
})

test('Orca’s remote selectors are not passed on, so the list is this computer’s', async () => {
  const { fake, workers } = setup()
  fake.sys.env.ORCA_ENVIRONMENT = 'sample-remote'
  fake.sys.env.ORCA_PAIRING_CODE = 'sample-code'
  let seen: Record<string, string | undefined> | undefined
  fake.on('orca', ORCA_COMMANDS.workers, (_call, options) => {
    seen = options.env
    return envelope({ workers: [] })
  })
  fake.on('orca', ORCA_COMMANDS.runs, envelope({ runs: [] }))
  await workers.history([])
  assert.ok(seen)
  assert.equal(seen.ORCA_ENVIRONMENT, undefined)
  assert.equal(seen.ORCA_PAIRING_CODE, undefined)
  assert.ok(seen.PATH)
})

test('a worker’s model is asked by id only, and a strange id is refused before any process', async () => {
  const { fake, workers } = setup()
  fake.on('orca', ORCA_COMMANDS.worker('dsp_sample0002'), envelope({ dispatchId: 'dsp_sample0002', settings: { configured: { model: 'sample-model-2', effort: 'low' }, runtime: { source: 'observed', model: 'sample-model-3', effort: 'mid' } } }))
  fake.on('orca', ORCA_COMMANDS.worker('dsp_sample0003'), envelope({ dispatchId: 'dsp_sample0003', settings: { configured: { model: 'sample-model-2' } } }))
  fake.on('orca', ORCA_COMMANDS.worker('dsp_sample0004'), envelope({ dispatchId: 'dsp_sample0004' }))

  const ran = await workers.detail('dsp_sample0002')
  assert.deepEqual(ran, { ok: true, value: { dispatchId: 'dsp_sample0002', model: 'sample-model-3', effort: 'mid' } })
  const asked = await workers.detail('dsp_sample0003')
  assert.deepEqual(asked, { ok: true, value: { dispatchId: 'dsp_sample0003', model: 'sample-model-2', effort: null } })
  const silent = await workers.detail('dsp_sample0004')
  assert.deepEqual(silent, { ok: true, value: { dispatchId: 'dsp_sample0004', model: null, effort: null } })

  fake.clearCalls()
  for (const id of ['', 'a', 'dsp_1 --stop', '../dsp_sample0002', 'dsp_sample0002"', 7 as unknown as string]) {
    const refused = await workers.detail(id)
    assert.ok(!refused.ok)
    assert.equal(refused.error.code, 'invalid_input')
  }
  assert.deepEqual(fake.calls, [])
})

test('registered projects survive a removed worktree and a unique parent identifies the calling agent', async () => {
  const { fake, workers, known } = setup()
  known.projects.push({ id: 'sample-project-id', name: 'Sample tools' })
  const parent = workerRow(1)
  const child = workerRow(2)
  script(fake, [
    { ...parent, projection: { ...parent.projection, provider: { id: 'sample-planner' } } },
    { ...child, projection: { ...child.projection, parent: { taskId: parent.taskId } } }
  ])
  const entries = (await workers.history([])).entries
  assert.equal(entries[1]!.from, 'Sample tools')
  assert.equal(entries[1]!.workspace, null)
  assert.equal(entries[1]!.startedBy, 'sample-planner')
  assert.equal(entries[0]!.startedBy, null)
})
