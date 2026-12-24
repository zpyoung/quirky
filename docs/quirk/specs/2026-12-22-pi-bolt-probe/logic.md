# Find out what pi-bolt can do before Quirky relies on it

Three planned features depend on behavior in `pi-bolt` that we have only read about in its source: one-click Undo, pins and smart history. This spec describes a script that tests that behavior on the real program and records the results. It covers the capability probe in the Pi harness architecture document (`docs/architecture/pi-harness.md`, Track B, first row).

## Conceptual model

The probe is one script in the repo that you run by hand after installing or updating `pi-bolt`. It starts the real, unmodified program in a temporary project folder with a small test extension, then works through a fixed list of checks.

- **Local checks** connect `pi-bolt` to a stand-in model on your Mac. The stand-in always asks for the same edits and commands, and it records the exact requests it receives.
- **Claude checks** use your Claude subscription sign-in, with a short chat for each question the stand-in can't answer.

## Data flow

The script starts `pi-bolt` with your own extensions and Pi's built-in ones turned off, and only the test extension loaded. For a local check, `pi-bolt` talks to the stand-in, and the script compares what the extension saw, what reached the stand-in and what is on disk. For a Claude check, `pi-bolt` talks to Claude as it normally would.

Each result goes to a terminal summary and to a results file in the repo. The temporary folder is removed at the end.

## Checks

| Check             | What has to be true                                                                                                              | Needed by           | Model    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------- |
| Versions          | Reports both the Pi-Bolt and the embedded Pi version                                                                             | Everything          | None     |
| Extension loading | The test extension loads from its full path, and a file with the same name in the project does not                               | Pins, Undo          | Stand-in |
| Save before edit  | The exact file contents are saved before each `edit` and `write`, including new files and two edits to one file in the same turn | One-click Undo      | Stand-in |
| Block an edit     | The extension can stop an edit, and the file stays untouched                                                                     | Undo                | Stand-in |
| Broken extension  | An error before an edit stops the edit. An error before a request doesn't stop the request                                       | Undo, smart history | Stand-in |
| Trim output       | The model receives the shortened output, not the original                                                                        | Smart history       | Stand-in |
| Branch back       | The chat returns to an earlier point, and files stay as they are                                                                 | Smart history       | Stand-in |
| Close and reopen  | A chat that branched continues from the right point                                                                              | CI wait             | Stand-in |
| Change a request  | Added options arrive in the request exactly as set                                                                               | Smart history       | Stand-in |
| Claude 5.6 model  | An Opus or Sonnet 5.6 model is listed and completes one edit                                                                     | Daily use           | Claude   |
| Context clearing  | Claude accepts the option on your sign-in                                                                                        | Smart history       | Claude   |
| Signed compaction | Kept thinking survives, with Claude set to report a mismatch as an error                                                         | Smart history       | Claude   |

## Key decisions and rationale

**A stand-in model answers most checks.** It asks for the same edit every time, so a failure points at `pi-bolt` and not at the model's choices. It also shows the exact request `pi-bolt` sends and makes error cases easy to force. The cost is a small server we have to maintain.

**The script never reads or copies your sign-in.** `pi-bolt` uses it as it normally would. If a Claude feature can't be reached through `pi-bolt`'s own requests, the check reports "doesn't work", and the script doesn't call Claude directly. Signed compaction may end this way, because we found no support for it in Pi-Bolt's source.

**Claude checks run every time.** Every report is complete, but each run uses some of your Claude plan and needs a working sign-in.

**The Claude checks use your subscription.** That is the sign-in you use every day. Anthropic's [legal page](https://code.claude.com/docs/en/legal-and-compliance) says plan sign-in is meant for its own apps, and its rules for other apps have changed several times this year. The Claude checks could stop working for reasons unrelated to `pi-bolt`.

**The results decide what gets built:**

| If this doesn't work                  | Then                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------- |
| Save before edit                      | Undo ships as the turn preview only                                                           |
| Extension loading                     | One-click Undo and pins wait, and we rethink how Quirky adds code to Pi                       |
| Branch back, or close and reopen      | Smart history drops branching and starts a fresh chat instead                                 |
| Context clearing or signed compaction | Those options stay off for your sign-in, and long chats use Pi's own summary or a fresh start |

## Behavior and scenarios

1. **SC-1: Everything works**
   - **Given** `pi-bolt` 1.6.0 is installed and signed in to Claude, **when** you run the script, **then** every check runs, the terminal lists each result, the results file for 1.6.0 is saved, and the command reports success.
   - **Data before:** **Results for 1.6.0**: none
   - **Walkthrough:**
     1. You run the script.
     2. The script runs the 12 checks against `pi-bolt` 1.6.0, which embeds Pi 1.10.0.
     3. The terminal lists 12 results.
   - **Data after:** **Results for 1.6.0**: ✓ 12 work
2. **SC-2: One check doesn't work**
   - **Given** a behavior is missing or different, **when** its check runs, **then** the result says what was expected and what happened, the remaining checks still run, and the command reports failure.
   - **Data before:** **Results for 1.6.0**: none
   - **Walkthrough:**
     1. The script asks `pi-bolt` to branch back to an earlier point.
     2. The chat stays where it was.*
     3. The script records the result and runs the next check.
   - **Data after:** **Results for 1.6.0**: ✓ 11 work; ✗ Branch back doesn't work, expected the earlier point, stayed at the latest message*
3. **SC-3: Claude can't be reached**
   - **Given** you aren't signed in, your plan limit is used up or the network is down, **when** the Claude checks run, **then** each affected check says "couldn't check" with the reason. This counts as neither a pass nor a failure of `pi-bolt`, the local results are kept, and the command doesn't report success.
   - **Data before:** **Claude sign-in**: none
   - **Walkthrough:**
     1. The nine local checks finish.
     2. `pi-bolt` reports that no Claude sign-in is available.
     3. The script marks the three Claude checks and saves the results.
   - **Data after:** **Results for 1.6.0**: ✓ 9 work; 3 couldn't be checked, not signed in to Claude
4. **SC-4: pi-bolt is missing**
   - **Given** `pi-bolt` isn't installed, **when** you run the script, **then** it stops before any check, says how to install it, and writes no results file. It never installs anything.
5. **SC-5: Run again on the same version**
   - **Given** results for this version exist, **when** you run the script, **then** the new results replace them, so Git shows what changed.
6. **SC-6: Run after an update**
   - **Given** results for an older version exist, **when** you run the script on a newer one, **then** a separate results file is added and the older one stays.
   - **Data before:** **Results for 1.6.0**: 12 work
   - **Walkthrough:**
     1. You update `pi-bolt` to 1.7.0* and run the script.
     2. The script reads the new version and runs every check.
   - **Data after:** **Results for 1.6.0**: ✓ unchanged; **Results for 1.7.0**: ✓ added
7. **SC-7: The results are safe to commit**
   - **Given** any run, **when** the results file is saved, **then** it contains no sign-in details, account information, personal paths or text from Claude's replies.

## Scope and non-goals

The probe tests `pi-bolt` on this Mac. It leaves out:

- **Changes to Quirky.** The app doesn't read the results or turn features on and off.
- **CI runs.** The Claude checks need your sign-in.
- **The sandbox and credential test.** That is a separate experiment.
- **Long-term quality.** Whether fresh chats get stuck on CI failures can only be learned in daily use.
- **Installing or signing in to `pi-bolt`.** You do both before the first run.

## Decisions Locked

- **Scope:** free and paid checks together
- **Lifetime:** a script in the repo, run by hand
- **Version tested first:** Pi-Bolt 1.6.0
- **Sign-in for Claude checks:** Claude subscription
- **Checks that use your plan:** always run
- **What a run leaves:** a terminal summary and a results file per version
- **Approach:** a local stand-in for most checks, Claude for the rest
- **If saving before an edit doesn't work:** Undo ships as the turn preview only

## Industry Insights

These come from public docs and Pi-Bolt's source. Nothing has been tested on the real program yet.

- [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) 1.6.0 embeds Pi 1.10.0, and Homebrew still installs 1.5.0.
- According to the source, an extension can run code before an edit and block it. An error in the hook that runs before a request is ignored, and the request still goes out.
- [Context clearing](https://platform.claude.com/docs/en/build-with-claude/context-editing) needs the `context-management-2025-06-27` beta, which the architecture document leaves out.
- [Signed compaction](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand) is a separate request whose result has to be sent back in later requests.
- [Mismatch reporting](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks) has its own beta. Pi-Bolt already sets a different behavior for some models, so the check has to override it.
- Opus 5.6 and Sonnet 5.6 arrived in [Pi 1.11.0](https://github.com/earendil-works/pi/releases/tag/v1.11.0). Pi-Bolt also reads a remote model list that includes them, so the custom model entry the architecture document asks for may not be needed.

## Deferred Ideas

- A check inside Quirky that turns off features the installed `pi-bolt` doesn't support
- Comparing a Console API key with the subscription sign-in
- Correcting the architecture document once the results are in
- `[tech-spec]` Where the script and results files live, and how the stand-in server is built

## Glossary

- **Pi-Bolt:** a compiled build of the Pi coding agent. Its command is `pi-bolt`.
- **Extension:** code Pi loads that can watch or change what the agent does.
- **Stand-in model:** a small local server that answers `pi-bolt` in place of a real model.
- **Context clearing:** a Claude option that removes old tool results from a long chat.
- **Signed compaction:** a Claude feature that shortens a long chat into a signed summary.
- **Kept thinking:** Claude's earlier reasoning, sent back with later requests.

## Status & amendments

**Status:** Approved 2026-12-22

**Amendments:**

- **2026-12-24, FAB-39.** The Claude checks no longer run every time. They run only with `--claude` and are otherwise recorded as skipped. The local checks also run in CI on pinned releases, and the app can read the report. [tech.md](tech.md#compatibility-report) describes the report, the new checks and the module map.
