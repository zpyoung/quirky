import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LocalAccountRuntimeTarget } from '../../shared/local-account-runtime'

export type KimiHomeResolution = LocalAccountRuntimeTarget & {
  /** null when the home could not be resolved. */
  path: string | null
}

// Why: match the CLI's `KIMI_CODE_HOME ?? ~/.kimi-code` resolution so we read the
// same files the running Kimi CLI writes.
export function getHostKimiHome(): string {
  return process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code')
}

// Why async: it runs on every quota poll.
export async function resolveKimiHome(): Promise<KimiHomeResolution> {
  return { runtime: 'host', path: getHostKimiHome() }
}
