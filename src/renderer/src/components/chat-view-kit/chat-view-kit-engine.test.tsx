// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import type * as LaunchRegistry from '@/lib/structured-agent-session-launch-registry'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/structured-agent-session-read-owner'
import { fakeHost } from '../native-chat/use-structured-agent-session-fake-host.test-support'
import type { ComposerProps } from '../chat/composer/composer-types'
import { ChatComposer } from './chat-view-kit'
import { ChatViewKitProvider } from './ChatViewKitProvider'

const mocks = vi.hoisted(() => ({ switchEngine: vi.fn() }))

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})
vi.mock('@/lib/structured-agent-session-launch-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof LaunchRegistry>()),
  useStructuredAgentSessionLaunchDraft: () => true
}))
vi.mock('@/lib/structured-agent-session-draft-launch', () => ({
  switchStructuredDraftEngine: mocks.switchEngine
}))
vi.mock('@/lib/runnable-chat-engines', () => ({ listRunnableChatEngines: () => ['claude'] }))
vi.mock('@/lib/agent-detection-target-inventory', () => ({
  readDetectedAgentsForWorktree: () => []
}))
vi.mock('@/components/native-chat/use-native-chat-tab-owner', () => ({
  useNativeChatTabOwnerWorktreeId: () => 'wt-1'
}))
vi.mock('../chat/panels/ChatHostMcp', () => ({ ChatHostMcp: () => null }))
vi.mock('../chat/composer/Composer', () => ({
  Composer: (props: ComposerProps) => (
    <button type="button" onClick={() => props.engineChoice?.onPick('claude')}>
      Pick
    </button>
  )
}))

let sessions = 0

function open(agent: string): void {
  sessions += 1
  render(
    <TooltipProvider>
      <ChatViewKitProvider
        View={() => <ChatComposer />}
        tabId="tab-1"
        sessionId={`engine-${sessions}`}
        target={{ kind: 'local' }}
        agent={agent}
        isVisible
        isFocusedGroup
      />
    </TooltipProvider>
  )
}

describe('a draft chat’s engine in a view', () => {
  beforeEach(() => {
    mocks.switchEngine.mockReset()
    fakeHost.start({})
  })
  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    localStorage.clear()
  })

  it('switches once for one pick', async () => {
    open('claude')

    fireEvent.click(await screen.findByRole('button', { name: 'Pick' }))

    expect(mocks.switchEngine).toHaveBeenCalledTimes(1)
  })

  it('switches once off an engine this workspace can’t run', async () => {
    open('codex')
    await screen.findByRole('button', { name: 'Pick' })

    await waitFor(() => expect(mocks.switchEngine).toHaveBeenCalled())
    expect(mocks.switchEngine).toHaveBeenCalledTimes(1)
    expect(mocks.switchEngine).toHaveBeenCalledWith(expect.objectContaining({ engine: 'claude' }))
  })
})
