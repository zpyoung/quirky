import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ exec: vi.fn() }))
vi.mock('../ipc/preflight-command-exec', () => ({
  execCommandInWslOrThrow: vi.fn(),
  execLocalPreflightCommandOrThrow: mocks.exec,
  findRunnableLocalCommand: async (command: string) => ({
    status: 'available',
    binary: `/bin/${command}`
  }),
  isCommandAvailable: vi.fn()
}))
vi.mock('../ipc/agent-detection-shell-path', () => ({
  hydrateShellPathForAgentDetection: async () => {}
}))

import { _resetPreflightCache, runPreflightCheck } from './agent-detection'

afterEach(() => {
  _resetPreflightCache()
  mocks.exec.mockReset()
})

it('asks the glab auth probe to run through the Settings proxy', async () => {
  mocks.exec.mockResolvedValue({ stdout: '', stderr: '' })

  const status = await runPreflightCheck(true)

  const glabCall = mocks.exec.mock.calls.find(([binary]) => binary === '/bin/glab')
  expect(glabCall?.[2]).toMatchObject({ configuredProxy: true })
  expect(status.glab).toEqual({ installed: true, authenticated: true })
})
