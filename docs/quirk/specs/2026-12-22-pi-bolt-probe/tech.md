# Tech spec: pi-bolt probe

Implements [logic.md](logic.md). The probe is plain Node ESM with no new dependencies.

## Files

All under `config/scripts/pi-bolt-probe/`:

| File                             | Owns                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `run-pi-bolt-probe.mjs`          | The command: finds `pi-bolt`, runs every check, prints the summary, saves results, sets the exit code    |
| `probe-run.mjs`                  | Temporary workspace, running a list of checks, turning thrown errors into results                        |
| `pi-bolt-rpc.mjs`                | Starting `pi-bolt --mode rpc`, matching responses to requests, waiting for events, stopping it           |
| `standin-model.mjs`              | The local Anthropic-style server: scripted replies in, recorded requests out                             |
| `probe-extension.mjs`            | The test extension, controlled by a JSON file named in `PROBE_CONFIG`, logging JSON lines to `PROBE_LOG` |
| `probe-results.mjs`              | The result shape, the summary text and the results file                                                  |
| `local-checks.mjs`               | The eight checks that use the stand-in                                                                   |
| `claude-checks.mjs`              | The three checks that use Claude                                                                         |
| `results/<pi-bolt version>.json` | Committed results                                                                                        |

`package.json` gets one script: `"probe:pi-bolt": "node config/scripts/pi-bolt-probe/run-pi-bolt-probe.mjs"`.

## Contracts

```js
// a check
{ id: 'save-before-edit', title: 'Save before edit', model: 'none' | 'stand-in' | 'claude', run: async (context) => Outcome }

// Outcome
{ status: 'works' }
{ status: 'does-not-work', expected: string, actual: string }
{ status: 'could-not-check', reason: string }

// results file
{ formatVersion: 1, piBoltVersion: '1.6.0', piVersion: '1.10.0', checks: [{ id, title, model, ...Outcome }] }
```

- `context` is `{ command, workspace, startPiBolt(options), startStandin(script) }`. Each check gets a fresh workspace, and everything it starts is stopped when it ends, even when it throws.
- `CouldNotCheckError(reason)` thrown by a check becomes `could-not-check`. Any other error becomes `does-not-work` with the error message as `actual`.
- Every check has a time limit: 30 seconds for local checks and 180 for Claude checks. Passing it is `does-not-work` for a local check and `could-not-check` for a Claude check.
- Check ids, in order: `versions`, `extension-loading`, `save-before-edit`, `block-edit`, `broken-extension`, `trim-output`, `branch-back`, `close-and-reopen`, `change-request`, `claude-5-6-model`, `context-clearing`, `signed-compaction`.
- Exit codes: 0 when all 12 work, 1 otherwise, 2 when `pi-bolt` is missing or its version can't be read. Exit 2 writes no results file.
- `expected`, `actual` and `reason` are written by the check, never copied from model output, and never include paths, account details or tokens. `probe-results.mjs` also refuses to save a value that contains the home directory, the user name, an email address or a token-like string. The results file has no date, so an unchanged run leaves no diff.

## How pi-bolt is started

- Always: `--mode rpc --no-extensions --no-skills --no-prompt-templates --no-context-files --extension <absolute path> --session-dir <workspace>/sessions`, with the project folder as the working directory.
- Local checks set `PI_CODING_AGENT_DIR` to a folder in the workspace whose `models.json` defines the `standin` provider with `api: "anthropic-messages"`. They also set `PI_OFFLINE=1` and drop provider keys from the environment, so they can't reach a real model.
- Claude checks leave `PI_CODING_AGENT_DIR` alone, so `pi-bolt` uses its normal sign-in. The probe never opens `auth.json`, and the extension never reads or logs credentials or request headers.
- `pi-bolt` runs as a process group, and stopping it stops its children.

A trial on 1.6.0 confirmed this setup. A scripted reply with two edits to one file and one write completed over RPC, the extension saw exact contents before and after each, and an added beta reached the stand-in in the `anthropic-beta` header.

## Checks that need care

- **`extension-loading`:** put a file with the extension's name in the project folder and in its `.pi/extensions`. The check fails if either one runs.
- **`save-before-edit`:** cover an existing file, a new file, an overwrite and two edits to one file in a single assistant message. Compare each saved version with the exact bytes, not with trimmed text. Pi's docs say edits in one message may run together, so also repeat the batch 20 times. Check the copy taken after each edit the same way, because Undo needs both versions.
- **`broken-extension`:** an error thrown in `tool_call` must leave the file untouched. An error thrown in `before_provider_request` must still let the request reach the stand-in. The check works when both are true.
- **`branch-back`:** a registered command calls `ctx.navigateTree`. Then send a new prompt and check that the stand-in's next request leaves out the abandoned messages.
- **`close-and-reopen`:** branch, stop `pi-bolt`, start it again on the same session file, send a prompt and check the request holds the branched history only.
- **`context-clearing`:** through `before_provider_request`, add the `context-management-2025-06-27` beta and a `clear_tool_uses_20250919` edit with a low trigger. It works when Claude accepts the request and reports that the edit was applied.
- **`signed-compaction`:** use only requests `pi-bolt` itself sends, changed through `before_provider_request`. Follow Anthropic's on-demand compaction docs, set mismatch handling to `"error"`, and check that no input was transformed. An extension may carry the signed block between those requests, because a Quirky extension could do the same. If that isn't possible, the outcome is `does-not-work`.
- **Claude checks in general:** a missing sign-in, a plan limit, an overloaded service or a network failure is `could-not-check`. Only a rejection of the option itself is `does-not-work`. Use Sonnet 5.6 with short prompts to keep plan use low.

## Tests

`config/scripts/pi-bolt-probe/probe-run.test.mjs` and `probe-results.test.mjs` cover the runner, exit codes, the save guard and version parsing with a fake `pi-bolt`. They don't need the real program, so they run in CI. The checks themselves are verified by running the probe on this Mac.

## Tasks

1. **T1, the runner:** every file except the two check files, plus the `versions` and `extension-loading` checks in `local-checks.mjs`, an empty list in `claude-checks.mjs`, and the tests.
2. **T2, local checks:** the other seven in `local-checks.mjs`. Depends on T1.
3. **T3, Claude checks:** `claude-checks.mjs`. Depends on T1.
4. **Results:** a full run by the orchestrator, then commit `results/1.6.0.json`.

T2 and T3 may each extend `probe-extension.mjs` only through their own files: `probe-extension.mjs` loads `local-hooks.mjs` and `claude-hooks.mjs`, which T1 creates empty.

## Compatibility report

FAB-39 turned the results file into a report Quirky can act on. This section replaces the contracts above where they differ.

- **Files:** a run writes `results/<pi-bolt version>-<platform>.json` with `formatVersion: 2`. `results/1.6.0.json` is the first format, recorded on a Mac with live Claude checks. It never changes and stays the regression baseline.
- **Contract:** `src/shared/pi-bolt-harness-compatibility.ts` holds the check ids, the module map and the schema that main-process code validates a report with. The schema refuses a report whose modules don't follow from its checks, so an outdated report has to be recorded again.
- **Fields:** the Pi-Bolt and Pi versions, the platform, a SHA-256 of the test extension and everything it imports, a result per check, and each module with whatever stands in its way.

| Status            | Meaning                                 | Makes a run fail |
| ----------------- | --------------------------------------- | ---------------- |
| `works`           | The check passed                        | No               |
| `does-not-work`   | The build has the feature and it failed | Yes              |
| `unsupported`     | The build doesn't have the feature      | No               |
| `skipped`         | Nobody asked for the check              | No               |
| `could-not-check` | The check reached no verdict            | Yes              |

A hook counts as unsupported only when it never ran and the guide shipped with that build (`docs/extensions.md`) doesn't name it. If the guide names it, the check failed. Without a guide, the check couldn't decide.

### Options

| Option                   | Effect                                                                       |
| ------------------------ | ---------------------------------------------------------------------------- |
| `--claude`               | Also runs the paid Claude checks                                             |
| `--pi-bolt <file>`       | Tests this program instead of the one on `PATH`                              |
| `--results-dir <folder>` | Saves the report there                                                       |
| `--expect`               | Succeeds when the run matches the committed results, known failures included |

### Modules

`chat` needs only a chat with no extension loaded. `managed-extension` needs the extension to load and a hook the build lacks to be harmless. Each other module lists the hooks it uses in `PI_BOLT_HARNESS_MODULES`.

A lost hook turns off every module that uses it, any module that requires one of those, and nothing else. Most hooks serve one module, but `tool_call` serves `tool-trace`, `edit-undo` and `tool-guard`, `tool_result` serves `edit-undo` and `output-trimming`, and `before_provider_request` serves `request-options`, which the signed compaction workaround and context clearing both require.

A check therefore also throws an error in the hooks it relies on and needs the chat to go on. An error in `tool_call` blocks the call on purpose, so `broken-extension` tests that one. It used to break `before_provider_request` too, which now belongs to `change-request`.

`run-hook-isolation.mjs <program>` proves this on a real build. For each hook it runs the local checks twice, once as if the build lacked the hook and once as if an error in it ended `pi-bolt`. It fails when another module is lost, when a dependent one isn't, or when a missing hook isn't recorded as `unsupported`. It leaves out the paid checks, so it can't show what `claude-context-clearing` loses without `provider_stream_event`. It takes about a minute.

Compaction has three separate entries:

- `native-compaction` is Pi's own summary, tested with no extension loaded.
- `native-signed-compaction` is the binary handling a signed summary by itself.
- `extension-signed-compaction` is the workaround, in which the extension carries the signed block. It stays off until the paid check has run too.

### CI

`.github/workflows/pi-bolt-compatibility.yml` runs the local checks on the releases in `pinned-releases.json`, after checking each signature and checksum, and compares them with the committed results. It then runs `run-hook-isolation.mjs` on each. After a change to the test extension or a check, run the workflow, download its reports and commit them. The committed reports cover `linux-x64` only, so none yet describes a platform Quirky runs on. To add macOS results, dispatch the workflow with `darwin-arm64` once it is on the default branch: that run fails until its reports are committed.
