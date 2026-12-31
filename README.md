# Compass Companion

A community sidebar plugin for Orca that helps you install,
understand, configure and maintain OrcaCompass without leaving the app.

Compass Companion is an independent community project. It is not part of Orca and is not
endorsed by it. It is versioned separately from OrcaCompass.

OrcaCompass itself lives here:

- GitHub: <https://github.com/manomilano/orca-compass>
- Site and documentation: <https://manomilano.github.io/orca-compass/>

> **Status: private pre-release (0.1.0).** Not published to any registry or catalog, and no
> distribution license has been chosen yet.

## What it does

The top of the panel always shows the OrcaCompass version, one status and a single **Refresh**
that reads the open tab again.

| Tab | What you get |
| --- | --- |
| **Install** | A table of what is installed: the shared CLI and every Skill copy, with who uses it, its version and its state. Update, repair, install and check for updates, each behind a confirmation that names the agents, scope, target version and exact command. |
| **Agents** | Which agents OrcaCompass routes to and how full each one is. Select an agent for its usage windows. Unknown usage is shown as *Unknown*, never as zero. |
| **Routing** | A table of where each tier would go right now: agent, model and effort. Select a tier for the reasons, what is next in line and what was left out. Custom needs sit below, and every preview is a dry run. Under it, **Worker history** lists the workers Orca launched, newest first: what each was asked and which workspace it came from. Select one for the task's text, its Run, the model it ran with and, when OrcaCompass still has it, the route it was given. |
| **Settings** | The routing preferences OrcaCompass can change through its own commands. Edits form a draft; the unsaved changes are listed with Save and Discard, and Reset asks first. |

## What it never does

- It never installs or updates anything when the panel opens, and never turns on unattended
  updates. Every change is a plan you confirm first.
- Opening the panel contacts no network service. The npm registry is asked only when you press
  **Check for updates**, and the Skill installer runs only when you list your agents or start an
  update, install or repair.
- It does not route, score, compute quota or validate preferences itself. Those stay in
  OrcaCompass; the plugin runs a fixed set of OrcaCompass commands and validates their JSON.
- It never writes the OrcaCompass config file. Settings are saved through the CLI, which keeps
  keys this panel does not know.
- It never runs a remote project's commands on your computer. For a workspace on another host
  it shows a command to copy and a manual refresh instead.
- It never starts, stops or changes a worker. The history only reads Orca's own listings on this
  computer, and nothing it reads is stored: it is asked again each time.
- It collects no telemetry and sends no project data anywhere. Paths under your home folder are
  shortened to `~` before anything is displayed.

## Requirements

- Orca 1.4.248 or newer.
- Node.js 20 or newer on the search path (24 recommended), with npm, for installing OrcaCompass.

The plugin asks for one host capability, `workspace:read`, to know which project is focused. It
runs a worker process on the Orca host; Orca shows that in the approval prompt.

## Try it locally

```sh
npm install
npm run verify        # type check, tests, allowlist build + audit, validate, check

# Load the built folder as a development plugin. The first command prints exactly what
# access it would be granted and a fingerprint; re-run with that fingerprint to approve.
orca plugin dev load ./dist/compass-companion
orca plugin dev load ./dist/compass-companion --approve <fingerprint>

orca plugin open local.compass-companion       # show the panel in the right sidebar
orca plugin dev unload local.compass-companion # remove it again
```

There is no compile step: Orca loads the TypeScript sources directly, in the worker and in the
panel's page alike. `npm run build` copies an
allowlist of runtime files to `dist/compass-companion` and audits the result (no tests,
fixtures, notes, source maps, private paths, addresses or keys).

## Development

| Command | What it does |
| --- | --- |
| `npm run types` | Regenerates the Orca typings in `.orca/types` |
| `npm run typecheck` | `tsc` over `src` |
| `npm test` | Unit and panel tests (`orca plugin test`) |
| `npm run check` | Orca's own check of the manifest and what it contributes |
| `npm run build` | Allowlist build and audit into `dist/compass-companion` |
| `npm run art` | Renders the listing icon and cover from `art/` into `assets/` (needs Chrome or Edge) |
| `npm run integration` | Optional: exercises settings and installation with the real CLI in a throwaway profile (downloads from npm) |

Layout:

```text
orca-plugin.json     manifest (id compass-companion)
src/frame/           the panel: a page of its own (index.html, style.css, fonts, the mark)
src/frame/app.ts     panel state and the actions that change it
src/frame/views/     the masthead, the tabs and each tab's view, as plain view trees
src/frame/dom.ts     draws a view tree into the page and patches it on the next draw
src/worker.ts        worker entry: registers the request handlers
src/worker/          discovery, Skill inventory, the OrcaCompass adapter, operations, redaction
src/shared/          view models and pure logic shared by both sides
src/fixtures/        synthetic test data (never real profiles)
scripts/             build, artwork and integration scripts
art/                 sources of the listing icon and cover (HTML and SVG), with the OrcaCompass mark
assets/              the rendered icon and cover the manifest points at
docs/coverage.md     which OrcaCompass option maps to which control, command and test
```

### Look

The panel is an HTML page in Orca's sidebar, not a set of Orca's stock components, so it can
carry the look of the OrcaCompass site: deep-water background, foam text, ink frames with hard
shadows, small uppercase labels in the code face, and gold for the route, written as
`agent · model · effort`. It follows Orca's light and dark setting; the masthead stays dark in
both. Status is always written in words beside its colour, every control works from the
keyboard, and focus is shown with a gold ring.

The mark in the masthead, the listing icon and the cover is the OrcaCompass project's own
(`art/brand/mark.svg`, copied unchanged to `src/frame/mark.svg`), used with that project's
permission; it stays the project's and is not relicensed here.

The two typefaces, Bangers and JetBrains Mono, are shipped with the panel as WOFF2 files under
the SIL Open Font License 1.1; each licence text sits beside them in `src/frame/fonts/`. They
are copied from the `@fontsource` development dependencies, which also render the listing
images. Nothing is fetched from the network: fonts, styles and the mark are all in the plugin.

### Conventions

- Conventional Commits, one logical change per commit.
- Tests use temporary profiles and synthetic fixtures. Never commit real configuration, usage
  snapshots, prompts, account identifiers or screenshots of a real profile.
- Commands are fixed argument arrays run through approved executables. Nothing from a
  workspace is ever interpolated into a command line.
- A capability OrcaCompass does not offer is hidden with a short explanation, not emulated.

## Known limits

- **Worker history** comes from Orca's record of its workers (the request, the workspace, the
  Run, the model), joined with OrcaCompass's own record of the route. OrcaCompass keeps that
  record for about an hour after a worker ends, and only for workers it routed, so older rows
  say "No OrcaCompass route on record". Which tier was asked for, and why a route won, is not
  recorded by any OrcaCompass release; the panel does not reconstruct it.
- The history lists the newest 40 workers and reads tasks for up to 8 Runs; a request Orca does
  not return is shown as Unknown.
- **Agent names per Skill copy** come from the Skill installer's inventory, which needs `npx`
  and may contact npm, so they load when you ask for them or start an update.
- **Which copy an agent loads** when the same agent folder has the Skill in both the project and
  the user folder is not verified; the panel says so instead of guessing.
- Settings that OrcaCompass only supports editing by hand are listed in
  [docs/coverage.md](docs/coverage.md) and are left untouched.
