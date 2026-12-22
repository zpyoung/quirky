import { act } from 'react'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk as rpcReply, rpcTestClient } from '../test-support/rpc-test-client'
import { describe, expect, it } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'

import { useMobilePrAiTriage } from './use-mobile-pr-ai-triage'

const LAUNCH_CAPABILITIES = [
  'agent.launch.v2',
  'agent.launch.replay.v1',
  'agent.launch.replay-required.v1'
]

function launched(promptOutcome: string): RpcResponse {
  return rpcReply({
    outcome: { kind: 'terminal', handle: 'term-1' },
    worktreeId: 'wt-1',
    receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: 'd' },
    prompt: { delivery: 'submit', outcome: promptOutcome }
  })
}

function hostClient(promptOutcome = 'not-delivered') {
  return rpcTestClient((method) => {
    if (method === 'repo.list') {
      return rpcReply({ repos: [{ id: 'wt-1' }] })
    }
    if (method === 'settings.get') {
      return rpcReply({ settings: { defaultTuiAgent: 'codex' } })
    }
    if (method === 'preflight.detectAgents') {
      return rpcReply(['codex'])
    }
    return launched(promptOutcome)
  })
}

function mount(client: RpcClient | null, connState: ConnectionState = 'connected') {
  return mountHook(useMobilePrAiTriage, {
    client,
    connState,
    worktreeId: 'wt-1',
    workspaceLabel: 'feature-login',
    hostCapabilities: LAUNCH_CAPABILITIES,
    hostStatusPending: false,
    hostStatusReadable: true
  })
}

describe('useMobilePrAiTriage', () => {
  it('shows an undelivered prompt only under the button that launched it', async () => {
    const triage = mount(hostClient())
    await act(async () => {
      await triage.current.launch('fix-checks', () => 'fix the failing checks')
    })
    expect(triage.current.noticeFor('fix-checks')).toMatchObject({
      error: "The agent started, but the prompt wasn't sent."
    })
    expect(triage.current.noticeFor('fix-checks').undeliveredPrompt).toContain(
      'fix the failing checks'
    )
    expect(triage.current.noticeFor('fix-checks').success).toBeNull()
    expect(triage.current.noticeFor('resolve-conflicts')).toEqual({
      success: null,
      error: null,
      warning: null,
      undeliveredPrompt: null
    })
  })

  it('confirms a launch that delivered its prompt under the tapped button, naming the workspace', async () => {
    const triage = mount(hostClient('handed-to-terminal'))
    await act(async () => {
      await triage.current.launch('resolve-conflicts', () => 'resolve the conflicts')
    })
    expect(triage.current.noticeFor('resolve-conflicts')).toEqual({
      success: 'Agent started in feature-login',
      error: null,
      warning: null,
      undeliveredPrompt: null
    })
    expect(triage.current.noticeFor('fix-checks').success).toBeNull()
  })

  it('shows a refusal before launch only under the tapped button', async () => {
    const triage = mount(null, 'disconnected')
    await act(async () => {
      await triage.current.launch('resolve-conflicts', () => 'resolve')
    })
    expect(triage.current.noticeFor('resolve-conflicts').error).toBe('Waiting for desktop…')
    expect(triage.current.noticeFor('fix-checks').error).toBeNull()
  })
})
