// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMemo } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { usePluginPanelDialogStore } from '@/store/plugin-panel-dialog'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { makeWorktree, TEST_REPO } from '@/store/slices/worktrees-slice-test-fixtures'
import type { PluginHostListEntry } from '../../../../../preload/api-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { ChatTurn } from '../chat-turns'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'
import { TurnItemRows } from './Turn'
import { useChatCapture } from './use-chat-capture'

const MAIN = 'repo1::/repo1'
const ANSWER = 'Use a token bucket. It allows short bursts.'
const library: PluginHostListEntry = {
  pluginKey: 'lab.library',
  consentFingerprint: null,
  generation: 'g1',
  name: 'Library',
  version: '1.0.0',
  publisher: 'lab',
  status: 'idle',
  hasWorker: true,
  restarts: 0,
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  projectScopes: ['project:repo:repo1'],
  capabilities: [],
  panels: [{ id: 'main', title: 'Library', location: 'main', tabKey: 'plugin:lab.library/main' }],
  commands: [],
  captureReview: { panel: 'main', title: 'Save to Library', recordsFrom: [] }
}
const turn: ChatTurn = {
  key: 'turn-1',
  at: 0,
  startedAt: 0,
  user: null,
  blocks: [{ type: 'prose', itemId: 'answer-1', text: ANSWER, streaming: false }],
  end: null,
  agent: 'claude',
  beforeSwitch: false,
  switched: false,
  laterTurns: 0,
  recordRunning: false,
  turnId: null
}
const offerCapture = vi.fn()

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const REMOTE: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }

function Chat({ target }: { target: RuntimeClientTarget }) {
  const capture = useChatCapture({
    sessionId: 'chat-1',
    target,
    worktreeId: MAIN,
    chatName: 'Rate limits'
  })
  const env = useMemo<ChatTurnEnv>(
    () => ({
      sessionId: 'chat-1',
      target,
      roster: new Map(),
      rewind: undefined,
      answerableAskIds: new Set(),
      respond: async () => undefined,
      cancelAsk: () => {},
      markdown: { assets: undefined, onOpenLink: () => {} },
      onOpenPlan: undefined,
      onOpenVisual: undefined,
      onSendComments: undefined,
      hostServesV1ChatMethods: true,
      capture
    }),
    [capture, target]
  )
  return (
    <TooltipProvider>
      <ChatTurnEnvContext.Provider value={env}>
        <TurnItemRows turn={turn} turnEnded />
      </ChatTurnEnvContext.Provider>
    </TooltipProvider>
  )
}

beforeEach(() => {
  offerCapture.mockReset().mockRejectedValue(new Error('stop before the dialog opens'))
  vi.stubGlobal('api', { plugins: { offerCapture } })
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    repos: [TEST_REPO],
    worktreesByRepo: {
      repo1: [makeWorktree({ id: MAIN, repoId: 'repo1', path: '/repo1', hostId: 'local' })]
    }
  })
  usePluginPanelDialogStore.setState({ request: null })
  usePluginPanelsStore.getState().setPlugins([library])
})
afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
  vi.unstubAllGlobals()
})

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save to Library' }))
const offered = () => offerCapture.mock.lastCall?.[0]

it('offers the whole answer, or only the part of it that is selected', async () => {
  render(<Chat target={LOCAL} />)
  save()
  expect(offered()).toEqual({
    pluginKey: 'lab.library',
    offer: {
      title: 'Rate limits',
      source: { kind: 'chat', sessionId: 'chat-1', part: { kind: 'message', id: 'answer-1' } },
      text: ANSWER
    }
  })

  await vi.waitFor(() => {
    const range = document.createRange()
    const text = screen.getByText(ANSWER).firstChild ?? document.body
    range.setStart(text, 0)
    range.setEnd(text, 'Use a token bucket.'.length)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    save()
    expect(offered().offer.text).toBe('Use a token bucket.')
  })
})

it('offers nothing for a chat on another host, or outside the projects the plugin may use', () => {
  const { unmount } = render(<Chat target={REMOTE} />)
  expect(screen.queryByRole('button', { name: 'Save to Library' })).toBeNull()
  unmount()
  usePluginPanelsStore.getState().setPlugins([{ ...library, projectScopes: ['folder:notes'] }])
  render(<Chat target={LOCAL} />)
  expect(screen.queryByRole('button', { name: 'Save to Library' })).toBeNull()
})
