import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { publishReleaseCheckout } from './release-checkout-publication'

it('reuses a prepared checkout only for its published commit and intact wire surface', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'quirky-prepared-release-'))
  try {
    const root = join(scratch, 'release')
    const source = 'src/shared/terminal-stream-protocol.ts'
    const checkout = {
      root,
      ref: 'v1.0.0',
      commit: 'a'.repeat(40),
      populateStaging: async (staging: string) => {
        await mkdir(join(staging, 'src', 'shared'), { recursive: true })
        await writeFile(join(staging, source), 'export const historical = true\n')
      }
    }
    await publishReleaseCheckout(checkout)
    const prepared = { ...checkout, requirePrepared: true }
    await expect(publishReleaseCheckout({ ...prepared, commit: 'b'.repeat(40) })).rejects.toThrow(
      'was not prepared'
    )
    await publishReleaseCheckout(prepared)
    expect(await readFile(join(root, source), 'utf8')).toBe('export const historical = true\n')
    await rm(join(root, source))
    await expect(publishReleaseCheckout(prepared)).rejects.toThrow('was not prepared')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
