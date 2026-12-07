import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../src/shared/agent-session-wire'
import type { RpcClient } from '../transport/rpc-client'
import { useMobileStructuredSessionOptionStamp } from './use-mobile-structured-session-option-stamp'

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function peerSummary(peerRetiredAt?: number): AgentSessionStatusSummary {
  return {
    sessionId: 'peer',
    workspaceId: 'workspace-1',
    agent: 'codex',
    status: 'idle',
    latestPrompt: '',
    updatedAt: 1,
    ...(peerRetiredAt === undefined ? {} : { peerRetiredAt })
  }
}

// a peer tab open beside the lead learns of a Start fresh from the lead's card through this stamp
it("moves when the host retires the chat's peer session, so its options are read again", async () => {
  let push: (value: unknown) => void = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reaches the client only through subscribe and onStateChange.
  const client = {
    subscribe: vi.fn((_method: string, _params: unknown, onData: (value: unknown) => void) => {
      push = onData
      return () => {}
    }),
    onStateChange: () => () => {}
  } as unknown as RpcClient
  const stamps: string[] = []
  function Harness(): null {
    stamps.push(useMobileStructuredSessionOptionStamp({ client, sessionId: 'peer', enabled: true }))
    return null
  }
  await act(async () => {
    renderer = create(createElement(Harness))
  })
  await act(async () => push({ type: 'status', session: peerSummary() }))
  const live = stamps.at(-1)

  await act(async () => push({ type: 'status', session: peerSummary(7) }))

  expect(stamps.at(-1)).not.toBe(live)
})
