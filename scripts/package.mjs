// Builds the folder Orca loads: an allowlist of runtime files copied to dist/compass-companion.
// Orca runs TypeScript as written, so there is nothing to compile; the point of this step is
// that only named runtime assets leave the checkout, and that the result is audited.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const out = join(root, 'dist', 'compass-companion')

/** Everything that ships. A file not matched here is never copied, whatever Git ignores. */
const ROOT_FILES = ['orca-plugin.json']
const SOURCE_DIR = 'src'
/** The listing artwork, rendered by `npm run art` and named one by one. */
const IMAGE_FILES = ['assets/icon.png', 'assets/cover.png']
/** The panel's page: its markup, styles, the OrcaCompass mark, and the typefaces with their licences. */
const FRAME_FILES = [
  'src/frame/index.html',
  'src/frame/style.css',
  'src/frame/mark.svg',
  'src/frame/fonts/bangers-latin-400.woff2',
  'src/frame/fonts/jetbrains-mono-latin-400.woff2',
  'src/frame/fonts/jetbrains-mono-latin-700.woff2',
  'src/frame/fonts/OFL-Bangers.txt',
  'src/frame/fonts/OFL-JetBrainsMono.txt'
]
/** PNG chunks an image may carry: pixels and colour only, never text or camera metadata. */
const PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'sRGB', 'gAMA', 'cHRM', 'pHYs', 'sBIT', 'tRNS', 'bKGD'])
const isRuntimeSource = (path) => /\.(ts|tsx)$/.test(path) && !/\.(test|check)\.tsx?$/.test(path) && !path.split('/').includes('fixtures')

/** The chunk types of a PNG, in order; `not-a-png` when the file is something else. */
function pngChunks(bytes) {
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) return ['not-a-png']
  const types = []
  for (let at = 8; at + 8 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) types.push(bytes.toString('latin1', at + 4, at + 8))
  return types
}

function walk(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(path))
    else if (entry.isFile()) files.push(path)
  }
  return files
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const shipped = []
for (const file of [...ROOT_FILES, ...IMAGE_FILES, ...FRAME_FILES]) {
  mkdirSync(dirname(join(out, file)), { recursive: true })
  cpSync(join(root, file), join(out, file))
  shipped.push(file)
}
for (const file of walk(join(root, SOURCE_DIR))) {
  const name = relative(root, file).split(sep).join('/')
  if (!isRuntimeSource(name)) continue
  mkdirSync(dirname(join(out, name)), { recursive: true })
  cpSync(file, join(out, name))
  shipped.push(name)
}

// Audit the result itself, not the intent: what is in the folder, and what it contains.
const problems = []
const home = homedir()
const user = userInfo().username
const forbidden = [
  { what: 'a home folder path', test: (text) => text.includes(home) || text.includes(home.replaceAll('\\', '/')) || text.includes(home.replaceAll('\\', '\\\\')) },
  { what: 'the local user name', test: (text) => user.length >= 3 && new RegExp(`(^|[^A-Za-z0-9])${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`, 'i').test(text) },
  { what: 'an email address', test: (text) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(text.replace(/orcacompass@|skills@|\$\{CLI_NAME\}@/g, '')) },
  { what: 'a private key or token', test: (text) => /BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}/.test(text) }
]
const actual = walk(out).map((file) => relative(out, file).split(sep).join('/')).sort()
for (const name of actual) {
  if (!shipped.includes(name)) problems.push(`${name}: not on the allowlist`)
  if (/\.local\.|(^|\/)\.env|\.pem$|\.key$|\.map$/.test(name)) problems.push(`${name}: a private or generated file`)
  if (name.endsWith('.png')) {
    // An image is checked by its structure: text rules do not apply to pixels.
    for (const chunk of pngChunks(readFileSync(join(out, name)))) if (!PNG_CHUNKS.has(chunk)) problems.push(`${name}: carries a ${chunk} chunk (text or metadata)`)
    continue
  }
  if (name.endsWith('.woff2')) {
    // A typeface is checked by its signature; it is a third-party file shipped unchanged.
    if (readFileSync(join(out, name)).toString('latin1', 0, 4) !== 'wOF2') problems.push(`${name}: not a WOFF2 font`)
    continue
  }
  const text = readFileSync(join(out, name), 'utf8')
  for (const rule of forbidden) if (rule.test(text)) problems.push(`${name}: contains ${rule.what}`)
}
const manifest = JSON.parse(readFileSync(join(out, 'orca-plugin.json'), 'utf8'))
for (const referenced of [manifest.main, manifest.icon, manifest.cover?.path, ...(manifest.contributes?.panels ?? []).map((panel) => panel.entry)]) {
  if (!referenced || !existsSync(join(out, referenced))) problems.push(`${referenced}: named by the manifest but not in the build`)
}
const pluginVersion = /PLUGIN_VERSION = '([^']+)'/.exec(readFileSync(join(out, 'src', 'worker.ts'), 'utf8'))?.[1]
if (pluginVersion !== manifest.version) problems.push(`worker reports version ${pluginVersion} but the manifest says ${manifest.version}`)

const digest = createHash('sha256')
let bytes = 0
for (const name of actual) {
  const content = readFileSync(join(out, name))
  bytes += statSync(join(out, name)).size
  digest.update(name).update('\0').update(content)
}
const report = { plugin: `${manifest.id}@${manifest.version}`, files: actual, bytes, sha256: digest.digest('hex'), problems }
writeFileSync(join(root, 'dist', 'build-report.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`${report.plugin}: ${actual.length} files, ${bytes} bytes, sha256 ${report.sha256.slice(0, 16)}…`)
for (const name of actual) console.log(`  ${name}`)
if (problems.length) {
  console.error(`\nBuild audit failed:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`)
  process.exit(1)
}
console.log('Build audit passed: only allowlisted runtime files, no private paths, names, addresses or keys.')
