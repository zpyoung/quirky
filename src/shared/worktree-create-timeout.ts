// A slow SSH create must not abort at the default 60s request timeout.
export const WORKTREE_CREATE_TIMEOUT_MS = 10 * 60_000

// Selector scans over SSH can run long under heavy agent load.
export const WORKTREE_SET_TIMEOUT_MS = 3 * 60_000
