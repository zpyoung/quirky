// Admits the Mercury signed-qualification lane only for a checkout whose parsed, validated runtime
// pin is a signed release this host can run, whose owner approval names that same tag, and whose
// fork release is published with the archive and manifest the pin names. A push run must be a
// fast-forward of the #1035 branch that changes only the approval, so the tested head is the
// reviewed pin plus its approval. Writes
// the pinned tag and version to $GITHUB_OUTPUT. Fork release assets are public. GH_TOKEN, when set,
// goes only to the GitHub API's release record, never to an asset download, whose digest is the
// authority.
//
// usage: pnpm exec tsx config/scripts/mercury-signed-qualification-gate.mts [<branch> <before> <after>]
//        pnpm exec tsx config/scripts/mercury-signed-qualification-gate.mts --rehearse
// --rehearse runs every pin and published-asset check but not the approval or push checks, and
// writes no outputs, so it can never admit the lane.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  MERCURY_QUALIFIED_MANIFEST_SHA256,
  MERCURY_QUALIFIED_RELEASE
} from '../../src/main/mercury/mercury-qualified-release'
import { mercuryRolloutApproval } from '../../src/main/mercury/mercury-rollout-approval'
import {
  MercuryManifestSchema,
  mercuryIncompatibility
} from '../../src/main/mercury/mercury-runtime-release'

const APPROVAL_FILE = 'src/main/mercury/mercury-rollout-approval.ts'
const APPROVAL_BRANCH = 'mercury/1007-migration'
const MANIFEST_ASSET = 'mercury-manifest.json'
const SHA = /^[0-9a-f]{40}$/

function refuse(reason: string): never {
  console.error(`::error::${reason}`)
  console.error('The signed-qualification lane needs a signed, approved Mercury pin (QRK-798).')
  process.exit(1)
}

function checkPush(branch: string, before: string, after: string): void {
  if (!SHA.test(before) || !SHA.test(after)) {
    refuse('a push run names its before and after commits')
  }
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', before, after])
  } catch {
    refuse('the push is not a fast-forward')
  }
  if (branch !== APPROVAL_BRANCH) {
    refuse(`a push run qualifies only ${APPROVAL_BRANCH}, not ${branch}`)
  }
  const changed = execFileSync('git', ['diff', '--name-only', before, after], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
  if (changed.length !== 1 || changed[0] !== APPROVAL_FILE) {
    refuse(
      `a push to ${branch} changes only ${APPROVAL_FILE}; this one changed ${changed.join(', ')}`
    )
  }
}

async function download(url: string, api = false): Promise<Buffer> {
  const token = process.env.GH_TOKEN
  const headers: Record<string, string> =
    api && token ? { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } : {}
  const response = await fetch(url, { redirect: 'follow', headers })
  if (!response.ok) {
    refuse(`${url} answered ${response.status}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

const rehearsal = process.argv[2] === '--rehearse'
const [branch, before, after] = rehearsal ? [] : process.argv.slice(2)
if (branch !== undefined) {
  checkPush(branch, before ?? '', after ?? '')
}

const release = MERCURY_QUALIFIED_RELEASE
if (release === null) {
  refuse('this build pins no signed Mercury release that parses and validates')
}
const { version: quirkyVersion } = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')))
const incompatible = mercuryIncompatibility(release, {
  platform: 'darwin',
  arch: 'arm64',
  quirkyVersion
})
if (incompatible !== null) {
  refuse(`the pinned release can't run on macOS arm64 at ${quirkyVersion}: ${incompatible}`)
}
const approval = mercuryRolloutApproval(release)
if (approval === null && !rehearsal) {
  refuse(`no owner approval names the pinned release ${release.tag}`)
}

const { manifest } = release
const published = z
  .object({
    draft: z.boolean(),
    assets: z.array(
      z.object({ name: z.string(), size: z.number(), browser_download_url: z.string() })
    )
  })
  .parse(
    JSON.parse(
      (
        await download(
          `https://api.github.com/repos/${manifest.fork.repository}/releases/tags/${encodeURIComponent(release.tag)}`,
          true
        )
      ).toString('utf8')
    )
  )
if (published.draft) {
  refuse(`the fork release ${release.tag} is still a draft`)
}
const asset = (name: string) => {
  const found = published.assets.find((entry) => entry.name === name)
  return found ?? refuse(`the fork release ${release.tag} has no ${name}`)
}
const archive = asset(manifest.archive.name)
const archiveBytes = await download(archive.browser_download_url)
const archiveSha256 = createHash('sha256').update(archiveBytes).digest('hex')
if (archiveBytes.length !== manifest.archive.size || archiveSha256 !== manifest.archive.sha256) {
  refuse(`the published ${manifest.archive.name} doesn't match the pinned size and digest`)
}
const manifestBytes = await download(asset(MANIFEST_ASSET).browser_download_url)
if (
  createHash('sha256').update(manifestBytes).digest('hex') !== MERCURY_QUALIFIED_MANIFEST_SHA256
) {
  refuse(`the published ${MANIFEST_ASSET} doesn't match the pinned digest`)
}
const publishedManifest = MercuryManifestSchema.safeParse(
  JSON.parse(manifestBytes.toString('utf8'))
)
if (!publishedManifest.success || !isDeepStrictEqual(publishedManifest.data, manifest)) {
  refuse(`the published ${MANIFEST_ASSET} differs from the pinned manifest`)
}

if (rehearsal || approval === null) {
  console.log(
    `rehearsal: signed release ${release.tag} (${manifest.version}) is published as pinned`
  )
  process.exit(0)
}
console.log(`signed release ${release.tag} (${manifest.version}) approved for ${approval.stage}`)
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `tag=${release.tag}\nversion=${manifest.version}\nstage=${approval.stage}\n`
  )
}
