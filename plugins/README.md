# Quirky's own plugins

Who owns what, what a plugin may import and how CI checks it. To write a plugin, start with the
[author guide](../docs/readme/plugin-development.md).

## Who owns what

| Plugin               | Owns                                                                                                                           | Private store    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| `quirky.issues`      | Issues, projects and issue workflows, including approving and starting work                                                    | `records.db`     |
| `quirky.pipelines`   | Pipeline definitions, runs, gates and run history                                                                              | `pipelines.db`   |
| `quirky.workstreams` | Workstreams, worker sessions, work scopes and owner decisions                                                                  | `workstreams.db` |
| `quirky.ownership`   | Ownership maps, recorded consultations and the lookup                                                                          | `ownership.db`   |
| `quirky.evaluations` | Observed runs and loops, delivery outcomes, evaluation cases, reviewer comparisons, experiments, searches and proposed changes | `evaluations.db` |
| Chat view plugins    | Their own chat view                                                                                                            | None             |

`contributes.provides` in each `quirky-plugin.json` lists the published requests, their versions and
who may send them. The stores are listed in
[`plugin-private-access.mjs`](../config/scripts/plugin-private-access.mjs).

For behavior that Issues, Pipelines and Workstreams share, ask the
[ownership lookup](../docs/reference/ownership-lookup.md).

## What you can't import or read

- Another plugin's source, even its types, or Quirky's own source. Use `@quirky/plugin-sdk` and
  versioned requests.
- A plugin's source from the desktop, CLI, phone or an example plugin.
- Another plugin's store. Ask its owner with `requests.send`.

Tests outside `plugins/` may do both, because they set up and inspect real plugins.

If there's no other way, add `{ file, plugin, reason, until }` to `PLUGIN_ACCESS_EXCEPTIONS`. It covers
one file and one plugin (`host` for Quirky's own source). The check fails once the file stops needing it,
so the entry has to go then.

A plugin that keeps records (`profile:own`) must name its store in `PLUGIN_STORES`.

## What a request must keep

- A published version keeps its request and answer. Publish changes as a new version, and keep the old
  one while a caller asks for it.
- A caller that prefers a new version falls back only when the answer is `incompatible`.
- `not_enabled`, `incompatible`, `scope_denied` and `unavailable` mean unknown. They're never an empty
  or passing result.
- Every published request has a packed caller, or a reason in `UNCALLED_ROUTES`
  ([`contract-routes.ts`](../tests/e2e/packed-contracts/contract-routes.ts)). An entry fails once its
  route gains a caller or goes away.

## Checks

Both run in [the plugin kit job](../.github/workflows/plugin-kit.yml), which writes their time to the run
summary and keeps the results in the `standalone-plugin-kit` artifact.

| Check                                                                                  | Command                                                                 |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Imports and private stores                                                             | `node config/scripts/check-workflow-extraction.mjs`                     |
| [Packed plugins](../tests/e2e/packed-contracts/packed-contracts.unit.test.ts) together | In CI only. It packs each plugin alone, then runs them on one real host |

To prove another path from its command to its last request, add an entry to
[`caller-workflows.ts`](../tests/e2e/packed-contracts/caller-workflows.ts). The reviewed issue workflow
(FAB-172) isn't there yet.

These checks see imports, names and versions, and the answers those paths use. They don't notice a second
implementation of the same behavior. A reviewer still has to.
