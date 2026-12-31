import { assert, test } from 'orca/testing'
import { cmdLine, createRunner, displayCommand, isCommandShim, quoteForCmd } from './exec.ts'

test('quotes every token for cmd.exe and wraps the line once', () => {
  assert.equal(cmdLine('C:\\Program Files\\nodejs\\npm.cmd', ['install', '-g', 'orcacompass@0.3.3']), '""C:\\Program Files\\nodejs\\npm.cmd" "install" "-g" "orcacompass@0.3.3""')
  assert.equal(isCommandShim('C:\\x\\npm.CMD'), true)
  assert.equal(isCommandShim('C:\\x\\node.exe'), false)
})

test('refuses anything cmd.exe could expand or split', () => {
  for (const bad of ['a"b', '%PATH%', 'a&b', 'a|b', 'a^b', '!x!', 'a\nb', 'a<b', 'a>b', '$(x)', 'a;b', 'trailing\\', '']) {
    assert.throws(() => quoteForCmd(bad), /refused/)
  }
})

test('shows a readable command without changing it', () => {
  assert.equal(displayCommand('orcacompass', ['install', '--skill-only', '--agent', 'claude-code']), 'orcacompass install --skill-only --agent claude-code')
  assert.equal(displayCommand('x', ['two words']), 'x "two words"')
})

test('runs a real process with stdin, and reports exit codes', async () => {
  const run = createRunner()
  const echo = await run(process.execPath, ['-e', 'process.stdin.on("data", (d) => process.stdout.write(String(d).toUpperCase()))'], { input: 'abc', timeoutMs: 20000 })
  assert.equal(echo.code, 0)
  assert.equal(echo.stdout, 'ABC')
  const failing = await run(process.execPath, ['-e', 'process.stderr.write("nope"); process.exit(3)'], { timeoutMs: 20000 })
  assert.equal(failing.code, 3)
  assert.equal(failing.stderr, 'nope')
})

test('stops a process on timeout and on cancellation', async () => {
  const run = createRunner()
  const slow = ['-e', 'setTimeout(() => {}, 60000)']
  const timedOut = await run(process.execPath, slow, { timeoutMs: 300 })
  assert.equal(timedOut.timedOut, true)
  const abort = new AbortController()
  const pending = run(process.execPath, slow, { timeoutMs: 20000, signal: abort.signal })
  setTimeout(() => abort.abort(), 200)
  const cancelled = await pending
  assert.equal(cancelled.cancelled, true)
  assert.ok(cancelled.durationMs < 15000)
  const never = await run(process.execPath, slow, { signal: abort.signal })
  assert.equal(never.cancelled, true)
})

test('reports a missing executable instead of throwing', async () => {
  const result = await createRunner()('this-executable-does-not-exist-anywhere', ['--version'], { timeoutMs: 5000 })
  assert.ok(result.error)
  assert.equal(result.code, null)
})

test('caps output', async () => {
  const result = await createRunner()(process.execPath, ['-e', 'process.stdout.write("x".repeat(200000)); setTimeout(() => {}, 30000)'], { maxOutputBytes: 1000, timeoutMs: 20000 })
  assert.equal(result.truncated, true)
})
