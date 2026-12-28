# loop-engineering — repo notes

This repo *is* the plugin. Its `.loop/` is a live dogfood run, not fixtures.

- **Editing anything under `commands/`, `skills/`, `agents/`, or this file** →
  read [`.agents/writing-docs.md`](.agents/writing-docs.md) first: context
  pointers, the information hierarchy, the leading-word registry, and the
  pruning passes.
- **The interview method** — design tree, frontier rounds, the two-part
  confidence gate — lives in `skills/interview/SKILL.md`, once. `design` and
  `breakdown` call it and supply only their own scope and seed dimensions.
- **The memory contract** — the index/body split, entry shapes, IDs, budgets,
  the six maintenance outcomes, recall and its `Recall:` accounting — lives in
  `skills/loop-memory/SKILL.md`, once. Commands, hooks and `loop-verifier` point
  at it; a rule restated in two of them is the drift that skill exists to stop.
- **The shipped surface is auto-discovered** from `commands/`, `skills/`,
  `agents/`, and `hooks/hooks.json`. Adding a file ships it, so update the
  "What ships" table in `README.md` in the same change.
- The version lives in `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`
  and is echoed from disk by `scripts/loop-breaker.mjs`; keep both in sync and
  bump them together with a `CHANGELOG.md` entry.
- **Codex entry points** in `codex/skills/` load the shared procedures through
  `codex/runtime.md`. Read `.agents/writing-docs.md` before editing them too.
  `.agents/plugins/marketplace.json` distributes the Codex manifest; its explicit
  empty `commands`, `agents`, and `hooks` arrays prevent discovery of Claude's
  surfaces outside the adapters. The ZIP builder
  ships an allowlist; `scripts/test-codex.mjs` validates the extracted package.
- **Before a release**: eval on source + one installed-agent smoke on one fixture.
  The eval is `evals/_tools/suite.sh <new dir>` on the final source, every case
  at its expected verdict in 3 of 3 runs (about 13 USD); no script tests agent
  prompt text. The smoke is the installed plugin's `loop-verifier` on
  `fixtures/sibling-sites/stage.sh half`, which it has to REJECT, before the
  release is announced: it shows that the copy users get is the one evaluated.
