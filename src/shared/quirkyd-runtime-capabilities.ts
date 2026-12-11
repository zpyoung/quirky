// Why: older hosts answer quirkyd.terminalCensus with method-not-found, so a client asks only when
// this is advertised and otherwise treats the census as unverifiable, never as zero.
// Why: older quirkyds reject `--reclaim-stale-lock` as an unknown argument; a client offers to run it
// on a host only when this is advertised, and otherwise shows the manual instruction.
export const QUIRKYD_STALE_LOCK_RECLAIM_RUNTIME_CAPABILITY =
  'quirkyd.stale-lock-reclaim.v1' as const

export const QUIRKYD_TERMINAL_CENSUS_RUNTIME_CAPABILITY = 'quirkyd.terminal-census.v1' as const

// Why: an older host answers quirkyd.migration.* with method-not-found; a client stages, commits or
// reads a catalog only on a host advertising this, and treats its absence as a refusal.
export const QUIRKYD_MIGRATION_CATALOG_RUNTIME_CAPABILITY = 'quirkyd.migration-catalog.v1' as const

export const QUIRKYD_MIGRATION_ENABLED_SCHEDULES_RUNTIME_CAPABILITY =
  'quirkyd.migration-enabled-schedules.v1' as const

// Older importers can treat a manifest's setup choice as authorization on their own host.
export const QUIRKYD_MIGRATION_SETUP_REVIEW_RUNTIME_CAPABILITY =
  'quirkyd.migration-setup-review.v1' as const

// Why: older hosts have no quirkyd.migration.abortCatalogByReference. A source fenced on a manifest
// no request can carry (before #30836 refused one) can be released only through it.
export const QUIRKYD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY =
  'quirkyd.migration-catalog-abort-by-reference.v1' as const

// Why per kind: an older destination drops `source.kind` and cannot tell a WSL source from an SSH
// one, so a client sends a non-SSH manifest only to a host advertising that kind. Not advertised
// until a destination parses `source.kind: 'local-wsl'`.
export const QUIRKYD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY =
  'quirkyd.migration-source.local-wsl.v1' as const

// Why: older hosts have no quirkyd.migration.stageBlobChunk. The channel alone carries nothing: each
// blob kind also needs its own `quirkyd.migration-blob.<kind>.v1`, advertised once installed.
export const QUIRKYD_MIGRATION_BLOB_CHANNEL_RUNTIME_CAPABILITY =
  'quirkyd.migration-blob.v1' as const

// Why: older hosts have no `accounts.setHostLaunchEnv`; a desktop that owns a host's accounts (a
// WSL host's) pushes them only to a host advertising this.
export const HOST_ACCOUNT_LAUNCH_ENV_RUNTIME_CAPABILITY = 'accounts.host-launch-env.v1' as const

export const QUIRKYD_RUNTIME_CAPABILITIES = [
  QUIRKYD_STALE_LOCK_RECLAIM_RUNTIME_CAPABILITY,
  QUIRKYD_TERMINAL_CENSUS_RUNTIME_CAPABILITY,
  QUIRKYD_MIGRATION_CATALOG_RUNTIME_CAPABILITY,
  QUIRKYD_MIGRATION_ENABLED_SCHEDULES_RUNTIME_CAPABILITY,
  QUIRKYD_MIGRATION_SETUP_REVIEW_RUNTIME_CAPABILITY,
  QUIRKYD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY,
  HOST_ACCOUNT_LAUNCH_ENV_RUNTIME_CAPABILITY
] as const
