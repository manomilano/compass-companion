import { assert, test } from 'orca/testing'
import { compareVersions, isVersion, parseVersion } from './semver.ts'

test('parses x.y.z with an optional v, prerelease and build', () => {
  assert.deepEqual(parseVersion('1.2.3'), { parts: [1, 2, 3], pre: null })
  assert.deepEqual(parseVersion('v10.20.30'), { parts: [10, 20, 30], pre: null })
  assert.deepEqual(parseVersion(' 1.2.3-beta.1 \n'), { parts: [1, 2, 3], pre: 'beta.1' })
  assert.deepEqual(parseVersion('1.2.3+build.7'), { parts: [1, 2, 3], pre: null })
})

test('anything else is not a version', () => {
  for (const bad of ['', '1.2', '1.2.3.4', 'latest', 'x1.2.3', '1.2.x', '1.2.3-', null, undefined]) {
    assert.equal(parseVersion(bad), null)
    assert.equal(isVersion(bad), false)
  }
  assert.equal(isVersion('0.0.1'), true)
})

test('orders releases by number, not by text', () => {
  assert.ok(compareVersions('1.9.0', '1.10.0')! < 0)
  assert.ok(compareVersions('2.0.0', '1.99.99')! > 0)
  assert.ok(compareVersions('1.2.4', '1.2.3')! > 0)
  assert.equal(compareVersions('v1.2.3', '1.2.3+build'), 0)
})

test('a prerelease is older than its release', () => {
  assert.ok(compareVersions('1.2.3-rc.1', '1.2.3')! < 0)
  assert.ok(compareVersions('1.2.3', '1.2.3-rc.1')! > 0)
  assert.equal(compareVersions('1.2.3-rc.1', '1.2.3-rc.1'), 0)
  assert.ok(compareVersions('1.2.3-alpha', '1.2.3-beta')! < 0)
  assert.ok(compareVersions('1.2.4-alpha', '1.2.3')! > 0)
})

test('comparing with something that is not a version gives null, never a guess', () => {
  assert.equal(compareVersions('1.2.3', null), null)
  assert.equal(compareVersions(undefined, '1.2.3'), null)
  assert.equal(compareVersions('unknown', '1.2.3'), null)
  assert.equal(compareVersions('1.2.3', ''), null)
})
