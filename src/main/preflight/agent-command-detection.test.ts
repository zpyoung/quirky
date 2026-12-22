import { describe, expect, it, vi } from 'vitest'

const { detectInstallDirs } = vi.hoisted(() => ({
  detectInstallDirs: vi.fn((_commands: readonly string[]) => new Set<string>())
}))

vi.mock('../../shared/local-agent-install-dir-detection', () => ({
  detectCommandsInInstallDirs: detectInstallDirs
}))
vi.mock('../ipc/preflight-command-exec', () => ({
  isCommandOnPath: vi.fn(async () => false)
}))

import { detectAgentCommandsOnHost } from './agent-command-detection'

describe('detectAgentCommandsOnHost install-dir fallback', () => {
  it('searches the install dirs for commands missing from PATH', async () => {
    await detectAgentCommandsOnHost(['codex'])
    expect(detectInstallDirs).toHaveBeenCalledWith(['codex'])
  })
})
