import { compareAppVersions, isValidAppVersion, parseCliVersion } from './app-version'

export const CODEX_MINIMUM_SUPPORTED_VERSION = '0.136.0'

export type CodexCliInstallation = {
  status: 'missing' | 'unsupported' | 'ready' | 'unknown'
  version: string | null
  minimumVersion: string
}

export type CodexInstallationProblem = {
  installedVersion: string | null
  minimumVersion: string
}

export function parseCodexCliVersion(output: string | null | undefined): string | null {
  const lines = output?.split(/\r?\n/).map((line) => line.trim()) ?? []
  const label = /^codex(?:-cli)?\s+/i
  const hasLabel = lines.some((line) => label.test(line))
  let agreedVersion: string | null = null
  for (const line of lines) {
    if (!line || (hasLabel && !label.test(line))) {
      continue
    }
    const value = line.replace(label, '').replace(/^v/i, '')
    const version = isValidAppVersion(value) ? parseCliVersion(value) : null
    if (version === null || (agreedVersion !== null && version !== agreedVersion)) {
      return null
    }
    agreedVersion = version
  }
  return agreedVersion
}

export function codexCliInstallation(
  installed: boolean,
  output: string | null
): CodexCliInstallation {
  const version = parseCodexCliVersion(output)
  return {
    status: !installed
      ? 'missing'
      : version === null
        ? 'unknown'
        : compareAppVersions(version, CODEX_MINIMUM_SUPPORTED_VERSION) < 0
          ? 'unsupported'
          : 'ready',
    version,
    minimumVersion: CODEX_MINIMUM_SUPPORTED_VERSION
  }
}

export function readCodexInstallationProblem(value: unknown): CodexInstallationProblem | undefined {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('installedVersion' in value) ||
    !('minimumVersion' in value) ||
    (value.installedVersion !== null &&
      (typeof value.installedVersion !== 'string' || !isValidAppVersion(value.installedVersion))) ||
    typeof value.minimumVersion !== 'string' ||
    !isValidAppVersion(value.minimumVersion)
  ) {
    return undefined
  }
  return { installedVersion: value.installedVersion, minimumVersion: value.minimumVersion }
}
