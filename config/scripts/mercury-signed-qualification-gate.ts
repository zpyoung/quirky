// Admits the Mercury signed-qualification lane only for a checkout whose parsed, validated runtime
// pin is a signed release this host can run and whose owner approval names that same tag. A push
// run must change only the approval, so the tested head is the reviewed pin plus its approval.
// Writes the pinned tag and version to $GITHUB_OUTPUT for the jobs that install it.
//
// usage: pnpm exec tsx config/scripts/mercury-signed-qualification-gate.ts [<before> <after>]

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { MERCURY_QUALIFIED_RELEASE } from '../../src/main/mercury/mercury-qualified-release'
import { mercuryRolloutApproval } from '../../src/main/mercury/mercury-rollout-approval'
import { mercuryIncompatibility } from '../../src/main/mercury/mercury-runtime-release'

const APPROVAL_FILE = 'src/main/mercury/mercury-rollout-approval.ts'
const HOST = { platform: 'darwin', arch: 'arm64' } as const

function refuse(reason: string): never {
  console.error(`::error::${reason}`)
  console.error('The signed-qualification lane needs a signed, approved Mercury pin (QRK-798).')
  process.exit(1)
}

const [before, after] = process.argv.slice(2)
if (before !== undefined) {
  if (!/^[0-9a-f]{40}$/.test(before) || !/^[0-9a-f]{40}$/.test(after ?? '')) {
    refuse('a push run names its before and after commits')
  }
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', before, after ?? ''])
  } catch {
    refuse('the push is not a fast-forward')
  }
  const changed = execFileSync('git', ['diff', '--name-only', before, after ?? ''], {
    encoding: 'utf8'
  })
    .split('\n')
    .filter(Boolean)
  if (changed.length !== 1 || changed[0] !== APPROVAL_FILE) {
    refuse(`a push run changes only ${APPROVAL_FILE}; this one changed ${changed.join(', ')}`)
  }
}

const release = MERCURY_QUALIFIED_RELEASE
if (release === null) {
  refuse('this build pins no signed Mercury release that parses and validates')
}
const { version: quirkyVersion } = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')))
const host = { ...HOST, quirkyVersion }
const incompatible = mercuryIncompatibility(release, host)
if (incompatible !== null) {
  refuse(`the pinned release can't run on macOS arm64: ${JSON.stringify(incompatible)}`)
}
const approval = mercuryRolloutApproval(release)
if (approval === null) {
  refuse(`no owner approval names the pinned release ${release.tag}`)
}

console.log(
  `signed release ${release.tag} (${release.manifest.version}) approved for ${approval.stage}`
)
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `tag=${release.tag}\nversion=${release.manifest.version}\nstage=${approval.stage}\n`
  )
}
