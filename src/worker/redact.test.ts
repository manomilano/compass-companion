import { assert, test } from 'orca/testing'
import { briefError, createRedactor, redactDeep } from './redact.ts'

// Synthetic paths and addresses only: "sample" is an invented user.
const windows = createRedactor('C:\\Users\\sample')
const posix = createRedactor('/home/sample')

test('the home folder becomes ~ in every spelling of it', () => {
  assert.equal(windows('C:\\Users\\sample\\AppData\\Roaming\\orcacompass\\config.json'), '~\\AppData\\Roaming\\orcacompass\\config.json')
  assert.equal(windows('C:/Users/sample/.agents/skills'), '~/.agents/skills')
  assert.equal(windows('{"path":"C:\\\\Users\\\\sample\\\\.agents"}'), '{"path":"~\\\\.agents"}')
  assert.equal(windows('c:\\users\\SAMPLE\\Documents'), '~\\Documents')
  assert.equal(windows('at C:\\Users\\sample'), 'at ~')
  assert.equal(posix('/home/sample/.config/orcacompass/config.json'), '~/.config/orcacompass/config.json')
  assert.equal(posix('cd /home/sample && ls /home/sample/projects'), 'cd ~ && ls ~/projects')
})

test('a home outside the usual folders is still redacted', () => {
  const custom = createRedactor('D:\\profiles\\sample-person')
  assert.equal(custom('D:\\profiles\\sample-person\\notes.txt'), '~\\notes.txt')
  assert.equal(custom('D:/profiles/sample-person/notes.txt'), '~/notes.txt')
  const mounted = createRedactor('/mnt/data/sample-person')
  assert.equal(mounted('/mnt/data/sample-person/notes.txt'), '~/notes.txt')
})

test('other people’s home folders are redacted too', () => {
  assert.equal(windows('C:\\Users\\another-person\\Documents\\x'), '~\\Documents\\x')
  assert.equal(windows('/home/another-person/project'), '~/project')
  assert.equal(windows('/Users/another-person/project'), '~/project')
  assert.equal(posix('E:\\Users\\another-person'), '~')
  assert.equal(posix('{"p":"C:\\\\Users\\\\another-person\\\\x"}'), '{"p":"~\\\\x"}')
})

test('addresses become <email>', () => {
  assert.equal(windows('contact sample.person+tag@mail.example.com today'), 'contact <email> today')
  assert.equal(windows('a@example.org,b_c@example.co.uk'), '<email>,<email>')
  assert.equal(windows('orcacompass@1.4.0'), 'orcacompass@1.4.0')
  assert.equal(windows('skills@1'), 'skills@1')
})

test('works without a known home, and ignores a home too short to be one', () => {
  for (const redact of [createRedactor(null), createRedactor(undefined), createRedactor(''), createRedactor('/')]) {
    assert.equal(redact('/home/sample/x and sample@example.com'), '~/x and <email>')
    assert.equal(redact('a/b/c'), 'a/b/c')
  }
})

test('text with nothing private is unchanged', () => {
  for (const text of ['', 'orcacompass status --json', 'C:\\Program Files\\nodejs\\node.exe', '/usr/local/bin/node', 'exit code 2', '~/.agents/skills/orcacompass']) {
    assert.equal(windows(text), text)
    assert.equal(posix(text), text)
  }
})

test('redacts every string in a nested value, keys included, without changing the original', () => {
  const original = {
    location: 'C:\\Users\\sample\\tools',
    count: 3,
    missing: null,
    flag: false,
    nested: [{ note: 'ask sample@example.com' }, 'C:/Users/sample/x', 7, null, [true, '/home/another-person/y']],
    'C:\\Users\\sample\\key': 'value'
  }
  const copy = structuredClone(original)
  assert.deepEqual(redactDeep(original, windows), {
    location: '~\\tools',
    count: 3,
    missing: null,
    flag: false,
    nested: [{ note: 'ask <email>' }, '~/x', 7, null, [true, '~/y']],
    '~\\key': 'value'
  })
  assert.deepEqual(original, copy)
  assert.equal(redactDeep('C:\\Users\\sample', windows), '~')
  assert.equal(redactDeep(5, windows), 5)
  assert.equal(redactDeep(null, windows), null)
  assert.equal(redactDeep(undefined, windows), undefined)
})

test('an error is shortened to its first lines, redacted and bounded', () => {
  const text = '\n  Error: cannot read C:\\Users\\sample\\config.json  \r\n\r\n  reported by sample@example.com\n third line\nfourth line\nfifth line\n'
  assert.equal(briefError(text, windows), 'Error: cannot read ~\\config.json reported by <email> third line fourth line')
  assert.equal(briefError('', windows), '')
  assert.equal(briefError('   \n\n', windows), '')
  const long = briefError('x'.repeat(500), windows)
  assert.equal(long.length, 401)
  assert.equal(long.endsWith('…'), true)
  assert.equal(briefError('abcdef', windows, 3), 'abc…')
  // Redaction happens before the cut, so a path is never left half shown.
  assert.equal(briefError(`${'y'.repeat(395)} C:\\Users\\sample\\secret-folder`, windows).includes('Users'), false)
})
