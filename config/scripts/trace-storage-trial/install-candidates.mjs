import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { TRAJECTDB_RELEASE, trajectdbArchive } from '../trajectdb-release.mjs'

const pins = JSON.parse(readFileSync(new URL('./candidate-pins.json', import.meta.url), 'utf8'))
const { url: trajectdbUrl, sha256: trajectdbSha256 } = trajectdbArchive(pins.platform)

/** TrajectDB is pinned once, by the release Quirky accepts, so the trial never judges another. */
export const CANDIDATE_PINS = {
  ...pins,
  trajectdb: {
    ...pins.trajectdb,
    version: TRAJECTDB_RELEASE.version,
    archives: [{ url: trajectdbUrl, integrity: `sha256-${trajectdbSha256}`, folder: '.' }]
  }
}
const PROVENANCE = 'install.json'

/** Accepts the registry's base64 SHA-512 and a release's hex SHA-256. */
export function matchesIntegrity(bytes, integrity) {
  const [algorithm, ...rest] = integrity.split('-')
  const encoding = algorithm === 'sha512' ? 'base64' : 'hex'
  return createHash(algorithm).update(bytes).digest(encoding) === rest.join('-')
}

/** The reason goes into a published report, so it names no path. */
class InstallError extends Error {
  constructor(reason, detail) {
    super(`${reason}: ${detail}`)
    this.reason = reason
  }
}

async function download(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
    if (!response.ok) {
      throw new InstallError(`http_${response.status}`, url)
    }
    return Buffer.from(await response.arrayBuffer())
  } catch (error) {
    throw error instanceof InstallError ? error : new InstallError('download_failed', error)
  }
}

function unpack(bytes, destination, strip) {
  try {
    execFileSync('tar', ['-xzf', '-', '--no-same-owner', ...strip, '-C', destination], {
      input: bytes
    })
  } catch (error) {
    throw new InstallError('unpack_failed', error)
  }
}

/** Only unpacks. No package manager and no install script runs. */
async function unpackCandidate(name, pin, target) {
  const started = performance.now()
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  let downloadBytes = 0
  for (const { url, integrity, folder } of pin.archives) {
    const bytes = await download(url)
    if (!matchesIntegrity(bytes, integrity)) {
      throw new InstallError('digest_mismatch', url)
    }
    downloadBytes += bytes.length
    const destination = join(target, folder)
    mkdirSync(destination, { recursive: true })
    const strip = url.includes('registry.npmjs.org') ? ['--strip-components=1'] : []
    unpack(bytes, destination, strip)
  }
  return {
    name,
    version: pin.version,
    downloadBytes,
    installedBytes: Number(
      execFileSync('du', ['-sb', target], { encoding: 'utf8' }).split('\t')[0]
    ),
    installMs: Math.round(performance.now() - started)
  }
}

/** Keeps the reason of a failure, and nothing of what it unpacked. */
export async function installCandidate(name, pin, candidatesFolder) {
  const target = join(candidatesFolder, name)
  const installed = await unpackCandidate(name, pin, target).catch((error) => {
    if (!(error instanceof InstallError)) {
      throw error
    }
    console.error(`${name}: ${error.message}`)
    rmSync(target, { recursive: true, force: true })
    mkdirSync(target, { recursive: true })
    return { name, version: pin.version, reason: error.reason }
  })
  writeFileSync(join(target, PROVENANCE), JSON.stringify(installed))
  return installed
}

/** What a trial may use: installed as pinned, or unavailable with the reason. Never a stand-in. */
export function readInstalledCandidate(name, candidatesFolder) {
  const pin = CANDIDATE_PINS[name]
  const file = join(candidatesFolder, name, PROVENANCE)
  if (!existsSync(file)) {
    return { available: false, reason: 'not_installed' }
  }
  const installed = JSON.parse(readFileSync(file, 'utf8'))
  const reason = installed.version === pin.version ? installed.reason : 'version_mismatch'
  return reason ? { available: false, reason } : { available: true, ...installed }
}

export const candidateEntry = (name, candidatesFolder) =>
  join(candidatesFolder, name, CANDIDATE_PINS[name].entry)

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder] = process.argv.slice(2)
  if (!folder) {
    throw new Error('Usage: node install-candidates.mjs <folder outside the repository>')
  }
  if (`${process.platform}-${process.arch}` !== CANDIDATE_PINS.platform) {
    throw new Error(`Only ${CANDIDATE_PINS.platform} is pinned`)
  }
  for (const name of ['duckdb', 'trajectdb']) {
    const installed = await installCandidate(name, CANDIDATE_PINS[name], resolve(folder))
    console.log(JSON.stringify(installed))
    // Other bytes than the pinned ones are a fault. A download that fails only leaves a gap.
    if (installed.reason === 'digest_mismatch') {
      process.exitCode = 1
    }
  }
}
