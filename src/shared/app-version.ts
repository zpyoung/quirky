type ParsedVersion = {
  core: [number, number, number]
  prerelease: string[]
}

function parseVersion(value: string): ParsedVersion | null {
  const normalized = value.trim().replace(/^v/i, '')
  const match = normalized.match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-.]+))?(?:\+([0-9A-Za-z-.]+))?$/
  )
  if (!match) {
    return null
  }

  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split('.') ?? []
  }
}

export function isValidAppVersion(value: string): boolean {
  return parseVersion(value) !== null
}

/** Extracts the first valid semver (with prerelease/build) from CLI `--version` output. */
export function parseCliVersion(output: string | null | undefined): string | null {
  const version = output?.match(
    /(?<![\w.-])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(?![\w+-]|\.\w)/
  )?.[1]
  return version && isValidAppVersion(version) ? version : null
}

export function isPrereleaseAppVersion(value: string): boolean {
  const parsed = parseVersion(value)
  return parsed !== null && parsed.prerelease.length > 0
}

export function isPerfPrereleaseAppVersion(value: string): boolean {
  const parsed = parseVersion(value)
  return parsed?.prerelease.some((identifier) => identifier.toLowerCase() === 'perf') ?? false
}

type WordOrder = (left: string, right: string) => number

const localeWordOrder: WordOrder = (left, right) => left.localeCompare(right)
const asciiWordOrder: WordOrder = (left, right) => (left === right ? 0 : left < right ? -1 : 1)

function compareIdentifiers(left: string, right: string, words: WordOrder): number {
  const leftNumeric = /^\d+$/.test(left)
  const rightNumeric = /^\d+$/.test(right)

  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1
  }
  return leftNumeric ? Number(left) - Number(right) : words(left, right)
}

function compareVersions(left: string, right: string, words: WordOrder): number {
  const leftVersion = parseVersion(left)
  const rightVersion = parseVersion(right)
  return leftVersion && rightVersion ? compareParsedVersions(leftVersion, rightVersion, words) : 0
}

/** Returns negative if left < right, 0 if equal, positive if left > right. */
export function compareAppVersions(left: string, right: string): number {
  return compareVersions(left, right, localeWordOrder)
}

/** `compareAppVersions` with SemVer's ASCII order for pre-release words, for other programs. */
export function compareSemverVersions(left: string, right: string): number {
  return compareVersions(left, right, asciiWordOrder)
}

function compareParsedVersions(
  leftVersion: ParsedVersion,
  rightVersion: ParsedVersion,
  words: WordOrder
): number {
  for (let index = 0; index < leftVersion.core.length; index += 1) {
    const leftPart = leftVersion.core[index]
    const rightPart = rightVersion.core[index]
    if (leftPart !== rightPart) {
      return leftPart - rightPart
    }
  }

  const leftPrerelease = leftVersion.prerelease
  const rightPrerelease = rightVersion.prerelease
  if (leftPrerelease.length === 0) {
    return rightPrerelease.length === 0 ? 0 : 1
  }
  if (rightPrerelease.length === 0) {
    return -1
  }

  const sharedLength = Math.min(leftPrerelease.length, rightPrerelease.length)
  for (let index = 0; index < sharedLength; index += 1) {
    const comparison = compareIdentifiers(leftPrerelease[index], rightPrerelease[index], words)
    if (comparison !== 0) {
      return comparison
    }
  }

  return Math.sign(leftPrerelease.length - rightPrerelease.length)
}

/** True when `current` is at or past `target`. Unparseable or absent versions never qualify. */
export function hasReachedAppVersion(current: string, target: string | null): boolean {
  if (target === null) {
    return false
  }
  const installed = parseVersion(current)
  if (!installed) {
    return false
  }
  const required = parseVersion(target)
  return required !== null && compareParsedVersions(installed, required, localeWordOrder) >= 0
}
