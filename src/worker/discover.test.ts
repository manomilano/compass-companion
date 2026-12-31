import { afterEach, assert, test } from 'orca/testing'
import { basename, join } from 'node:path'
import { cleanupTemp, commandOf, fakeSystem, placeCommand, placeGlobalInstall, placePackage, tempDir, writeFile, commandFile } from '../fixtures/disk.ts'
import { checkPrerequisites, cliTarget, describeCli, discoverCli, findOnPath } from './discover.ts'
import { createRedactor } from './redact.ts'
import { searchPath } from './system.ts'

afterEach(cleanupTemp)

const same = (text: string) => text

test('reads the search path whichever case the variable has', () => {
  assert.equal(searchPath({ Path: 'first' }), 'first')
  assert.equal(searchPath({ PATH: 'second' }), 'second')
  assert.equal(searchPath({ PATH: '', Path: 'third' }), 'third')
  assert.equal(searchPath({ HOME: 'elsewhere' }), '')
})

test('finds every match in search-path order and each file once', () => {
  const first = tempDir('path-a')
  const second = tempDir('path-b')
  const a = placeCommand(first, 'orcacompass')
  const b = placeCommand(second, 'orcacompass')
  const sys = fakeSystem({ path: [first, second, first, join(first, 'no-such-folder')], pathKey: 'Path' })
  assert.deepEqual(findOnPath('orcacompass', sys), [a, b])
  assert.deepEqual(findOnPath('not-installed-tool', sys), [])
  // A folder with the command's name is not an executable.
  const third = tempDir('path-c')
  writeFile(join(third, commandFile('orcacompass'), 'inside.txt'))
  assert.deepEqual(findOnPath('orcacompass', fakeSystem({ path: [third] })), [])
})

test('no CLI on the search path reads as not installed', async () => {
  const empty = tempDir('empty')
  const sys = fakeSystem({ path: [empty] })
  const candidates = discoverCli(sys)
  assert.deepEqual(candidates, [])
  assert.equal(cliTarget(candidates, sys), null)
  const state = await describeCli(candidates, sys, same)
  assert.equal(state.status, 'missing')
  assert.deepEqual(state.installs, [])
  assert.equal(state.installedVersion, null)
  assert.equal(state.reportedVersion, null)
  assert.equal(sys.calls.length, 0)
})

test('one global installation is resolved to its package and run through Node', async () => {
  const prefix = tempDir('global')
  const bin = tempDir('node')
  const { shim, packageDir } = placeGlobalInstall(prefix, '1.4.0')
  const node = placeCommand(bin, 'node')
  const sys = fakeSystem({ path: [prefix, bin], home: tempDir('home'), answers: { node: { stdout: '1.4.0\n' } } })

  const candidates = discoverCli(sys)
  assert.equal(candidates.length, 1)
  assert.deepEqual(candidates[0], { file: shim, packageDir, entry: join(packageDir, 'dist', 'cli.js'), version: '1.4.0', kind: 'global' })

  const target = cliTarget(candidates, sys)
  assert.equal(target?.file, node)
  assert.deepEqual(target?.prefix, [join(packageDir, 'dist', 'cli.js')])

  const state = await describeCli(candidates, sys, same)
  assert.equal(state.status, 'unknown')
  assert.match(state.statusText, /Installed \(1\.4\.0\)/)
  assert.equal(state.installedVersion, '1.4.0')
  assert.equal(state.reportedVersion, '1.4.0')
  assert.deepEqual(state.installs, [{ location: packageDir, version: '1.4.0', active: true, kind: 'global' }])
  // Asking for the version is the only thing that ran, with a fixed argument list.
  assert.deepEqual(
    sys.calls.map((call) => [call.file, call.args]),
    [[node, [join(packageDir, 'dist', 'cli.js'), '--version']]]
  )
})

test('without Node on the search path the shim itself is the target', () => {
  const prefix = tempDir('global')
  const { shim } = placeGlobalInstall(prefix, '1.4.0')
  const sys = fakeSystem({ path: [prefix] })
  const target = cliTarget(discoverCli(sys), sys)
  assert.equal(target?.file, shim)
  assert.deepEqual(target?.prefix, [])
})

test('a package found by walking up from the executable counts as an installation', () => {
  const packageDir = placePackage(join(tempDir('linked'), 'lib', 'orcacompass'), '1.3.2')
  const shim = placeCommand(join(packageDir, 'bin'), 'orcacompass')
  const sys = fakeSystem({ path: [join(packageDir, 'bin')] })
  const [candidate] = discoverCli(sys)
  assert.equal(candidate?.file, shim)
  assert.equal(candidate?.packageDir, packageDir)
  assert.equal(candidate?.version, '1.3.2')
  assert.equal(candidate?.kind, 'global')
})

test('two installations on the search path are both reported, the first as the one that runs', async () => {
  const first = tempDir('first')
  const second = tempDir('second')
  const one = placeGlobalInstall(first, '1.4.0')
  const two = placeGlobalInstall(second, '1.2.0')
  const sys = fakeSystem({ path: [first, second], answers: { orcacompass: { stdout: '1.4.0' } } })

  const candidates = discoverCli(sys)
  assert.deepEqual(
    candidates.map((candidate) => [candidate.file, candidate.version]),
    [
      [one.shim, '1.4.0'],
      [two.shim, '1.2.0']
    ]
  )
  const state = await describeCli(candidates, sys, same)
  assert.equal(state.status, 'conflict')
  assert.match(state.statusText, /^2 installations/)
  assert.deepEqual(
    state.installs.map((install) => [install.location, install.version, install.active]),
    [
      [one.packageDir, '1.4.0', true],
      [two.packageDir, '1.2.0', false]
    ]
  )
  assert.equal(state.installedVersion, '1.4.0')
  // Only the active one was asked for its version.
  assert.equal(sys.calls.length, 1)
  assert.equal(sys.calls[0]!.file, one.shim)
})

test('the same installation reached through two search-path entries is one installation', () => {
  const prefix = tempDir('global')
  const { packageDir } = placeGlobalInstall(prefix, '1.4.0')
  // A second executable inside the package resolves to the same package folder.
  placeCommand(join(packageDir, 'bin'), 'orcacompass')
  const sys = fakeSystem({ path: [prefix, join(packageDir, 'bin')] })
  assert.equal(discoverCli(sys).length, 1)
})

test('a package that says one version while the executable reports another is a conflict', async () => {
  const prefix = tempDir('global')
  placeGlobalInstall(prefix, '1.4.0', { entry: false })
  const sys = fakeSystem({ path: [prefix], answers: { orcacompass: { stdout: 'v1.4.1\n' } } })
  const candidates = discoverCli(sys)
  assert.equal(candidates[0]!.entry, null)
  const state = await describeCli(candidates, sys, same)
  assert.equal(state.status, 'conflict')
  assert.equal(state.installedVersion, '1.4.0')
  assert.equal(state.reportedVersion, '1.4.1')
  assert.match(state.statusText, /1\.4\.0.*1\.4\.1/)
})

test('a shim with no package behind it is unresolved, and unreadable when it does not answer', async () => {
  const dir = tempDir('bare')
  const shim = placeCommand(dir, 'orcacompass')
  const silent = fakeSystem({ path: [dir] })
  const candidates = discoverCli(silent)
  assert.deepEqual(candidates, [{ file: shim, packageDir: null, entry: null, version: null, kind: 'unresolved' }])
  const unreadable = await describeCli(candidates, silent, same)
  assert.equal(unreadable.status, 'unreadable')
  assert.equal(unreadable.reportedVersion, null)
  assert.deepEqual(unreadable.installs, [{ location: shim, version: null, active: true, kind: 'unresolved' }])

  for (const answer of [{ code: 1, stdout: '1.4.0' }, { stdout: 'not a version' }, { stdout: '' }]) {
    const sys = fakeSystem({ path: [dir], answers: { orcacompass: answer } })
    assert.equal((await describeCli(discoverCli(sys), sys, same)).status, 'unreadable')
  }

  const answering = fakeSystem({ path: [dir], answers: { orcacompass: { stdout: '1.4.0\n' } } })
  const known = await describeCli(discoverCli(answering), answering, same)
  assert.equal(known.status, 'unknown')
  assert.equal(known.reportedVersion, '1.4.0')
  assert.equal(known.installedVersion, null)
})

test('package metadata without a usable version leaves the version unknown', () => {
  for (const [label, version] of [
    ['none', null],
    ['text', 'latest']
  ] as const) {
    const prefix = tempDir(`meta-${label}`)
    placeGlobalInstall(prefix, version)
    const [candidate] = discoverCli(fakeSystem({ path: [prefix] }))
    assert.equal(candidate?.kind, 'global')
    assert.equal(candidate?.version, null)
  }
  const broken = tempDir('meta-broken')
  placeCommand(broken, 'orcacompass')
  writeFile(join(broken, 'node_modules', 'orcacompass', 'package.json'), '{ not json')
  assert.equal(discoverCli(fakeSystem({ path: [broken] }))[0]?.kind, 'unresolved')
  // A different package under the expected folder name is not OrcaCompass.
  const other = tempDir('meta-other')
  placeCommand(other, 'orcacompass')
  writeFile(join(other, 'node_modules', 'orcacompass', 'package.json'), JSON.stringify({ name: 'sample-other-package', version: '9.9.9' }))
  assert.equal(discoverCli(fakeSystem({ path: [other] }))[0]?.packageDir, null)
})

test('a project-local or npx copy is transient, not a global installation', async () => {
  const project = tempDir('project')
  const local = join(project, 'node_modules', '.bin')
  placeCommand(local, 'orcacompass')
  const cache = join(tempDir('cache'), '_npx', 'sample', 'bin')
  placeCommand(cache, 'orcacompass')
  for (const dir of [local, cache]) {
    const sys = fakeSystem({ path: [dir], answers: { orcacompass: { stdout: '1.4.0' } } })
    const candidates = discoverCli(sys)
    assert.equal(candidates[0]?.kind, 'transient')
    const state = await describeCli(candidates, sys, same)
    assert.equal(state.status, 'unknown')
    assert.match(state.statusText, /temporary or project-local/)
  }
})

test('locations are redacted before they leave the worker', async () => {
  const home = tempDir('home')
  const { packageDir } = placeGlobalInstall(join(home, 'tools'), '1.4.0')
  const sys = fakeSystem({ path: [join(home, 'tools')], home, answers: { orcacompass: { stdout: '1.4.0' } } })
  const state = await describeCli(discoverCli(sys), sys, createRedactor(home))
  assert.equal(state.installs[0]!.location, `~${packageDir.slice(home.length)}`)
  assert.equal(JSON.stringify(state).includes(basename(home)), false)
})

test('missing Node.js and npm are reported, and nothing is run to find out', async () => {
  const sys = fakeSystem({ path: [tempDir('empty')] })
  const [node, npm] = await checkPrerequisites(sys)
  assert.deepEqual(node, { name: 'node', found: false, version: null, ok: false, note: 'Node.js was not found. Install Node.js 24, then press Refresh.' })
  assert.equal(npm?.name, 'npm')
  assert.equal(npm?.found, false)
  assert.equal(npm?.ok, false)
  assert.match(npm!.note!, /npm was not found/)
  assert.equal(sys.calls.length, 0)
})

test('Node.js versions are judged by number and only asked for --version', async () => {
  const bin = tempDir('bin')
  placeCommand(bin, 'node')
  placeCommand(bin, 'npm')
  const check = async (nodeVersion: string) => {
    const sys = fakeSystem({ path: [bin], answers: { node: { stdout: `${nodeVersion}\n` }, npm: { stdout: '10.9.0\n' } } })
    const found = await checkPrerequisites(sys)
    assert.deepEqual(
      sys.calls.map((call) => [commandOf(call.file), call.args]).sort(),
      [
        ['node', ['--version']],
        ['npm', ['--version']]
      ]
    )
    return found
  }

  const [current, npm] = await check('v24.1.0')
  assert.deepEqual(current, { name: 'node', found: true, version: '24.1.0', ok: true, note: null })
  assert.deepEqual(npm, { name: 'npm', found: true, version: '10.9.0', ok: true, note: null })

  const [older] = await check('v22.2.0')
  assert.equal(older?.ok, true)
  assert.match(older!.note!, /22\.15/)

  const [tooOld] = await check('v18.20.0')
  assert.equal(tooOld?.ok, false)
  assert.equal(tooOld?.version, '18.20.0')
  assert.match(tooOld!.note!, /Node\.js 20 or newer/)

  const [garbled] = await check('not a version')
  assert.equal(garbled?.found, true)
  assert.equal(garbled?.ok, false)
  assert.equal(garbled?.version, null)
  assert.match(garbled!.note!, /did not report a version/)
})

test('a tool that is found but does not answer is not ready', async () => {
  const bin = tempDir('bin')
  placeCommand(bin, 'node')
  placeCommand(bin, 'npm')
  const sys = fakeSystem({ path: [bin], answers: { node: { stdout: 'v24.1.0' }, npm: { code: 1, stderr: 'synthetic failure' } } })
  const [node, npm] = await checkPrerequisites(sys)
  assert.equal(node?.ok, true)
  assert.deepEqual(npm, { name: 'npm', found: true, version: null, ok: false, note: 'npm was found but did not report a version.' })

  const unstartable = fakeSystem({ path: [bin] })
  const [deadNode, deadNpm] = await checkPrerequisites(unstartable)
  assert.equal(deadNode?.ok, false)
  assert.equal(deadNode?.found, true)
  assert.equal(deadNpm?.ok, false)
})
