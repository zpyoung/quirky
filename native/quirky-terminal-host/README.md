# `quirky-terminal-host`

Thin native Rust PTY host for Quirky (macOS only). It owns live PTY handles, child process I/O, and process-tree inspection, and nothing else. Session identity, VT emulation, scrollback/snapshots, shell launch planning, and the daemon client protocol stay in the TypeScript daemon.

## Transport modes

Both modes speak the same `pty-bridge-v1` framed protocol.

- **Detached server** (`--listen <socket> --token-file <path> [--pid-file <path>] [--idle-timeout-ms <ms>]`): listens on a `0o600` Unix domain socket with peer UID verified via `getpeereid`, and authenticates with a constant-time bearer token read from a `0o600` token file. PTYs survive daemon restarts, and a replacement daemon can take over with `hello { claimController: true, startBuffered: true }` plus `prepareHandover` / `resumeStream`. The host retires through `shutdownIfIdle` or its idle reaper (default 15 s after the last PTY exits and its exit event is delivered).
- **Stdio bridge** (no arguments): frames over `stdin`/`stdout`; PTYs exit when the parent closes stdio.

`--version` prints `quirky-terminal-host <version>`.

## Ownership contract

This crate stays a thin PTY host: no VT emulation, no screen snapshots, no domain concepts (worktrees, tabs, agents), and no `SCM_RIGHTS` FD passing.

## Wire protocol (`pty-bridge-v1`)

Every frame is `[u32 BE payload_len][u8 kind][payload]`, capped at 16 MiB. JSON payloads are camelCase.

| Kind                       | Direction     | Payload                                                     |
| -------------------------- | ------------- | ----------------------------------------------------------- |
| `0x01` `CMD_JSON`          | daemon → host | Command envelope: `{ "id": <u64>, "op": "<command>" }`      |
| `0x02` `CMD_WRITE`         | daemon → host | `[u32 BE pty_id][raw bytes]`                                |
| `0x03` `CMD_FENCED_WRITE`  | daemon → host | `[u32 BE pty_id][i32 BE expected_fg_pgid][raw bytes]`       |
| `0x04` `CMD_SETTLED_WRITE` | daemon → host | Stdio only: `[u64 BE request_id][u32 BE pty_id][raw bytes]` |
| `0x81` `EVT_JSON`          | host → daemon | Command replies and host events                             |
| `0x82` `EVT_DATA`          | host → daemon | `[u32 BE pty_id][i32 BE fg_pgid][raw bytes]`                |

Use `CMD_SETTLED_WRITE` only if `ping` advertises `stdioWriteReceiptV1: true`.
The matching JSON reply reports `payload.writeAdmission`: `accepted`, `queueFull`, `closed`, or `unverifiable`.
`accepted` means the native writer took responsibility for the entire chunk. It does not mean the child consumed it.
After a missing or unverifiable receipt, the sender must not retransmit the input.

The source of truth for commands and events is `src/wire.rs`, `src/main.rs` (`CommandOp`), `src/pty_session.rs` (`SpawnRequest`, `HostEvent`), and `src/server.rs`.

## Integration

The TypeScript integration is ported separately. It reads `QUIRKY_USE_RUST_PTY_HOST` and `QUIRKY_TERMINAL_HOST_BIN`; this crate reads no environment variables itself beyond passing the spawn environment to children.

Binary locations:

- Build output: `native/quirky-terminal-host/.build/darwin-<arch>/quirky-terminal-host`
- Packaged app: `Quirky.app/Contents/Resources/bin/quirky-terminal-host`
- Inside the helper: `Quirky.app/Contents/Helpers/Quirky Agents.app/Contents/Resources/daemon/bin/quirky-terminal-host`

## Build and test

```bash
cargo clippy --manifest-path native/quirky-terminal-host/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path native/quirky-terminal-host/Cargo.toml --locked

# release binary
pnpm run build:rust-helpers-macos  # also builds quirky-sidecar
```
