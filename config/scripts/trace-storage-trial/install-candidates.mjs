import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const CANDIDATE_PINS = JSON.parse(
  readFileSync(new URL('./candidate-pins.json', import.meta.url), 'utf8')
)
const PROVENANCE = 'install.json'

/** Accepts the registry's base64 SHA-512 and a release's hex SHA-256. */
export function matchesIntegrity(bytes, integrity) {
  const [algorithm, ...rest] = integrity.split('-')
  const encoding = algorithm === 'sha512' ? 'base64' : 'hex'
  return createHash(algorithm).update(bytes).digest(encoding) === rest.join('-')
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${new URL(url).host}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

/** Only unpacks. No package manager and no install script runs. */
async function installCandidate(name, pin, target) {
  const started = performance.now()
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  let downloadBytes = 0
  for (const { url, integrity, folder } of pin.archives) {
    const bytes = await download(url)
    if (!matchesIntegrity(bytes, integrity)) {
      throw new Error(`Digest mismatch for ${new URL(url).pathname}`)
    }
    downloadBytes += bytes.length
    const destination = join(target, folder)
    mkdirSync(destination, { recursive: true })
    const strip = url.includes('registry.npmjs.org') ? ['--strip-components=1'] : []
    execFileSync('tar', ['-xzf', '-', '--no-same-owner', ...strip, '-C', destination], {
      input: bytes
    })
  }
  const provenance = {
    name,
    version: pin.version,
    downloadBytes,
    installedBytes: Number(
      execFileSync('du', ['-sb', target], { encoding: 'utf8' }).split('\t')[0]
    ),
    installMs: Math.round(performance.now() - started)
  }
  writeFileSync(join(target, PROVENANCE), JSON.stringify(provenance))
  return provenance
}

/** What a trial may use: installed as pinned, or unavailable with the reason. Never a stand-in. */
export function readInstalledCandidate(name, candidatesFolder) {
  const pin = CANDIDATE_PINS[name]
  const file = join(candidatesFolder, name, PROVENANCE)
  if (!existsSync(file)) {
    return { available: false, reason: 'not_installed' }
  }
  const installed = JSON.parse(readFileSync(file, 'utf8'))
  return installed.version === pin.version
    ? { available: true, ...installed }
    : { available: false, reason: 'version_mismatch' }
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
    try {
      console.log(
        JSON.stringify(
          await installCandidate(name, CANDIDATE_PINS[name], join(resolve(folder), name))
        )
      )
    } catch (error) {
      rmSync(join(resolve(folder), name), { recursive: true, force: true })
      console.log(JSON.stringify({ name, available: false, reason: String(error) }))
    }
  }
}
