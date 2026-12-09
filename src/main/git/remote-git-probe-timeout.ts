/**
 * Bound for the `git remote` config probes every forge integration runs to decide whether a
 * repo is theirs (P1-D).
 *
 * Why: they are local config reads, so the only way one outlasts this bound is a wedged host — a
 * dead network mount or stalled WSL interop. Unbounded, the call never returns and every caller
 * above it hangs with it. Passing a timeout is also what arms the runner's kill path; Node's own
 * waits forever on a child that ignores signals.
 */
export const REMOTE_URL_PROBE_TIMEOUT_MS = 30_000
