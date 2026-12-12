import { describe, expect, it, vi } from 'vitest'
import { resolveGenerationTarget } from './first-work-generation-target'

const prepare = vi.hoisted(() => vi.fn())

vi.mock('../text-generation/commit-message-agent-environment', () => ({
  prepareLocalCommitMessageAgentEnv: prepare
}))

describe('first-work generation target', () => {
  it('runs in the folder it prepared the environment for', async () => {
    prepare.mockResolvedValueOnce({ ok: true, env: { MARKER: 'folder-env' } })
    const resolvers = { resolveBaseEnvironment: async () => ({}) }

    expect(
      await resolveGenerationTarget('/workspace/folder', 'codex', {
        getAgentEnvResolvers: () => resolvers
      })
    ).toEqual({ kind: 'local', cwd: '/workspace/folder', env: { MARKER: 'folder-env' } })
    expect(prepare).toHaveBeenCalledWith('codex', resolvers, undefined, '/workspace/folder')
  })

  it('has no target when the environment cannot be prepared', async () => {
    prepare.mockResolvedValueOnce({ ok: false, error: 'unavailable' })

    expect(
      await resolveGenerationTarget('/workspace/folder', 'codex', {
        getAgentEnvResolvers: () => undefined
      })
    ).toBeNull()
  })
})
