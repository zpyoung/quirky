# Mercury M01: headless gateway qualification

**Decision: patch and retest.** Don't admit Mercury to production startup yet, and keep both Claude supervisors and worker ACP as they are. The pinned gateway runs Python-free and passed every lifecycle, authority, recovery and per-profile isolation scenario we ran against it. Four gaps still block admission: bots can't be created over RPC, memory writes always need an interactive approval, a shared host gives every profile one provider credential, and plugin auto-update reaches the network by default. Adopt the per-profile owner layout once those are patched, and don't treat the shared `gateway host` mode as an isolation boundary.

This record is for whoever picks up Mercury M02–M13 (#996–#1007). It answers one question: what do we know about the gateway at `cda9167`, and how do we know it?

## What was qualified

| Item | Value |
| --- | --- |
| Mercury fork | `zpyoung/mercury-hermes-rust-rewrite` at `cda9167e28368f1bad57dbb8a8d123897c94ff51` |
| Upstream comparison | `itsflownium/mercury-hermes-rust-rewrite` main was the same commit (0 ahead, 0 behind) when built |
| Stock Hermes comparison | `NousResearch/hermes-agent` at `56b897886c4709c56b915c6e8b3bf90654052fca`, the ref Mercury pins its stock comparisons to (`upstream/UPSTREAM_REF`) |
| Build | `cargo build --locked --release -p hermes-gateway --bin hermes-gateway`, default features (includes Reliquary), rustc 1.100.1, macOS 15.8.3 arm64, Xcode 16.4, clean build in 961 s |
| Lockfile | `Cargo.lock` sha256 `554101c9c61d51651fa8ad4283204f7df2642ad3728c833618135701fbcc5f8d`, 520 crates in the normal dependency tree |
| Binary | 84,252,912 bytes, sha256 `4f8ff8e8421e3a29b7a4ec27e3eca5f1faf4518c881ed3e0c2738d74ba941474` from the clean build and every later build, unsigned, links only `libSystem`, `libiconv`, `Security` and `CoreFoundation` |
| Providers | Deterministic fake OpenAI-compatible server and a fake Quirky MCP server, both on loopback. No live or paid provider was called. |

## Reproduce

Everything runs on GitHub Actions `macos-15` (Apple Silicon) from [`mercury-qualification.yml`](../../.github/workflows/mercury-qualification.yml). The harness lives in [`tests/tools/mercury-qualification/`](../../tests/tools/mercury-qualification/).

```sh
gh workflow run mercury-qualification.yml -R zpyoung/quirky --ref <branch>
gh run watch -R zpyoung/quirky <run id>
gh run download -R zpyoung/quirky <run id> -n mercury-m01-sanitized-evidence
```

The jobs are independent runners:

- `build` compiles the pin and writes `provenance.json` (toolchain, lockfile digest, flags, linked libraries, binary digest).
- `qualify` runs `run-mercury.mjs` (scenarios M01–M13) under `fs_usage` tracing.
- `scale` runs `run-scale.mjs` (Avatar, five Bots, twenty dormant profiles, two layouts).
- `upstream-tests` runs the pin's own `websocket`, `profile_host` and `managed_skills` suites.
- `stock-hermes` runs `run-stock-hermes.mjs` against Python Hermes installed with `uv sync --frozen --extra mcp`, on its own runner.
- `report` builds the matrix from the sanitized artifacts.

Each gateway runs with port 0 on 127.0.0.1, a fresh profile directory under `/private/tmp/mq-*`, its own `HOME`, `HERMES_HOME`, `HERMES_RUST_DATA_DIR` and `TMPDIR`, and `PATH=/usr/bin:/bin:/usr/sbin:/sbin`. It also runs inside a Seatbelt profile (`writeSandboxProfile` in `gateway-process.mjs`) that refuses three things:

- executing `python*`, `pip*`, `uv` or `hermes-python-host`
- reading or writing `/Users`, `/opt/homebrew`, `/usr/local`, `/Applications` or `Python.framework`
- any network peer other than loopback

The runner itself has Python 3.14 and 3.15 in Homebrew, the python.org framework and `/usr/bin/python3`, so the sandbox does the hiding. Every disposable root is deleted after export, and each job records that in `cleanup.json`.

## Executed evidence

Every row below ran on GitHub Actions in run [48989634401](https://github.com/zpyoung/quirky/actions/runs/48989634401) on an Apple M1 virtual runner (3 cores, 7 GiB). The sanitized artifacts are copied into [`tests/tools/mercury-qualification/evidence/`](../../tests/tools/mercury-qualification/evidence/), including `matrix.md`, the golden RPC fixtures, provider request logs and the runtime trace summary. "Stock" is the same check run against Python Hermes on a separate runner. An earlier run, 48987294592, failed M03 on a harness race: it read the second viewer's events before that socket's copy arrived. The harness now waits up to 5 s for that copy, and every other check in that run matched this one. Run [48993145827](https://github.com/zpyoung/quirky/actions/runs/48993145827) repeated every verdict on the final harness. Its only harness changes since 48989634401 were stock cleanup and workflow admission rules.

| Scenario | Mercury | Stock Hermes | What was shown |
| --- | --- | --- | --- |
| Build and provenance | pass | n/a | Clean `--locked` build; links only system frameworks |
| Python-free runtime | pass | n/a | Sandboxed. No Python path was opened or executed and no non-loopback socket was used. The only program executed was `/bin/bash` for the terminal tool. One denied read of `~/.CFUserTextEncoding` came from CoreFoundation and holds no Hermes state. |
| M01 startup and discovery | pass | pass (H01) | Port 0 resolved; `gateway.ready`, `runtime.describe` and `rpc.discover` captured; 177 methods |
| M02 unsupported parameters | pass | n/a | `yolo`, `toolsets`, `base_url` and `api_key` are refused with `unsupported_control`. `provider` needs the private client. **Unknown fields are silently ignored.** All 247 upstream contract methods missing from `rpc.discover` return `method_not_found` |
| M03 session lifecycle | pass | interruption pass (H03) | create retry dedupes; second socket attaches and mirrors events; approve runs the command; deny leaves no file; queued prompt cancelled before reaching the provider; interrupt ends `interrupted` in 3.3 ms and closes the provider stream; stale generation refused; reconnect replays 38 events; resubmitting the same `submission_id` reuses the admission and a changed payload is refused with `admission_conflict` |
| M04 unauthorized mutation | pass | n/a | A token-ticket socket gets `4403 permission_denied` for `config.set`, `skill.review.approve`, `cron.manage` create, `bots.list`, `session.delete` and messaging. Settings file and session unchanged. Unattached approval refused; wrong token 401; foreign Origin 403 |
| M05 recall and resumed session | pass | pass (H05) | Memory written, owner restarted, resumed session carried 3 prior turns into the model request, fresh session recalled the fact. Mercury asked for approval on the write; stock didn't |
| M06 two isolated bot memories | partial | n/a | Each bot recalled only its own fact; the owner profile saw neither; 0 provider requests carried another bot's fact; separate `profiles/<bot>/memories/MEMORY.md`. Partial only because bots had to be seeded into `bots.json` |
| M07 reviewed skill revision | pass | pass (H07) | Proposal staged, stale review revision refused (`stale_skill_revision`), approve applied, edit fenced on revision 1 proposed and rejected, second edit approved. Stock has review but no revision fence |
| M08 bounded delegation | pass | differs (H08) | Mercury: 2 children, children not offered `delegate_task`, 0 grandchildren, 7 tasks refused (`At most 6 tasks per delegation`). Stock: a grandchild ran and all 7 children ran |
| M09 Quirky MCP pipeline proposal | pass | pass (H09) | One approval, exactly one MCP effect, retry with the same submission adds no effect, denial adds no effect. Stock reaches MCP tools through its `tool_call` bridge |
| M10 tool denial | pass | differs (H10) | Mercury: disabled tools aren't offered, and a forced call is refused with no effect. Stock ran a plain file write without asking; only commands it classes dangerous ask |
| M11 scheduled wake | pass | pass (H11) | One-shot job fired once after 60 s and not again; two `cron.trigger` calls with one `request_id` gave one run |
| M12 crash mid-turn | pass | n/a | After SIGKILL the receipt reads `unknown`, the provider isn't called again, new work is refused with `session_busy` until `prompt.resolve_unknown` records `interrupted` |
| M13 idle process | pass | n/a | No child processes; open files are all inside the disposable root; one loopback listener |
| Upstream suites | pass | n/a | `websocket` 35/35, `profile_host` 2/2, `managed_skills` 2/2 at the pin |
| Live Anthropic | not run | not run | Not authorized |
| Cleanup | pass | pass | Every disposable root removed after export |

### Scale

Fake provider with zero inference latency, so "first delta" is gateway overhead from `prompt.submit` to the first streamed token. Single runs on shared CI hardware vary: across three full runs, the lazy owner's ready time ranged from 130 to 196 ms and the 26-profile host's idle CPU from 6% to 8%.

| Layout | Processes | Ready | First delta (median) | Idle RSS | Idle CPU |
| --- | --- | --- | --- | --- | --- |
| Lazy per-profile owners: Avatar + 5 Bots running, 20 dormant on disk | 6 | 196 ms per owner (1.07 s for all six in sequence) | 14.3 ms | 172.3 MiB total, about 29 MiB each | 1.5% of one core |
| Waking a dormant profile on demand | +1 | 836 ms spawn to first reply (197 ms in run 48985006227) | 29.8 ms | about 29 MiB | — |
| Shared `gateway host`, 6 profiles | 1 | 297 ms | 17.4 ms | 76.3 MiB | 1.5% |
| Shared `gateway host`, all 26 profiles | 1 | 1.19 s | 16.0 ms | 93.9 MiB | 6.3% |

Disk is 84 MB for the shared binary, 2.4 MiB for an empty dormant profile, 3.4 MiB for an active one after a turn, and 69 MiB for all 26. Stock Hermes needed 3.6 s to emit `gateway.ready` over stdio and 0.9 s to restart, against 227 ms and 103 ms for Mercury. Those numbers come from different runners and process models, so treat them as order of magnitude only.

In the shared host, a fact written by one profile didn't reach a sibling's model request, and a private ticket minted for one profile was refused at the WebSocket upgrade on a sibling's mount. The host still doesn't qualify as an isolation mode for Bots: every mounted profile uses the provider credential from the host environment, all profiles run tools as one OS user in one process, and idle CPU rises with each mounted profile (1.5% for 6, 6.3% for 26).

## Source findings

These come from reading the pinned source. They were not executed unless the executed evidence above says so.

- **Python is reachable only through plugins.** Startup and plain chat turns spawn nothing. A Python worker starts only for `memory_provider: plugin:<id>` with an installed Python plugin (`crates/gateway/src/python_memory.rs:343-409`, `crates/engine/src/plugins/runtime.rs:620-640`). The legacy bridge looks for `hermes` on `PATH`, `~/.local/bin/hermes` and `~/.hermes/hermes-agent/.venv` (`crates/engine/src/plugins.rs:984-1020`). `hermes-python-host` is a separate crate and isn't linked into the gateway. A managed profile has to forbid Python plugins by policy, because nothing in the binary prevents installing one.
- **Plugin auto-update calls out by default.** `plugin_auto_update` defaults to true (`crates/engine/src/settings.rs:230`). 20–49 s after start, the owner fetches `https://hermes-agent.nousresearch.com/docs/api/plugin-catalog.json` and then `git fetch`es installed plugins (`crates/gateway/src/plugin_updates.rs`, `crates/engine/src/plugins/updates.rs:16,244-253`). The harness seeds `plugin_auto_update: false`, so the default-on path wasn't exercised.
- **Some lookups ignore `--data-dir`.** OAuth account files, the portal login, `~/.hermes/.env` for the shell tool environment, and prompt file references resolve through `HERMES_RUST_DATA_DIR`, `HERMES_HOME` or `HOME` (`crates/engine/src/accounts.rs:87,158-171`, `crates/engine/src/portal.rs:49-61`, `crates/engine/src/shell/environment.rs:253`). A supervisor must pin all three for each profile, or a bot's shell can inherit the user's personal Hermes secrets.
- **The Keychain is used only inside the desktop's own data directory** (`crates/engine/src/secret.rs:26-70`). A profile kept elsewhere stores provider keys as owner-only plaintext files.
- **Only the control socket grants owner authority.** A ticket minted with `gateway.token` is never the private profile client (`crates/gateway/src/auth.rs:1608-1620`). Settings, skill review, routine edits, bots and messaging need the Unix control socket `<profile>/gateway.sock`, which checks the peer uid (`crates/gateway/src/owner/mod.rs:641-727`). This suits a local supervisor, but a remote Quirky host needs another way in.
- **There's no bot creation RPC.** Bots exist only through `Library::create_bot` (`crates/library/src/bots.rs:230`), and only Mercury Desktop calls it.
- **Memory writes always need an interactive approval.** The `memory` tool requests approval whatever `approval_mode` is (`crates/engine/src/lib.rs:1630-1641`). Unattended runs auto-deny approvals, and scheduled runs get no notes memory at all. As shipped, a Bot can't learn without a human present.
- **A shared host shares more than a port.** `gateway host` gives every mounted profile the process provider from the environment (`crates/gateway/src/owner/cli.rs:265-273`). It keeps host tokens in memory only and mounts each profile at a random path per start (`crates/gateway/src/host.rs:162-186`). The profiles share one OS user, so tool execution isn't separated between them.
- **Stdio MCP needs an installed plugin.** A profile can name one loopback or HTTPS MCP endpoint in `mcp-endpoint.json` (`crates/engine/src/connector.rs:11-39`). Stdio MCP servers require an installed, provenance-stamped plugin (`crates/engine/src/mcp.rs:1-2`).
- **Replay is bounded.** It keeps 512 events or 512 KiB per session in the current process, and the README lists known replay and attachment races ([upstream #75](https://github.com/itsflownium/mercury-hermes-rust-rewrite/issues/75)).

## Gaps, reproducers and owners

Each gap blocks production admission until it's fixed and the named scenario passes again. Every reproducer is a harness scenario: `node tests/tools/mercury-qualification/run-mercury.mjs --binary <hermes-gateway> --out <dir> --only <id>` on macOS.

| Gap | Reproducer | Owner |
| --- | --- | --- |
| No RPC to create, rename or delete a bot; Quirky would have to write `bots.json` and owner markers directly | M06 seeds `bots.json`; `rpc.discover` has no `bots.create` | Mercury fork, consumed by #1000 |
| `memory` always needs an interactive approval and scheduled runs get no notes memory, so an unattended Bot can't persist what it learns | M05 approval list; `crates/engine/src/lib.rs:1630-1641` | Mercury fork plus a policy decision in #1004 |
| A shared host gives every profile one provider credential and one OS user, so per-bot billing and isolation are impossible there | `run-scale.mjs` shared-host isolation block; `crates/gateway/src/owner/cli.rs:264-273` | #1000 (lazy per-profile owners), #1006 for metering |
| Plugin auto-update fetches a remote catalog and runs `git fetch` by default | Remove `plugin_auto_update: false` from `BASE_SETTINGS` in `mercury-profiles.mjs` and run under the sandbox; the fetch is denied 20–49 s after start | #996 or #998 must seed it off, or the fork must default it off for managed profiles |
| The shell tool environment and account lookups read `~/.hermes` and the desktop data directory unless `HERMES_HOME` and `HERMES_RUST_DATA_DIR` are pinned | Source finding; run M03 without those variables under the sandbox | #1000 must pin both per profile |
| Unknown `session.create` fields are accepted and ignored | M02 `unknown_field` | #999 must send only parameters listed by `runtime.describe` |
| An approval names the tool, command and description but carries no digest of the proposed change, so a client can't bind consent to an exact change | Source: `crates/gateway/src/lib.rs:3775-3777`; M09 drives the prompt | #1001 |
| Owner authority needs the local Unix control socket, so a remote Quirky host has no supported owner path | M04; `crates/gateway/src/owner/mod.rs:641-727` | #999 for remote sessions |
| The release binary is unsigned and embeds build-host paths in its panic metadata | `runtime/binary-python-strings.txt`, `codesign.txt` in the build artifact | #996, #998 |

## What remains unknown

- Live inference. No Anthropic or other paid provider was authorized, so routing, billing class, token usage and provider-side cancellation are unproven against a real model.
- Remote use. Only loopback listeners were tested. The TLS, published and Teams member paths weren't run.
- Python plugins and Reliquary memory. Both were left off. The Python-free result holds only for profiles that forbid them.
- Long-running behavior. Runs lasted minutes. Replay races, session eviction at 64 loaded sessions, and the 32-socket limit weren't exercised.
- Signing. The binary is unsigned and unnotarized, so Gatekeeper behavior on a user Mac is untested (#998).
