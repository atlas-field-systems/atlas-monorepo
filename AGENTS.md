# Atlas

Start with `core/docs/principles.md`, `core/docs/build.md` and `core/docs/systems.md`. Use [Atlas Protocol](protocol/README.md) for shared Asset meanings and the [Atlas API](core/docs/api.md) for Core connections. Follow the root README to the relevant component blueprints.

Work in a separate worktree of this repository for implementation. Keep application internals private to their folders. Use the shared client in `packages/atlas-client/` for Core connections. Check all affected components when changing the API.

Open or merge a pull request only when the owner asks.

## Agent skills

### Issue tracker

Specs and tickets are GitHub Issues in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

The default label names (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. See `docs/agents/domain.md`.
