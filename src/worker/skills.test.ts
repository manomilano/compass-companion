import { afterEach, assert, test } from 'orca/testing'
import { rmSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { cleanupTemp, linkDir, skillText, tempDir, writeFile } from '../fixtures/disk.ts'
import { createRedactor } from './redact.ts'
import { classifyCopy, copyKey, describeCopies, isAgentId, parseInventory, parseSkillVersion, scanSkillCopies, type FoundCopy } from './skills.ts'

afterEach(cleanupTemp)

const same = (text: string) => text
const NO_INVENTORY = { global: null, project: null }

function placeSkill(root: string, folder: string, content: string | Buffer | null): string {
  const dir = join(root, ...folder.split('/'), 'skills', 'orcacompass')
  if (content === null) writeFile(join(dir, 'notes.txt'), 'synthetic: a copy without its Skill file')
  else writeFile(join(dir, 'SKILL.md'), content)
  return dir
}

function copy(content: string | null, overrides: Partial<FoundCopy> = {}): FoundCopy {
  return {
    scope: 'global',
    realDir: join('sample-root', '.example-agent', 'skills', 'orcacompass'),
    folders: ['.example-agent'],
    paths: [],
    content: content === null ? null : Buffer.from(content),
    readError: content === null ? 'EACCES' : null,
    ...overrides
  }
}

test('reads the version a Skill file carries, and nothing it cannot rely on', () => {
  assert.equal(parseSkillVersion(skillText('1.4.0')), '1.4.0')
  assert.equal(parseSkillVersion(skillText('1.4.0-rc.1')), '1.4.0-rc.1')
  assert.equal(parseSkillVersion(skillText(null)), null)
  assert.equal(parseSkillVersion(''), null)
  // The same stamp twice is one version; two different stamps are not reliable.
  assert.equal(parseSkillVersion(skillText('1.4.0', 'Also `orcacompass route --need coding=mid --skill 1.4.0`.')), '1.4.0')
  assert.equal(parseSkillVersion(skillText('1.4.0', 'Also `orcacompass route --need coding=mid --skill 1.3.0`.')), null)
  // A declared front matter version wins over the stamp; an unusable one does not.
  assert.equal(parseSkillVersion('---\nname: orcacompass\nversion: "2.0.1"\n---\nRun --skill 1.4.0\n'), '2.0.1')
  assert.equal(parseSkillVersion('---\r\nversion: 2.0.1\r\n---\r\nbody\r\n'), '2.0.1')
  assert.equal(parseSkillVersion('---\nversion: latest\n---\nRun --skill 1.4.0\n'), '1.4.0')
  // A version line outside the front matter is body text, not a declaration.
  assert.equal(parseSkillVersion('# Sample\n\nversion: 3.0.0\n'), null)
})

test('classifies a copy against the Skill bundled with the CLI', () => {
  const bundled = Buffer.from(skillText('1.4.0'))
  const status = (content: string | null, cliVersion: string | null = '1.4.0', against: Buffer | null = bundled) => classifyCopy(copy(content), against, cliVersion)

  assert.deepEqual(status(skillText('1.4.0')), { version: '1.4.0', status: 'current', statusText: 'Matches the Skill bundled with the installed CLI.' })
  // Line endings rewritten by a checkout are not an edit.
  assert.equal(status(skillText('1.4.0').replace(/\n/g, '\r\n')).status, 'current')

  const stale = status(skillText('1.3.0'))
  assert.equal(stale.status, 'stale')
  assert.equal(stale.version, '1.3.0')
  assert.match(stale.statusText, /Older than the installed CLI \(1\.4\.0\)/)

  const newer = status(skillText('1.5.0'))
  assert.equal(newer.status, 'incompatible')
  assert.match(newer.statusText, /update the CLI first/)

  const edited = status(skillText('1.4.0', 'A line added by hand.'))
  assert.equal(edited.status, 'modified')
  assert.equal(edited.version, '1.4.0')

  const unstamped = status(skillText(null))
  assert.equal(unstamped.status, 'unknown')
  assert.equal(unstamped.version, null)
  assert.match(unstamped.statusText, /no reliable version stamp/)

  const unreadable = status(null)
  assert.deepEqual(unreadable, { version: null, status: 'unreadable', statusText: 'Cannot be read (EACCES).' })
})

test('a copy that cannot be compared stays unknown rather than being called stale or current', () => {
  const bundled = Buffer.from(skillText('1.4.0'))
  const noCli = classifyCopy(copy(skillText('1.3.0')), bundled, null)
  assert.equal(noCli.status, 'unknown')
  assert.equal(noCli.version, '1.3.0')
  const noBundle = classifyCopy(copy(skillText('1.3.0')), null, '1.4.0')
  assert.equal(noBundle.status, 'unknown')
  assert.match(noBundle.statusText, /Cannot be compared/)
  // Even a copy stamped with the CLI's own version is not called current without the bundle.
  assert.equal(classifyCopy(copy(skillText('1.4.0')), null, '1.4.0').status, 'unknown')
  assert.equal(classifyCopy(copy(skillText('1.3.0')), bundled, 'not-a-version').status, 'unknown')
  assert.equal(classifyCopy(copy(null, { readError: null }), bundled, '1.4.0').statusText, 'Cannot be read (unknown error).')
})

test('finds copies in agent folders at each supported depth and nowhere else', () => {
  const home = tempDir('home')
  placeSkill(home, '.example-agent', skillText('1.4.0'))
  placeSkill(home, '.second-agent/config', skillText('1.4.0', 'second'))
  placeSkill(home, '.config/third-agent', skillText('1.4.0', 'third'))
  placeSkill(home, '.config/sample-vendor/fourth-agent', skillText('1.4.0', 'fourth'))
  // None of these are agent folders.
  placeSkill(home, 'visible-folder', skillText('1.4.0'))
  placeSkill(home, '.git', skillText('1.4.0'))
  placeSkill(home, '.example-agent/node_modules', skillText('1.4.0'))
  placeSkill(home, '.deep/one/two', skillText('1.4.0'))
  writeFile(join(home, '.other-agent', 'skills', 'another-skill', 'SKILL.md'), skillText('1.4.0'))

  const found = scanSkillCopies(home, 'global')
  assert.deepEqual(found.map((item) => item.folders).flat().sort(), ['.config/sample-vendor/fourth-agent', '.config/third-agent', '.example-agent', '.second-agent/config'])
  for (const item of found) {
    assert.equal(item.scope, 'global')
    assert.equal(item.readError, null)
    assert.equal(item.folders.length, 1)
    assert.equal(item.paths.length, 1)
    assert.ok(item.content)
  }
})

test('a root that is missing or not a folder holds no copies', () => {
  const home = tempDir('home')
  assert.deepEqual(scanSkillCopies(join(home, 'no-such-project'), 'project'), [])
  assert.deepEqual(scanSkillCopies(writeFile(join(home, 'a-file.txt'), 'x'), 'project'), [])
  assert.deepEqual(scanSkillCopies(home, 'global'), [])
})

test('a stale project copy and a current global copy are told apart', () => {
  const home = tempDir('home')
  const project = tempDir('project')
  const bundled = Buffer.from(skillText('1.4.0'))
  placeSkill(home, '.agents', bundled)
  placeSkill(project, '.example-agent', skillText('1.3.0'))

  const found = [...scanSkillCopies(home, 'global'), ...scanSkillCopies(project, 'project')]
  const copies = describeCopies(found, bundled, '1.4.0', NO_INVENTORY, same)
  assert.deepEqual(
    copies.map((item) => [item.scope, item.folders, item.version, item.status, item.overlap, item.agents]),
    [
      ['global', ['.agents'], '1.4.0', 'current', false, null],
      ['project', ['.example-agent'], '1.3.0', 'stale', false, null]
    ]
  )
  assert.notEqual(copies[0]!.key, copies[1]!.key)
})

test('every kind of copy on disk gets its own status', () => {
  const home = tempDir('home')
  const bundled = Buffer.from(skillText('1.4.0'))
  placeSkill(home, '.current-agent', bundled)
  placeSkill(home, '.stale-agent', skillText('1.2.0'))
  placeSkill(home, '.newer-agent', skillText('2.0.0'))
  placeSkill(home, '.edited-agent', skillText('1.4.0', 'Edited by hand.'))
  placeSkill(home, '.unstamped-agent', skillText(null))
  placeSkill(home, '.empty-agent', null)
  placeSkill(home, '.oversized-agent', Buffer.alloc(1024 * 1024 + 1, 0x61))

  const copies = describeCopies(scanSkillCopies(home, 'global'), bundled, '1.4.0', NO_INVENTORY, same)
  const byFolder = Object.fromEntries(copies.map((item) => [item.folders[0], item]))
  assert.equal(copies.length, 7)
  assert.equal(byFolder['.current-agent']?.status, 'current')
  assert.equal(byFolder['.stale-agent']?.status, 'stale')
  assert.equal(byFolder['.newer-agent']?.status, 'incompatible')
  assert.equal(byFolder['.edited-agent']?.status, 'modified')
  assert.equal(byFolder['.unstamped-agent']?.status, 'unknown')
  assert.equal(byFolder['.unstamped-agent']?.version, null)
  assert.equal(byFolder['.empty-agent']?.status, 'unreadable')
  assert.equal(byFolder['.empty-agent']?.version, null)
  assert.match(byFolder['.empty-agent']!.statusText, /ENOENT/)
  assert.equal(byFolder['.oversized-agent']?.status, 'unreadable')
  assert.match(byFolder['.oversized-agent']!.statusText, /larger than expected/)
})

test('agent folders linked to one copy are one copy, listed with every folder', () => {
  const home = tempDir('home')
  const canonical = placeSkill(home, '.agents', skillText('1.4.0'))
  const linked = join(home, '.linked-agent', 'skills', 'orcacompass')
  const deeper = join(home, '.config', 'deep-agent', 'skills', 'orcacompass')
  if (!linkDir(canonical, linked) || !linkDir(canonical, deeper)) return // This machine refuses to create links.

  const found = scanSkillCopies(home, 'global')
  assert.equal(found.length, 1)
  assert.equal(found[0]!.realDir, canonical)
  assert.deepEqual([...found[0]!.folders].sort(), ['.agents', '.config/deep-agent', '.linked-agent'])
  assert.equal(found[0]!.paths.length, 3)
  const [described] = describeCopies(found, Buffer.from(skillText('1.4.0')), '1.4.0', NO_INVENTORY, same)
  assert.deepEqual(described?.folders, ['.agents', '.config/deep-agent', '.linked-agent'])
  assert.equal(described?.status, 'current')
})

test('a link whose target is gone is reported as unreadable, not skipped', () => {
  const home = tempDir('home')
  const target = join(tempDir('target'), 'skills', 'orcacompass')
  writeFile(join(target, 'SKILL.md'), skillText('1.4.0'))
  if (!linkDir(target, join(home, '.linked-agent', 'skills', 'orcacompass'))) return // This machine refuses to create links.
  // Remove only the link's target; the temporary roots themselves are removed after the test.
  rmSync(target, { recursive: true, force: true })

  const found = scanSkillCopies(home, 'global')
  assert.equal(found.length, 1)
  assert.equal(found[0]!.content, null)
  assert.ok(found[0]!.readError)
  assert.equal(classifyCopy(found[0]!, Buffer.from(skillText('1.4.0')), '1.4.0').status, 'unreadable')
})

test('the same agent folder in both scopes is flagged as overlapping', () => {
  const home = tempDir('home')
  const project = tempDir('project')
  placeSkill(home, '.agents', skillText('1.4.0'))
  placeSkill(home, '.only-global-agent', skillText('1.4.0', 'other'))
  placeSkill(project, '.agents', skillText('1.3.0'))
  placeSkill(project, '.only-project-agent', skillText('1.3.0', 'other'))

  const found = [...scanSkillCopies(home, 'global'), ...scanSkillCopies(project, 'project')]
  const copies = describeCopies(found, Buffer.from(skillText('1.4.0')), '1.4.0', NO_INVENTORY, same)
  assert.deepEqual(
    copies.map((item) => [item.scope, item.folders[0], item.overlap]).sort(),
    [
      ['global', '.agents', true],
      ['global', '.only-global-agent', false],
      ['project', '.agents', true],
      ['project', '.only-project-agent', false]
    ]
  )
})

test('agents stay unknown until the installer inventory is loaded, then come from it', () => {
  const home = tempDir('home')
  const project = tempDir('project')
  const listed = placeSkill(home, '.agents', skillText('1.4.0'))
  placeSkill(home, '.unlisted-agent', skillText('1.4.0', 'other'))
  placeSkill(project, '.agents', skillText('1.4.0'))
  const found = [...scanSkillCopies(home, 'global'), ...scanSkillCopies(project, 'project')]
  const bundled = Buffer.from(skillText('1.4.0'))

  const before = describeCopies(found, bundled, '1.4.0', NO_INVENTORY, same)
  assert.deepEqual(before.map((item) => item.agents), [null, null, null])

  const agents = [
    { id: 'example-agent', name: 'Example Agent' },
    { id: 'second-agent', name: 'Second Agent' }
  ]
  const inventory = {
    global: [
      { name: 'another-skill', path: listed, scope: 'global' as const, agents: [{ id: 'wrong-agent', name: 'Wrong' }] },
      { name: 'OrcaCompass', path: listed, scope: 'global' as const, agents },
      { name: 'orcacompass', path: null, scope: 'global' as const, agents: [{ id: 'pathless-agent', name: 'Pathless' }] }
    ],
    project: null
  }
  const after = describeCopies(found, bundled, '1.4.0', inventory, same)
  const byFolder = Object.fromEntries(after.map((item) => [`${item.scope}:${item.folders[0]}`, item.agents]))
  assert.deepEqual(byFolder['global:.agents'], agents)
  // Loaded, but the installer links no agent to this folder.
  assert.deepEqual(byFolder['global:.unlisted-agent'], [])
  // The project inventory was not loaded: still unknown, never an empty list.
  assert.equal(byFolder['project:.agents'], null)
})

test('copy keys are stable, scoped, and carry no path', () => {
  const home = tempDir('home')
  placeSkill(home, '.agents', skillText('1.4.0'))
  const [first] = scanSkillCopies(home, 'global')
  const [again] = scanSkillCopies(home, 'global')
  const [asProject] = scanSkillCopies(home, 'project')
  assert.match(copyKey(first!), /^global:[0-9a-f]{16}$/)
  assert.equal(copyKey(first!), copyKey(again!))
  assert.notEqual(copyKey(first!), copyKey(asProject!))
  assert.match(copyKey(asProject!), /^project:/)
})

test('copy locations are redacted', () => {
  const home = tempDir('home')
  placeSkill(home, '.agents', skillText('1.4.0'))
  const [described] = describeCopies(scanSkillCopies(home, 'global'), null, null, NO_INVENTORY, createRedactor(home))
  assert.equal(described?.location, ['~', '.agents', 'skills', 'orcacompass'].join(sep))
  assert.equal(JSON.stringify(described).includes(basename(home)), false)
})

test('only the installer’s own spelling of an agent id is accepted', () => {
  for (const id of ['example-agent', 'agent2', '9lives', 'a', 'a'.repeat(64)]) assert.equal(isAgentId(id), true, id)
  for (const id of ['', '-leading', '--global', 'Example', 'two words', 'a_b', 'a.b', '../up', 'a/b', 'a;b', 'a&b', '$(x)', 'a\nb', 'a'.repeat(65)]) {
    assert.equal(isAgentId(id), false, id)
  }
})

test('reads the installer inventory and keeps each agent with its own name', () => {
  const text = JSON.stringify([
    { name: 'orcacompass', path: '/sample/.agents/skills/orcacompass', scope: 'global', agents: ['Example Agent', 'Second Agent'], agentIds: ['example-agent', 'second-agent'] },
    { name: 'another-skill', path: '/sample/.agents/skills/another-skill', agents: ['Example Agent'], agentIds: ['example-agent'] }
  ])
  assert.deepEqual(parseInventory(text, 'project'), [
    {
      name: 'orcacompass',
      path: '/sample/.agents/skills/orcacompass',
      scope: 'global',
      agents: [
        { id: 'example-agent', name: 'Example Agent' },
        { id: 'second-agent', name: 'Second Agent' }
      ]
    },
    // No scope reported: the scope that was asked for.
    { name: 'another-skill', path: '/sample/.agents/skills/another-skill', scope: 'project', agents: [{ id: 'example-agent', name: 'Example Agent' }] }
  ])
})

test('unsafe agent ids are dropped without shifting the names of the others', () => {
  const text = JSON.stringify([
    { name: 'orcacompass', path: '/sample', agents: ['Unsafe One', 'Example Agent', 'Unsafe Two', 'Second Agent'], agentIds: ['--global', 'example-agent', 'two words', 'second-agent'] }
  ])
  assert.deepEqual(parseInventory(text, 'global')?.[0]?.agents, [
    { id: 'example-agent', name: 'Example Agent' },
    { id: 'second-agent', name: 'Second Agent' }
  ])
})

test('an inventory with missing or wrong fields is read as far as it can be trusted', () => {
  const text = JSON.stringify([
    null,
    'text',
    42,
    { path: '/sample/no-name' },
    { name: 7 },
    { name: 'bare' },
    { name: 'mismatched', path: 12, scope: 'elsewhere', agents: ['Only One Name'], agentIds: ['example-agent', 'second-agent', 3, null] },
    { name: 'wrong-types', agents: 'Example Agent', agentIds: 'example-agent' }
  ])
  assert.deepEqual(parseInventory(text, 'global'), [
    { name: 'bare', path: null, scope: 'global', agents: [] },
    // Names that do not line up with the ids are not guessed: the id stands in.
    {
      name: 'mismatched',
      path: null,
      scope: 'global',
      agents: [
        { id: 'example-agent', name: 'example-agent' },
        { id: 'second-agent', name: 'second-agent' }
      ]
    },
    { name: 'wrong-types', path: null, scope: 'global', agents: [] }
  ])
  assert.deepEqual(parseInventory('[]', 'global'), [])
})

test('an inventory that is not a JSON list is no inventory', () => {
  for (const text of ['', 'not json', '{"name":"orcacompass"}', 'null', '"text"', '[{"name": "orcacompass"']) {
    assert.equal(parseInventory(text, 'global'), null)
  }
})
