import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it.skipIf(process.platform !== 'darwin')(
  'evaluates the Team ID requirement against signed code',
  () => {
    const verifier = fileURLToPath(
      new URL('../../../config/scripts/macos-team-signature.cjs', import.meta.url)
    )
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        'require(process.argv[1]).assertMacTeamSignatures("TESTTEAM01", ["/usr/bin/true"])',
        verifier
      ],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }
    )

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/code failed to satisfy specified code requirement/i)
  }
)
