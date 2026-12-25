// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PI_BOLT_AGENT_ID } from '../../../../../shared/plugins/pi-bolt-agent-id'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { ConsultController } from './use-consult'

const openTab = vi.hoisted(() => vi.fn())
vi.mock('@/lib/structured-agent-session-launch-surface', () => ({
  openStructuredAgentSessionProvisionalTab: openTab
}))
vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: async () => ({ ok: true })
}))

import { useConsultTurnEnv } from './use-consult-turn-env'

const target: RuntimeClientTarget = { kind: 'local' }
const fulfilled = async () => true
const consult: ConsultController = {
  served: true,
  actions: {
    ownerSend: fulfilled,
    debateStart: fulfilled,
    retry: fulfilled,
    stopPeer: fulfilled,
    startFresh: fulfilled,
    markOpen: fulfilled,
    resolve: fulfilled,
    continueToLead: fulfilled,
    debateControl: fulfilled,
    destinations: async () => [],
    exportDebate: async () => null
  }
}

it('opens the session of a peer that a plugin runs', () => {
  const { result } = renderHook(() =>
    useConsultTurnEnv({
      consult,
      target,
      journalItems: [],
      worktreeId: 'worktree-1',
      tabId: 'tab-1',
      chatLabel: 'Retries',
      leadLabel: 'Pi-Bolt'
    })
  )

  result.current?.openPeerSession('peer-1', {
    name: 'Investigate: the limit',
    agent: PI_BOLT_AGENT_ID
  })

  expect(openTab).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: 'peer-1', agent: PI_BOLT_AGENT_ID, afterTabId: 'tab-1' })
  )
})
