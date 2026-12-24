# Tech spec: pi-bolt probe

Implements [logic.md](logic.md). The probe is plain Node ESM with no new dependencies.

## Files

All under `config/scripts/pi-bolt-probe/`:

| File | Owns |
|---|---|
| `run-pi-bolt-probe.mjs` | The command: finds `pi-bolt`, runs every check, prints the summary, saves results, sets the exit code |
| `probe-run.mjs` | Temporary workspace, running a list of checks, turning thrown errors into results |
| `pi-bolt-rpc.mjs` | Starting `pi-bolt --mode rpc`, matching responses to requests, waiting for events, stopping it |
| `standin-model.mjs` | The local Anthropic-style server: scripted replies in, recorded requests out |
| `probe-extension.mjs` | The test extension, controlled by a JSON file named in `PROBE_CONFIG`, logging JSON lines to `PROBE_LOG` |
| `probe-results.mjs` | The result shape, the summary text and the results file |
| `local-checks.mjs` | The eight checks that use the stand-in |
| `claude-checks.mjs` | The three checks that use Claude |
| `results/<pi-bolt version>.json` | Committed results |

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
