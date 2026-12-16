# `quirky-sidecar`

Native Rust filesystem watcher sidecar (`quirky-sidecar watch`) that streams coalesced, filtered file-change events to Quirky as newline-delimited JSON on `stdin`/`stdout`. Requires a Mac with Apple silicon.

Quirky uses the sidecar by default when it finds an executable in the app bundle or dev build. Set `QUIRKY_USE_RUST_WATCHER=0` to use the Parcel watcher. In a development app only, `QUIRKY_SIDECAR_BIN` can name an alternate executable by absolute path.

The first stdout frame is `{"op":"hello","version":1}`. The host can send `{"op":"ping","id":1}` at any time, even without subscriptions. The sidecar echoes the positive safe-integer ID in `{"op":"pong","id":1}` on the control queue.

## What It Does

- **Watching**: FSEvents via `notify`, with a FIFO ring cache (`SeenCreatedCache`) that suppresses sticky `kFSEventStreamEventFlagItemCreated` flags so edits don't trigger re-crawls. `shallow` mode uses a kqueue backend (`src/macos_shallow_kqueue.rs`).
- **Path filtering (`src/filter.rs`)**: Matches ignore and include rules on path strings only, with no `stat()` on excluded trees or TCC-protected directories. `mode: "shallow"` with `include` allowlists (for example `HEAD`, `index`, `logs/HEAD`) watches dynamically created ancestor directories.
- **Coalescing and backpressure (`src/watcher.rs`, `src/protocol.rs`)**: Coalesces edits over a 50ms window, collapses bursts into `overflow` when queue caps are hit, and always sends control replies ahead of event batches.
- **Delivery health canary (`src/canary.rs`)**: When `QUIRKY_WATCHER_CANARY_DIR` is set, probes OS event delivery and emits `delivery-health` (`healthy` / `stalled` / `unknown`) so Quirky can restart a wedged watcher.

## Build & Test

```bash
cargo clippy --manifest-path native/quirky-sidecar/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path native/quirky-sidecar/Cargo.toml --locked

# Release binary: native/quirky-sidecar/.build/darwin-arm64/quirky-sidecar
pnpm run build:rust-helpers-macos  # also builds quirky-terminal-host
```
