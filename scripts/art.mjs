// Renders the listing artwork (art/*.html) to assets/*.png with a Chrome or Edge already on this
// computer. Run by hand when the artwork changes: `npm run art`. Nothing here is part of the built plugin except the PNGs.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const TARGETS = [
  { page: 'art/icon.html', out: 'assets/icon.png', width: 512, height: 512, maxBytes: 256 * 1024 },
  { page: 'art/cover.html', out: 'assets/cover.png', width: 1600, height: 1000, maxBytes: 1024 * 1024 },
  { page: 'art/shot-agents.html', out: 'assets/screenshot-agents.png', width: 1600, height: 1000, maxBytes: 1536 * 1024 },
  { page: 'art/shot-models.html', out: 'assets/screenshot-models.png', width: 1600, height: 1000, maxBytes: 1536 * 1024 },
  { page: 'art/shot-simulate.html', out: 'assets/screenshot-simulate.png', width: 1600, height: 1000, maxBytes: 1536 * 1024 },
  { page: 'art/shot-workers.html', out: 'assets/screenshot-workers.png', width: 1600, height: 1000, maxBytes: 1536 * 1024 },
  { page: 'art/shot-setup.html', out: 'assets/screenshot-setup.png', width: 1600, height: 1000, maxBytes: 1536 * 1024 }
]
const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean)

const browser = CANDIDATES.find((path) => existsSync(path))
if (!browser) {
  console.error('No Chrome or Edge found. Set CHROME_PATH to one.')
  process.exit(1)
}
mkdirSync(join(root, 'assets'), { recursive: true })
let failed = false
for (const target of TARGETS) {
  const out = join(root, target.out)
  const result = spawnSync(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--allow-file-access-from-files',
      '--force-device-scale-factor=1',
      '--virtual-time-budget=4000',
      `--window-size=${target.width},${target.height}`,
      `--screenshot=${out}`,
      pathToFileURL(join(root, target.page)).href
    ],
    { stdio: 'ignore', timeout: 60_000 }
  )
  if (result.status !== 0 || !existsSync(out)) {
    console.error(`${target.out}: the browser did not write it.`)
    failed = true
    continue
  }
  const png = readFileSync(out)
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const bytes = statSync(out).size
  const fits = width === target.width && height === target.height && bytes <= target.maxBytes
  console.log(`${target.out}: ${width}×${height}, ${bytes} bytes${fits ? '' : ' (outside the manifest limits)'}`)
  if (!fits) failed = true
}
process.exit(failed ? 1 : 0)
