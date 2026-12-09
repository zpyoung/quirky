import {
  PRIMARY_AGENT_DIR_ENV_BY_KIND,
  SOURCE_AGENT_DIR_ENV_BY_KIND,
  type PiAgentKind
} from '../../../../shared/pi-agent-kind'
import { readSessionShellStartupEnvVar } from '../../../pty/shell-startup-env'
import { getAgentLaunchExecutableName } from '../../../../shared/agent-command-line-intent'
import {
  AGENT_HOOK_RUNTIME_ENV_KEYS,
  CLAUDE_CHILD_SESSION_STAMP_ENV_KEYS,
  QUIRKY_AGENT_SESSION_CALLER_ENV_KEYS
} from './spawn-env-keys'

export function readEnvWithProcessFallback(
  baseEnv: Record<string, string>,
  key: string
): string | undefined {
  return baseEnv[key] ?? process.env[key]
}

export function resolvePiAgentSourceDir(
  baseEnv: Record<string, string>,
  kind: PiAgentKind
): string | undefined {
  const sourceKey = SOURCE_AGENT_DIR_ENV_BY_KIND[kind]
  const primaryKey = PRIMARY_AGENT_DIR_ENV_BY_KIND[kind]

  const sourceDir = readEnvWithProcessFallback(baseEnv, sourceKey)
  if (sourceDir) {
    return sourceDir
  }

  if (kind === 'prime-agent') {
    return (
      readEnvWithProcessFallback(baseEnv, primaryKey) ??
      readSessionShellStartupEnvVar(primaryKey, baseEnv)
    )
  }

  const overlayKey = kind === 'omp' ? 'QUIRKY_OMP_CODING_AGENT_DIR' : 'QUIRKY_PI_CODING_AGENT_DIR'
  const otherOverlayKey =
    kind === 'omp' ? 'QUIRKY_PI_CODING_AGENT_DIR' : 'QUIRKY_OMP_CODING_AGENT_DIR'

  const publicDir = readEnvWithProcessFallback(baseEnv, primaryKey)
  const ownOverlayDir = readEnvWithProcessFallback(baseEnv, overlayKey)
  const otherOverlayDir = readEnvWithProcessFallback(baseEnv, otherOverlayKey)
  // Why: if PI_CODING_AGENT_DIR is a restored Quirky overlay with no source shadow, remirroring leaks another agent's overlay tree; fall through to defaults.
  if (publicDir && publicDir !== ownOverlayDir && publicDir !== otherOverlayDir) {
    return publicDir
  }

  return readSessionShellStartupEnvVar(primaryKey, baseEnv)
}

export function resolveScopedPiAgentSourceDir(
  baseEnv: Record<string, string>,
  kind: PiAgentKind
): string | undefined {
  return readEnvWithProcessFallback(baseEnv, SOURCE_AGENT_DIR_ENV_BY_KIND[kind])
}

export function clearPiAgentShadowEnv(baseEnv: Record<string, string>, kind: PiAgentKind): void {
  if (kind === 'omp') {
    delete baseEnv.QUIRKY_OMP_CODING_AGENT_DIR
    delete baseEnv.QUIRKY_OMP_SOURCE_AGENT_DIR
    delete baseEnv.QUIRKY_OMP_STATUS_EXTENSION
    return
  }
  if (kind === 'prime-agent') {
    delete baseEnv.QUIRKY_PRIME_AGENT_SOURCE_AGENT_DIR
    delete baseEnv.QUIRKY_PRIME_AGENT_STATUS_EXTENSION
    return
  }
  delete baseEnv.QUIRKY_PI_CODING_AGENT_DIR
  delete baseEnv.QUIRKY_PI_SOURCE_AGENT_DIR
}

export function exposePiManagedExtensionEnv(
  baseEnv: Record<string, string>,
  kind: PiAgentKind,
  managedEnv: Record<string, string>
): void {
  if (kind === 'omp') {
    delete baseEnv.QUIRKY_OMP_CODING_AGENT_DIR
    if (managedEnv.QUIRKY_OMP_SOURCE_AGENT_DIR) {
      baseEnv.QUIRKY_OMP_SOURCE_AGENT_DIR = managedEnv.QUIRKY_OMP_SOURCE_AGENT_DIR
    } else {
      delete baseEnv.QUIRKY_OMP_SOURCE_AGENT_DIR
    }
    if (managedEnv.QUIRKY_OMP_STATUS_EXTENSION) {
      baseEnv.QUIRKY_OMP_STATUS_EXTENSION = managedEnv.QUIRKY_OMP_STATUS_EXTENSION
    } else {
      delete baseEnv.QUIRKY_OMP_STATUS_EXTENSION
    }
    return
  }
  if (kind === 'prime-agent') {
    if (managedEnv.QUIRKY_PRIME_AGENT_SOURCE_AGENT_DIR) {
      baseEnv.QUIRKY_PRIME_AGENT_SOURCE_AGENT_DIR = managedEnv.QUIRKY_PRIME_AGENT_SOURCE_AGENT_DIR
    } else {
      delete baseEnv.QUIRKY_PRIME_AGENT_SOURCE_AGENT_DIR
    }
    return
  }
  delete baseEnv.QUIRKY_PI_CODING_AGENT_DIR
  if (managedEnv.QUIRKY_PI_SOURCE_AGENT_DIR) {
    baseEnv.QUIRKY_PI_SOURCE_AGENT_DIR = managedEnv.QUIRKY_PI_SOURCE_AGENT_DIR
  } else {
    delete baseEnv.QUIRKY_PI_SOURCE_AGENT_DIR
  }
}

// Why: variadic because a nested call per source made intermediate `string[] | undefined` collide with the parameter type.
export function mergePtyEnvDeletions(
  existingKeys: string[] | undefined,
  ...additionalKeyGroups: readonly (readonly string[])[]
): string[] | undefined {
  if (!existingKeys && additionalKeyGroups.every((keys) => keys.length === 0)) {
    return undefined
  }
  return Array.from(new Set([...(existingKeys ?? []), ...additionalKeyGroups.flat()]))
}

export function removeCodexHomeDeletionRequests(keys: string[] | undefined): string[] | undefined {
  // Why: resume provenance is launch-authoritative; late deletions must not fall back to the current account.
  const filtered = keys?.filter((key) => key !== 'CODEX_HOME' && key !== 'QUIRKY_CODEX_HOME')
  return filtered?.length ? filtered : undefined
}

export function getInheritedAgentHookEnvKeysToDelete(
  spawnEnv: Record<string, string> | undefined
): string[] {
  const env = spawnEnv ?? {}
  // Why: providers merge process.env after cleanup; delete stale hook keys without dropping fresh coordinates buildPtyHostEnv set.
  return [
    ...AGENT_HOOK_RUNTIME_ENV_KEYS,
    'QUIRKY_OPENCODE_AGENT',
    'QUIRKY_OPENCODE_CONFIG_DIR',
    'QUIRKY_OPENCODE_SOURCE_CONFIG_DIR',
    'QUIRKY_MIMOCODE_CONFIG_DIR',
    'QUIRKY_MIMOCODE_SOURCE_CONFIG_DIR'
  ].filter((key) => env[key] === undefined)
}

export function getInheritedAgentSessionStampEnvKeysToDelete(
  spawnEnv: Record<string, string> | undefined
): string[] {
  const env = spawnEnv ?? {}
  // Why: a caller that explicitly provides a Claude stamp (a nested Claude child) keeps it; no
  // terminal is a structured session, so the session caller keys always go.
  return [
    ...CLAUDE_CHILD_SESSION_STAMP_ENV_KEYS.filter((key) => env[key] === undefined),
    ...QUIRKY_AGENT_SESSION_CALLER_ENV_KEYS
  ]
}

export function isMimoLaunchCommand(launchCommand: string | undefined): boolean {
  return getAgentLaunchExecutableName(launchCommand) === 'mimo'
}

/** Call after the overlay env is restored: an explicit pane value wins over inherited markers. */
export function resolveMimocodeSourceConfigDir(
  baseEnv: Record<string, string>,
  inheritedEnv: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (baseEnv.MIMOCODE_CONFIG_DIR) {
    return baseEnv.MIMOCODE_CONFIG_DIR
  }
  if (inheritedEnv.QUIRKY_MIMOCODE_SOURCE_CONFIG_DIR) {
    return inheritedEnv.QUIRKY_MIMOCODE_SOURCE_CONFIG_DIR
  }
  const configDir = inheritedEnv.MIMOCODE_CONFIG_DIR
  return configDir && configDir === inheritedEnv.QUIRKY_MIMOCODE_CONFIG_DIR ? undefined : configDir
}

export function resolveOpenCodeSourceConfigDir(
  baseEnv: Record<string, string>,
  inheritedEnv: NodeJS.ProcessEnv = process.env
): string | undefined {
  const configDir = baseEnv.OPENCODE_CONFIG_DIR ?? inheritedEnv.OPENCODE_CONFIG_DIR
  const quirkyConfigDir =
    baseEnv.QUIRKY_OPENCODE_CONFIG_DIR ?? inheritedEnv.QUIRKY_OPENCODE_CONFIG_DIR
  if (configDir && quirkyConfigDir && configDir !== quirkyConfigDir) {
    return configDir
  }
  const sourceDir =
    baseEnv.QUIRKY_OPENCODE_SOURCE_CONFIG_DIR ?? inheritedEnv.QUIRKY_OPENCODE_SOURCE_CONFIG_DIR
  if (sourceDir) {
    return sourceDir
  }

  // Why: with no recorded source dir, an inherited OPENCODE_CONFIG_DIR is Quirky-owned, not user config; treating it as user config makes child Quirkys mirror the hook dir.
  if (configDir && quirkyConfigDir && configDir === quirkyConfigDir) {
    return undefined
  }

  return configDir ?? readSessionShellStartupEnvVar('OPENCODE_CONFIG_DIR', baseEnv)
}
