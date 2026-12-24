import { execFile } from 'node:child_process'
import { createHash, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const DOWNLOAD_LIMIT_MS = 180_000

const readPins = () =>
  JSON.parse(readFileSync(path.join(import.meta.dirname, 'pinned-releases.json'), 'utf8'))

/** Throws unless the release signed this archive and it is the one pinned in the repo. */
export function verifyArchive({ archiveName, archive, sums, signature, signingKey, pinnedSha256 }) {
  if (!verify(null, sums, signingKey, signature)) {
    throw new Error('the release signature does not match its checksums')
  }
  const sha256 = createHash('sha256').update(archive).digest('hex')
  if (!sums.toString('utf8').split('\n').includes(`${sha256}  ${archiveName}`)) {
    throw new Error(`${archiveName} does not match the signed checksums`)
  }
  if (sha256 !== pinnedSha256) {
    throw new Error(`${archiveName} is not the pinned build`)
  }
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_LIMIT_MS) })
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

/** Downloads a pinned release into a new `directory` and returns its program's path once verified. */
async function downloadPiBolt({ version, platform, directory }) {
  const { repository, signingKey, releases } = readPins()
  const release = releases.find((entry) => entry.version === version)
  const pinnedSha256 = release?.archives[platform]
  if (!pinnedSha256) {
    throw new Error(`Pi-Bolt ${version} for ${platform} is not pinned`)
  }
  if (existsSync(directory)) {
    throw new Error('the download needs a folder that does not exist yet')
  }
  const archiveName = `pi-bolt-${platform}.tar.gz`
  const base = `${repository}/releases/download/${release.tag}`
  const [archive, sums, signature] = await Promise.all(
    [archiveName, 'SHA256SUMS', 'SHA256SUMS.sig'].map((name) => download(`${base}/${name}`))
  )
  verifyArchive({ archiveName, archive, sums, signature, signingKey, pinnedSha256 })
  mkdirSync(directory, { recursive: true })
  const file = path.join(directory, archiveName)
  writeFileSync(file, archive)
  await promisify(execFile)('tar', ['-xzf', file, '-C', directory])
  return path.join(directory, `pi-bolt-${platform}`, 'pi')
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [version, platform, directory] = process.argv.slice(2)
  if (!directory) {
    throw new Error('usage: download-pi-bolt-release.mjs <version> <platform> <new folder>')
  }
  console.log(await downloadPiBolt({ version, platform, directory: path.resolve(directory) }))
}
