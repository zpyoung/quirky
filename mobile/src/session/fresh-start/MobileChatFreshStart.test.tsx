import { createElement } from 'react'
import { act, type ReactTestInstance } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { FreshStartPreview } from '../../../../src/shared/fresh-start'
import { mountTreeAsync } from '../../test-support/mounted-react'
import type { RpcClient } from '../../transport/rpc-client'
import type { MobileSessionTab } from '../mobile-session-route-types'
import {
  hostNodes,
  pressableWithText,
  textIn
} from '../mobile-native-chat-message-row.test-fixture'
import { MobileChatFreshStart } from './MobileChatFreshStart'

vi.mock('react-native', async () =>
  (await import('../../test-support/native-module-stubs')).reactNativeStub()
)
vi.mock('react-native-safe-area-context', async () =>
  (await import('../../test-support/native-module-stubs')).safeAreaStub({ top: 24, bottom: 16 })
)
vi.mock('../../components/mounted-bottom-drawer', () => ({ MountedBottomDrawer: 'MountedDrawer' }))

const PREVIEW: FreshStartPreview = {
  ok: true,
  previewId: 'preview-1',
  isWorking: false,
  kept: [
    { id: 'm', kind: 'request', text: 'Fix the timeout.', standing: 'approved' },
    { id: 'c', kind: 'check', text: 'Unit tests', standing: 'failed' }
  ],
  left: [{ kind: 'agent-messages', count: 4 }],
  corrections: { remaining: 0 }
}

/** The phone on a chat whose computer answers `answers` in turn; an error is a lost answer. */
async function openChat(answers: unknown[]) {
  const starts: unknown[] = []
  const sendRequest = async (method: string, params: unknown) => {
    if (method === 'agentSession.freshStart') {
      starts.push(params)
    }
    const answer = answers.shift()
    if (answer instanceof Error) {
      throw answer
    }
    return { ok: true, result: answer }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kind and the chat of a tab are read before it is handed on.
  const tab = { type: 'agent-session', sessionId: 'chat-2' } as unknown as MobileSessionTab
  const place = { generation: 1 }
  const switchTab = vi.fn()
  const reportError = vi.fn()
  const { root } = await mountTreeAsync(
    createElement(MobileChatFreshStart, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fresh start only sends requests.
      client: { sendRequest } as unknown as RpcClient,
      sessionId: 'chat-1',
      connected: true,
      getGeneration: () => place.generation,
      fetchTabs: async () => undefined,
      getTabs: () => [tab],
      switchTab,
      reportError
    })
  )
  return { root, starts, place, tab, switchTab, reportError }
}

const press = (root: ReactTestInstance, label: string): Promise<void> =>
  act(async () => {
    const found = root.findAll(
      (node) => String(node.type) === 'Pressable' && textIn(node).includes(label)
    )
    found.at(-1)!.props.onPress()
  })

it('shows what is kept and left before it starts anything', async () => {
  const { root, starts } = await openChat([
    { ...PREVIEW, endingLimits: ['time', 'of-a-newer-host'] }
  ])
  await press(root, 'Start fresh')
  const said = textIn(root).join('\n')
  for (const words of [
    'Your request\nFix the timeout.',
    'Check · Failed\nUnit tests',
    'Agent messages: 4',
    'This chat’s time limit ends with it. The new chat has none.',
    'Automatic corrections left for this request: 0. A new chat adds none.'
  ]) {
    expect(said).toContain(words)
  }
  expect(starts).toEqual([])
})

it('lets the person read a long message whole before they agree', async () => {
  const text = 'Fix the timeout. '.repeat(40)
  const { root } = await openChat([
    { ...PREVIEW, kept: [{ id: 'm', kind: 'request', text, standing: 'approved' }] }
  ])
  await press(root, 'Start fresh')
  const linesShown = () =>
    hostNodes(root, 'Text').find((node) => textIn(node).includes(text))!.props.numberOfLines
  expect(linesShown()).toBe(3)
  await press(root, 'Show more')
  expect(linesShown()).toBeUndefined()
  expect(pressableWithText(root, 'Show less')).toBeDefined()
})

it('asks about a lost answer with the same press, then moves to the new chat', async () => {
  const { root, starts, tab, switchTab } = await openChat([
    PREVIEW,
    new Error('lost'),
    { ok: true, sessionId: 'chat-2', agent: 'pi' }
  ])
  await press(root, 'Start fresh')
  await act(async () => {
    hostNodes(root, 'TextInput')[0]!.props.onChangeText('Leave the retries.')
  })
  await press(root, 'Start fresh')
  expect(pressableWithText(root, 'Check again')).toBeDefined()
  expect(switchTab).not.toHaveBeenCalled()

  await press(root, 'Check again')
  expect(switchTab).toHaveBeenCalledExactlyOnceWith(tab)
  expect(starts).toHaveLength(2)
  expect(starts[0]).toMatchObject({ previewId: 'preview-1', note: 'Leave the retries.' })
  expect(starts[1]).toEqual(starts[0])
})

it('leaves the person where they went meanwhile', async () => {
  const chat = await openChat([PREVIEW, { ok: true, sessionId: 'chat-2', agent: 'pi' }])
  await press(chat.root, 'Start fresh')
  const pressed = press(chat.root, 'Start fresh')
  chat.place.generation = 2
  await pressed
  expect(chat.switchTab).not.toHaveBeenCalled()
  expect(chat.reportError).not.toHaveBeenCalled()
})
