# Compass Companion

The OrcaCompass project’s own sidebar panel for Orca: a visual way to follow how OrcaCompass
routes your workers, and to install, configure and maintain it without leaving the app.

![OrcaCompass Companion, a sidebar panel for Orca, beside two captures of it: the Agents tab with each agent’s usage, and a simulated route request.](assets/cover.png)

Compass Companion is made by the OrcaCompass project. It is a community plugin: it is not part
of Orca and is not endorsed by it. It is versioned separately from OrcaCompass.

OrcaCompass itself lives here:

- GitHub: <https://github.com/manomilano/orca-compass>
- Site and documentation: <https://manomilano.github.io/orca-compass/>

> **Status: pre-release (0.1.0).** Not listed in Orca's plugin catalog yet and not tagged as a
> release. Licensed under [Apache-2.0](LICENSE).

## What it does

The panel opens on **Agents** when the CLI is installed and **Setup** otherwise.
The top bar keeps the installed version, status and **Refresh** for the open tab in view.
**Check for updates** asks npm once for the latest release, which is the CLI and its Skill
together; Skill copies are then compared with the Skill that CLI carries. If checks are off,
you first choose whether to make an exception. When an update is known, the bar names it and
offers **Update**: one plan for the CLI and the Skill copies that follow it, so a copy is not
left one release behind. Copies you edited, or whose version cannot be read, are only replaced
when you pick them yourself. Review the agents, scope, target and exact commands before pressing **Run**.

| Tab | What you get |
| --- | --- |
| **Agents** | Routing agents first, with usage and resets. An agent with separate limits for separate models shows one figure per group of models. Select an agent for all its windows. Missing readings say *Unknown*. Quieter rows explain why an agent is unavailable. |
| **Models** | Every model your agents can run, strongest first as OrcaCompass ranks them for **Coding**, **Agentic** or **Reasoning** work, with its tier from Light to Frontier. Search by model, agent or tier. Select a model for all three scores. **Simulate a route request** sends OrcaCompass the rating an orchestrating agent would send (coding, agentic, reasoning and effort) as a dry run, and shows the route it would get with today’s usage. **Why this route** and **Left out** open the figures behind the answer, with links to the part of OrcaCompass’s documentation that explains them. |
| **Workers** | The workers Orca launched, in progress and ended: each request with the project it worked in. Select a worker for the whole text of its task, the project path, the session that orchestrated it, and the agent, model and effort it ran with. |
| **Setup** | The focused project or computer-wide scope, CLI version and Skill coverage, then the settings: agents, a favorite model per tier, a usage limit and blocked models. Two more questions, each with its answer in the title, hold accounts with unknown usage and release checks, and **Reset routing preferences** sits below them. An edit is a draft: while it is not saved, a bar stays at the bottom of every tab with the number of changes, **Save** and **Discard**, and the Setup tab carries a dot. The bar opens to show what changed. **Is OrcaCompass installed correctly?** explains the CLI and the Skill, lists each with its version, folder and state, and holds the agent inventory, installing for another agent, and updating or reinstalling a single copy. |

The ranking is one `orcacompass ranking` read per axis, kept until you press Refresh. Its
order and scores are OrcaCompass's; a model it has no scores for is listed as *Unranked*, never
as zero. Agents and Workers share one status read. While Agents is
visible the panel refreshes status about every five minutes, waiting for pending requests to
finish. While Workers is visible the list is read again about twice a minute as long as a
worker is in progress, and about every five minutes otherwise; Refresh reads it at once. A
panel that is not in view reads nothing. A simulated request has its own
timestamp. Press **Run again** to run it again.

Priority follows the first appearance of each agent in OrcaCompass’s ordered quota buckets.
On 0.3.3 this comes from a Daily dry run. Unranked routing agents follow in status order,
then unavailable agents. If no order is reported, the panel says so. An individual tier can
pick differently because its needs and your preferences also matter.

## What it never does

- It never installs or updates anything when the panel opens, and never turns on unattended
  updates. Every change is a plan you confirm first.
- Opening the panel contacts no network service. The panel checks npm for releases only when you press
  **Check for updates** or **Check CLI release** under **Is OrcaCompass installed correctly?**. Status and dry runs use cached
  or bundled model evidence. Listing agents and preparing Skill changes can run npx, which
  may contact npm. Confirmed installs, repairs and updates can download packages. A documentation
  link opens in your browser only when you press it.
- It does not route, score, compute quota or validate preferences itself. Those stay in
  OrcaCompass; the plugin runs a fixed set of OrcaCompass commands and validates their JSON.
- It never writes the OrcaCompass config file. Settings are saved through the CLI, which keeps
  keys this panel does not know.
- It never runs a remote project's commands on your computer. For a workspace on another host
  it explains the restriction and keeps installation controls local to this computer.
- It never starts, stops or changes a worker. The history only reads Orca's own listings on this
  computer, and nothing it reads is stored: it is asked again each time.
- It collects no telemetry and sends no project data anywhere. Paths under your home folder are
  shortened to `~` before anything is displayed.

## Requirements

- Orca 1.4.248 or newer.
- Node.js 20 or newer on the search path (24 recommended), with npm, for installing OrcaCompass.

The plugin asks for one host capability, `workspace:read`, to identify the focused project and
the projects in worker history. It runs a worker process on the Orca host. Orca shows that in
the approval prompt.

## Install

```sh
orca plugin install manomilano/compass-companion
```

Orca reads the repository, lists the access the plugin asks for and prints the command to
re-run with `--approve <fingerprint>`. Nothing is installed before you approve. Until a
release is tagged this installs the default branch, pinned to the exact commit.
`orca plugin update manomilano.compass-companion` moves an installation to a newer one.

## Build it yourself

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
| `npm run art` | Renders the listing icon, cover and screenshots from `art/` into `assets/` (needs Chrome or Edge, and the network once for the Geist font) |
| `npm run integration` | Optional: exercises settings and installation with the real CLI in a throwaway profile (downloads from npm) |

Layout:

```text
orca-plugin.json     manifest (id compass-companion)
src/frame/           the panel: a page of its own (index.html, style.css, the two marks)
src/frame/app.ts     panel state and the actions that change it
src/frame/views/     the masthead, the tabs and each tab's view, as plain view trees
src/frame/dom.ts     draws a view tree into the page and patches it on the next draw
src/worker.ts        worker entry: registers the request handlers
src/worker/          discovery, Skill inventory, the OrcaCompass adapter, operations, redaction
src/shared/          view models and pure logic shared by both sides
src/fixtures/        synthetic test data (never real profiles)
scripts/             build, artwork and integration scripts
art/                 sources of the listing icon, cover and screenshots (HTML, CSS and SVG), with the OrcaCompass mark
art/shots/           captures of the panel that the cover and screenshots place, all with sample data
assets/              the rendered icon, cover and screenshots the manifest points at
docs/coverage.md     which OrcaCompass option maps to which control, command and test
```

### Look

The panel uses Orca’s fonts, theme colors and focus ring. It follows the light and dark
themes and respects reduced motion. Compact tables keep the essential columns in narrow
sidebars. Open a row with Enter or Space, and move between tabs with the arrow keys.
The warm gold accent highlights the selected route.

The mark in the masthead, the listing icon and the cover is the OrcaCompass project's own
one-colour mark, as its site uses it (`mark-on-dark.svg` and `mark-on-light.svg`, copied
unchanged to `src/frame/` and `art/brand/`), used with that project's permission; it stays
the project's and is not relicensed here. The masthead shows the one drawn for the theme in use.

### Conventions

- Conventional Commits, one logical change per commit.
- Tests use temporary profiles and synthetic fixtures. Never commit real configuration, usage
  snapshots, prompts, account identifiers or screenshots of a real profile.
- Commands are fixed argument arrays run through approved executables. Nothing from a
  workspace is ever interpolated into a command line.
- A capability OrcaCompass does not offer is hidden with a short explanation, not emulated.

## Known limits

- **Worker history** comes from Orca's record of its workers and projects, joined with OrcaCompass's own record of the route. OrcaCompass keeps that
  record for about an hour after a worker ends, and only for workers it routed, so older rows
  show the model and effort Orca launched and no agent. Which tier was asked for, and why a route
  won, is not recorded by any OrcaCompass release; the panel does not reconstruct it.
- The history lists the latest 50 workers and reads tasks for up to 8 Runs; a request Orca does
  not return is shown as Unknown. An opened worker shows the first 20,000 characters of its task
  and Orca's id for the session that started it, when Orca records one. **Project** uses the workspace’s registered project or its
  repository ID in Orca’s project list. A missing project or caller stays Unknown. The panel
  never infers a project from the worktree folder.
- **Agent names per Skill copy** come from the Skill installer's inventory, which needs `npx`
  and may contact npm, so they load when you ask for them or start an update.
- **Which copy an agent loads** when the same agent folder has the Skill in both the project and
  the user folder is not verified; the panel says so instead of guessing.
- Settings that OrcaCompass only supports editing by hand are listed in
  [docs/coverage.md](docs/coverage.md) and are left untouched.

## License

[Apache-2.0](LICENSE); see [NOTICE](NOTICE). The OrcaCompass mark is the OrcaCompass project's
and is not covered by that license.
