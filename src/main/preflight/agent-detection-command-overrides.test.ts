import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectInstalledAgents } from './agent-detection'

describe('detectInstalledAgents command overrides', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'quirky agent override '))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('lists an agent outside PATH only when its override executable exists', async () => {
    const executable = path.join(dir, 'ante')
    await writeFile(executable, '#!/bin/sh\n')
    await chmod(executable, 0o755)

    await expect(
      detectInstalledAgents(undefined, { agentCmdOverrides: { ante: `"${executable}"` } })
    ).resolves.toContain('ante')
    await expect(
      detectInstalledAgents(undefined, {
        agentCmdOverrides: { ante: `"${path.join(dir, 'missing', 'ante')}"` }
      })
    ).resolves.not.toContain('ante')
  })
})
