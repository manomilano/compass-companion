# Coverage

Which OrcaCompass function and configuration option the panel covers, how, and where it is
tested. Checked against OrcaCompass 0.3.3. The panel asks the installed CLI what it supports
(from its `--help`) and hides what a release does not offer, with a short explanation.

Legend for **Panel**: *edit* = can be changed and saved, *read* = shown only, *copy* = the panel
shows a command to run yourself, *none* = not in the panel and left untouched.

## CLI functions

| Function | Panel | Command the plugin runs | Needs | Tests |
| --- | --- | --- | --- | --- |
| Find the CLI, its version and conflicts | read (Setup) | search path scan, `orcacompass --version` | any | `src/worker/discover.test.ts`, `src/worker/state.test.ts` |
| Skill copies by scope, version and state | read (Setup) | filesystem scan of agent folders, compared with the Skill bundled in the CLI | any | `src/worker/skills.test.ts` |
| Agents that use each copy | read (Setup, on request) | `npx -y skills@1 list [--global] --json` | npx | `src/worker/skills.test.ts`, `src/worker/state.test.ts` |
| Check for a newer release | action (top bar or Setup › Is OrcaCompass installed correctly?) | `orcacompass update --check --json` | `update --check` | `src/worker/compass.test.ts`, `src/panel.test.ts` |
| Install or update the CLI | confirmed action (top bar or Setup) | `npm install -g orcacompass@<version>` | npm | `src/worker/ops.test.ts`, `scripts/integration.mjs` |
| Install, update or repair a Skill | confirmed action (top bar or Setup) | `orcacompass install --skill-only [--global] --yes --agent <id>` | `--skill-only` | `src/worker/ops.test.ts`, `scripts/integration.mjs` |
| Agents and their usage windows | read (Agents) | `orcacompass status --json` | `status --json` | `src/worker/model.test.ts`, `src/panel.test.ts` |
| Agent priority | read (Agents) | `orcacompass route --tier daily --dry-run --json` when status lacks ordered buckets | `--dry-run`, otherwise status order | `src/worker/model.test.ts`, `src/worker/compass.test.ts`, `src/panel.test.ts` |
| Read settings | read (Setup) | `orcacompass setup --json`, `update-mode --json`, `no-quota --json` | `setup --json` | `src/worker/compass.test.ts` |
| Preview a settings change | action (Setup › Preview effect) | `orcacompass setup --preview --stdin --json` | `setup --preview` | `src/worker/compass.test.ts`, `scripts/integration.mjs` |
| Save settings | confirmed action (Setup) | `orcacompass setup --apply --stdin --json`, `update-mode <notify\|off> --json`, `no-quota <on\|off> --json` | `setup --apply` | `src/worker/compass.test.ts`, `src/panel.test.ts`, `scripts/integration.mjs` |
| Models this computer can route to, ranked per axis | read (Models, with a search) | `orcacompass ranking --axis <coding\|agentic\|reasoning> --json` | `ranking [--axis` | `src/worker/model.test.ts`, `src/worker/compass.test.ts`, `src/panel.test.ts` |
| Simulate a route request: the rating an orchestrator sends, and the answer | action (Models › Simulate a route request) | `orcacompass route --need coding=…,agentic=…,reasoning=… [--demand <d>] --dry-run --json` | `route --need`, `--dry-run` | `src/worker/compass.test.ts`, `src/panel.test.ts` |
| Routes held now and ended in the last hour | read (Workers, joined by worker id) | from `status --json` | `status --json` | `src/worker/model.test.ts`, `src/worker/orca.test.ts` |
| Worker history: the request and where it came from | read (Workers) | `orca orchestration worker-list --limit 40 --full --json`, `task-list --run <id> --full --json` | Orca's command line | `src/worker/orca.test.ts`, `src/worker.test.ts`, `src/panel.test.ts` |
| How each worker stands, in words, with a filter by result | read (Workers) | the worker state in `worker-list`, else the route state in `status --json` | Orca's command line | `src/panel.test.ts` |
| Project in From | read (Workers) | host `workspace.list` and `project.list` when available | `workspace:read` | `src/worker/workspace.test.ts`, `src/worker/orca.test.ts`, `src/panel.test.ts` |
| What a worker ran with, its whole task and the session that started it | action (Workers, select a row) | `orca orchestration worker-show --dispatch <id> --json`, `task-list --run <id> --full --json`, `dispatch-show --task <id> --full --json` | Orca's command line | `src/worker/orca.test.ts`, `src/panel.test.ts` |
| The tier asked for, reasons and statistics of past routes | none: not recorded by any release | — | upstream change | `src/panel.test.ts` (says "No OrcaCompass route on record") |
| A live route (launching a worker) | none, by design | — | — | `src/worker/compass.test.ts` (never built) |
| Unattended CLI updates | copy | `orcacompass auto-update enable` (shown, never run) | — | `src/panel.test.ts` |
| `refresh`, `verify`, `explain`, `rejected` clean-up | none | — | — | — |

### Reading status and history

On 0.3.3 the Daily dry run reports the full order in top-level `buckets`. Its
`quota.buckets` describes the chosen agent only. Each agent's first appearance sets its
position. Other usable agents follow in status order, then unavailable agents. The panel
computes no scores. Status, rankings and previews use cached or bundled evidence with fetch disabled
in the CLI child. The release check is separate and asks first if checks are disabled.

Every 30 seconds the panel checks whether five minutes have elapsed since the last status
read. Only a visible Agents tab can refresh
automatically, and any pending request defers the read. A visible Workers tab reads its list
again at the next check once it is 20 seconds old while a worker is in progress, and five
minutes old otherwise; the status is read with it only when its own five minutes have
elapsed. The model ranking is read when opened or on Refresh. Workers uses the registered
workspace project or matches its project ID or the repository ID in Orca's worktree ID
against the project list. Older hosts without `project.list` can still report a workspace's
project. No folder name is used to fill in a missing project.

## Configuration options

| Option | Default | Panel | Control | Saved with | Tests |
| --- | --- | --- | --- | --- | --- |
| `allowAgents`, `denyAgents` | all agents | edit | one switch per agent; Reset clears both lists | `setup --apply` (`agents.enable`, `agents.disable`, `agents.reset`) | `src/shared/settings.test.ts` |
| `pins` | none | edit | favorite model per tier, from the routes `setup --preview` lists; an agent with no model named is shown while set, not offered | `setup --apply` (`pins`) | `src/shared/settings.test.ts` |
| `preferRiskLimit` | 90 | edit | slider in tier preferences | `setup --apply` (`preferRiskLimit`) | `src/shared/settings.test.ts` |
| `banModels` | none | edit | checkbox per family, plus a list of the models from `ranking` and the tier options to pick a single one | `setup --apply` (`banModels.add`, `banModels.remove`) | `src/shared/settings.test.ts`, `src/panel.test.ts` |
| `allowNoQuotaAgents` | off | edit, with a billing warning that must be accepted | switch under Use accounts with unknown usage? | `no-quota on\|off` | `src/shared/settings.test.ts`, `src/panel.test.ts` |
| `update.mode` | `notify` | edit between `notify` and `off`; `auto` is shown when set, can be turned off, and is never turned on here | switches under Check for new releases? | `update-mode notify\|off` | `src/worker/compass.test.ts` |
| `riskThresholds.cautionPercent`, `.highPercent` | 85, 90 | read (Agents › More) | — | by hand | `src/worker/model.test.ts` |
| `lastResortAgents` | `["opencode"]` | none | — | by hand | — |
| `tierOverrides` | `{}` | none | — | by hand | — |
| `excludeNoZdr`, `cursorAuto` | `false`, `true` | none | — | by hand | — |
| `usageStaleMinutes` | 30 | none | — | by hand | — |
| `reservations.*` | see OrcaCompass docs | none | — | by hand | — |
| `defaultEffort`, `effortPolicy` | see OrcaCompass docs | none | — | by hand | — |
| `costBands`, `evidenceTtlHours`, `placementsTtlHours`, `rejectionTtlHours` | see OrcaCompass docs | none | — | by hand | — |
| `update.checkIntervalHours`, `update.minReleaseAgeHours` | 24, 72 | none | — | by hand | — |

Options marked *by hand* have no OrcaCompass command that writes them. The panel does not edit
the config file itself, so it leaves them exactly as they are; the integration run checks that
an unfamiliar key survives a save.

## Verification scenarios

| Scenario | Expected | Where it is exercised |
| --- | --- | --- |
| Status refresh | Five-minute interval, visible active tab and no pending requests | `src/panel.test.ts` |
| Installation summary | Missing Node.js, empty, current, outdated CLI or project Skill, conflict and remote | `src/panel.test.ts` |
| Header controls | Ask before an exception, show stale components and confirm a plan before running it | `src/panel.test.ts`, `src/worker.test.ts` |
| Settings changed outside the panel | Picked up with no button pressed while the panel is in view; an edit in progress is kept and cannot be saved over the newer file | `src/panel.test.ts`, `src/worker/compass.test.ts` |
| Out-of-sync Skill copy | Raise a copy no update reaches in the header and on Setup, with a request to hand to a coding agent; never call it unused or offer to delete it | `src/panel.test.ts` |
| Clean profile | Prerequisites explained; a confirmed first install completes | `src/panel.test.ts`, `scripts/integration.mjs` |
| Stale project Skill beside a current global one | Only the project Skill changes | `src/worker/ops.test.ts`, `scripts/integration.mjs` |
| Conflicting CLI paths | The conflict is shown, nothing is guessed | `src/worker/discover.test.ts`, `src/worker/state.test.ts` |
| Offline, checks disabled or cancelled | No unexpected network call or change | `src/worker/state.test.ts`, `src/worker/compass.test.ts`, `src/worker/ops.test.ts` |
| Two agents, one fails | A result per agent and a retry of only the failed one | `src/worker/ops.test.ts`, `src/panel.test.ts` |
| Settings changed outside the panel | Save refused, nothing overwritten | `src/worker/compass.test.ts`, `scripts/integration.mjs` |
| Repeated route preview | No launch and no reservation | `src/worker/compass.test.ts`, `scripts/integration.mjs` |
| Workspace switch during a refresh | The old project's answer is dropped | `src/panel.test.ts` |
| Remote workspace | No local command; a command to copy instead | `src/worker/workspace.test.ts`, `src/worker/ops.test.ts` |
| Delivery audit | Only allowlisted runtime files in the build | `scripts/package.mjs` |
