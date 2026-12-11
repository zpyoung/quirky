import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  QUIRKYD_MOBILE_WEB_MANIFEST,
  QUIRKYD_SERVER_TARGET_FILENAME,
  QUIRKYD_PARCEL_WATCHER_ARTIFACTS,
  QUIRKYD_STANDALONE_FILENAME,
  QUIRKYD_VERSION,
  quirkydArtifactFilenames,
  quirkydMobileWebAssetFilenames,
  quirkydStandaloneArtifactFilenames
} from '../../shared/quirkyd-artifacts'
import { COMPAT_SERVER_TARGETS, SERVER_TARGETS } from '../../shared/node-runtime-pin'
import { quirkydAgentBrowserNativeName } from '../../shared/quirkyd-agent-browser-name'

/** Hash installed bytes in the build's order; a version marker is not proof of delivery. */
export async function readQuirkydArtifactIdentity(directory: string): Promise<string> {
  const hash = createHash('sha256')
  for (const filename of await listQuirkydArtifactFilenames(directory)) {
    for await (const chunk of createReadStream(join(directory, filename))) {
      hash.update(chunk)
    }
  }
  return `${QUIRKYD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}

/** The installed files the artifact identity covers, in the build's order. */
export async function listQuirkydArtifactFilenames(directory: string): Promise<string[]> {
  const target = z
    .enum([...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS])
    .parse((await readFile(join(directory, QUIRKYD_SERVER_TARGET_FILENAME), 'utf8')).trim())
  const platform = target.startsWith('win32-')
    ? 'win32'
    : target.startsWith('darwin-')
      ? 'darwin'
      : 'linux'
  const browser = quirkydAgentBrowserNativeName(
    platform,
    target.split('-')[1] ?? '',
    target.endsWith('-musl') ? 'musl' : 'glibc'
  )
  const assets = quirkydMobileWebAssetFilenames(
    await readFile(join(directory, QUIRKYD_MOBILE_WEB_MANIFEST), 'utf8')
  )
  const filenames = existsSync(join(directory, QUIRKYD_STANDALONE_FILENAME))
    ? quirkydStandaloneArtifactFilenames(
        target,
        assets,
        QUIRKYD_PARCEL_WATCHER_ARTIFACTS.some((filename) => existsSync(join(directory, filename)))
      )
    : quirkydArtifactFilenames(target, assets)
  if (existsSync(join(directory, browser))) {
    filenames.push(browser)
  }
  return filenames
}
