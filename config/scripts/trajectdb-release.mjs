// The one pinned TrajectDB release: download, verify, extract. Other scripts import from here.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

/** Checksums were copied from the release's own SHA256SUMS.txt; see docs/reference/trajectory-store.md. */
export const TRAJECTDB_RELEASE = JSON.parse(
  readFileSync(new URL('../../src/shared/trajectdb-release.json', import.meta.url), 'utf8')
)

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

const run = (program, args) => promisify(execFile)(program, args, { timeout: 180_000 })

/** The pinned archive for one platform, and where its release serves it. */
export function trajectdbArchive(platform) {
  const { version, repository, tag, archives } = TRAJECTDB_RELEASE
  const archive = archives[platform]
  if (!archive) {
    throw new Error(`TrajectDB ${version} has no archive for ${platform}`)
  }
  const url = `https://github.com/${repository}/releases/download/${tag}/${archive.name}`
  return { ...archive, url }
}

/** Resolves with the program and its archive, extracted alone into a new folder under `directory`. */
export async function fetchTrajectdb(directory, platform = `${process.platform}-${process.arch}`) {
  const archive = trajectdbArchive(platform)
  mkdirSync(directory, { recursive: true })
  const file = path.join(directory, archive.name)
  if (!existsSync(file) || sha256(file) !== archive.sha256) {
    // curl, not fetch: it follows the proxy settings of the shell that runs this.
    const partial = `${file}.partial`
    const download = ['-fsSL', '--retry', '3', '--max-time', '150', '-o', partial]
    await run('curl', [...download, '--', archive.url])
    const actual = sha256(partial)
    if (actual !== archive.sha256) {
      throw new Error(`${archive.name} has SHA-256 ${actual}, expected ${archive.sha256}`)
    }
    renameSync(partial, file)
  }
  const extracted = mkdtempSync(path.join(directory, 'extracted-'))
  await run('tar', ['-xzf', file, '-C', extracted, '--no-same-owner', 'trajectdb'])
  const program = path.join(extracted, 'trajectdb')
  chmodSync(program, 0o755)
  return { program, archive: file, sha256: archive.sha256, version: TRAJECTDB_RELEASE.version }
}

if (process.argv[1] === import.meta.filename) {
  if (!process.argv[2]) {
    throw new Error('Usage: node config/scripts/trajectdb-release.mjs <folder>')
  }
  console.log(JSON.stringify(await fetchTrajectdb(path.resolve(process.argv[2]))))
}
