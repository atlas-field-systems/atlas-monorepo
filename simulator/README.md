# Atlas Simulator

Run Atlas against the built Interface, Core, Gateway and the IP Fieldlink in real time. Simulator and [Playground](../playground/README.md) share the [device driver](../packages/atlas-simulation/asset.ts), [launcher and network controls](../packages/atlas-simulation/field.ts). Standalone [Scout](../gateway/README.md#prepare-a-rover) ships in the Gateway build.

## Run locally

Use Linux with Node 26, Chrome, OpenSSL and iproute2. The runner uses unprivileged user and network namespaces. From the repository root, install and build once per checkout.

```sh
npm ci --prefix protocol && npm ci && npm ci --prefix interface
npm run build:integration
npm run simulator:fixed
npm run simulator -- --seconds 300
npm run simulator -- --endurance --seconds 3600
```

Run one [fixed scenario](../test/integration/README.md#scenarios) or reproduce the choices for one random case.

```sh
bash .agents/skills/verify-atlas/run.sh test/integration/recovery.test.js '^Scout moves'
npm run simulator -- --seed 2
```

Each fixed case starts a fresh field. Each random case varies the target Asset, operator, command, outcome, reports and link conditions. Endurance keeps one Run active and repeats outages. The budget starts after the build and reserves time to recover, collect evidence and stop the field.

## Investigate a failure

Each attempt prints its own directory under `simulator/dist` or `ATLAS_EVIDENCE`. For CI, unpack the evidence artifact into `evidence/` at the repository root. Read `result.json` for the revision, expected and actual result and replay command. Build that revision and run the printed command. Randomized and endurance plans preserve the time available when the scenario started.

```sh
npm run simulator -- --replay evidence/attempt-EXAMPLE/plan.json
```

A fixed plan selects the same test by name. Random and endurance plans save each choice before dispatch and resolve the operator, Asset and Task IDs again on the new Run. Timing can differ. Replays always write a new attempt.

- `timeline.jsonl` keeps capture order and source timestamps for controls, operator messages, Asset state, wire traffic, Gateway logs, Core diagnostics, observations and checks. Match work by Run, Asset and Task. Use report IDs to follow delivery.
- `core.json` contains Core's diagnostics. Browser runs include a screenshot of each open page. The Scout recovery case also saves the lost-contact view.
- Healthy delivery times are measurements. No performance threshold has been set.

## Automation

[PR checks](../.github/workflows/checks.yml) keep the five fixed job names. Randomized testing and outstanding plan replay run in parallel with them. Make **Simulator revision** required in the repository rules. It reads all job attempts for the revision independently of artifact uploads. A retry cannot clear a failure. New commits collect distinct failed plans from previous revisions of the PR. If a plan index is missing, the collector also looks for failures in the evidence archive. The gate requires a recorded pass for each outstanding plan. A renamed or missing test cannot count as a successful replay.

At 5 a.m. Eastern, a [timer](ci/atlas-overnight.timer) on the T3 machine starts [Overnight](../.github/workflows/overnight.yml) on `main`. GitHub runs two one-hour jobs. At 8 a.m. Eastern, a [scheduled T3 Code task](docs/architecture.md#overnight-and-morning-handoff) checks the result and pins a thread if the run failed or could not be verified.

For the latest completed night's report, run `node simulator/ci/handoff.js --request` with `unzip` and read access to Actions through the GitHub CLI.

### Install the overnight timer

Use one always-on machine with a lingering systemd user session and `gh` authenticated with Actions write access to Atlas. Run from the repository root.

```sh
install -Dm644 -t ~/.config/systemd/user simulator/ci/atlas-overnight.{service,timer}
systemctl --user daemon-reload
systemctl --user enable --now atlas-overnight.timer
systemctl --user list-timers atlas-overnight.timer
```

Check the last dispatch with `journalctl --user -u atlas-overnight.service`.

[Requirements](docs/simulator.md) · [Architecture](docs/architecture.md)
