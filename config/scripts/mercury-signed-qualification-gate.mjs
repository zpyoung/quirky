// Refuses the Mercury signed-qualification lane unless this checkout pins a signed release and
// records the owner's approval of it. Reads the two source constants as written, so a lane on an
// unsigned build fails here by name instead of passing with its cases skipped.
//
// usage: node config/scripts/mercury-signed-qualification-gate.mjs

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const CONSTANTS = [
  [
    'src/main/mercury/mercury-qualified-release.ts',
    'QUALIFIED_RELEASE',
    'a signed Mercury release'
  ],
  [
    'src/main/mercury/mercury-rollout-approval.ts',
    'ROLLOUT_APPROVAL',
    "the owner's rollout approval"
  ]
]

const missing = CONSTANTS.flatMap(([file, name, what]) => {
  const source = readFileSync(REPO + file, 'utf8')
  const declared = new RegExp(`^const ${name}: unknown = (.*)$`, 'm').exec(source)
  if (!declared) {
    return [`${file}: no \`const ${name}: unknown = …\` declaration to read`]
  }
  return declared[1].trim() === 'null'
    ? [`${file}: ${name} is null, so this build has no ${what}`]
    : []
})

if (missing.length > 0) {
  for (const reason of missing) {
    console.error(`::error::${reason}`)
  }
  console.error(
    'The signed-qualification lane runs only on a build pinned to a signed, approved release (QRK-798).'
  )
  process.exit(1)
}
console.log('signed release and rollout approval are pinned')
