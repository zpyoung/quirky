import { describe, expect, it, vi } from 'vitest'
import {
  decideWorkerStartMode,
  resolveWorkerStartModeOnHost
} from './orchestration-worker-start-mode'

const mode = decideWorkerStartMode({ params: { agent: 'claude', surface: 'chat' } })

describe('host support evidence', () => {
  it('refuses a chat worker whether the host is unanswered or explicitly refuses, without creating a session', async () => {
    const getStructuredAgentSessionCreateSupport = vi
      .fn()
      .mockRejectedValue(new Error('disconnected'))
    const runtime = { getStructuredAgentSessionCreateSupport }
    await expect(
      resolveWorkerStartModeOnHost(runtime, mode, 'workspace-1', 'claude')
    ).rejects.toThrow('the execution host has not established structured session support')
    expect(getStructuredAgentSessionCreateSupport).toHaveBeenCalledWith('id:workspace-1', 'claude')
    getStructuredAgentSessionCreateSupport.mockResolvedValue({ supported: false })
    await expect(
      resolveWorkerStartModeOnHost(runtime, mode, 'workspace-1', 'claude')
    ).rejects.toThrow('the execution host cannot create one here')
  })
})
