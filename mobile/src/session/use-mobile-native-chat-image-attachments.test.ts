import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAgentTuiClearInputForText } from '../../../src/shared/agent-tui-input-clear'
import { mountHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { deferredPromise } from '../test-support/deferred-promise'
import { resetMobileNativeChatStaleInputForTests } from './mobile-native-chat-stale-input'
import { resetMobileNativeChatTerminalWritesForTests } from './mobile-native-chat-terminal-write-lock'
import { useMobileNativeChatImageAttachments } from './use-mobile-native-chat-image-attachments'

// Stubbed at the seam the hook holds; importing the picker module would load Flow syntax vite cannot parse.
const pick = vi.hoisted(() => vi.fn())
vi.mock('../platform/media-picker', () => ({ useMediaPicker: () => ({ pickImages: pick }) }))

type HookArgs = Parameters<typeof useMobileNativeChatImageAttachments>[0]

const METHOD_NOT_FOUND = rpcFail('no', 'method_not_found')
const SENT = rpcOk({ send: { accepted: true } })
const SEND_REJECTED = rpcOk({ send: { accepted: false } })
/** The replies one attach consumes: no chunked upload on this host, then the whole-image save. */
const upload = (path = '/tmp/a.png') => [METHOD_NOT_FOUND, rpcOk(path)]
const IMAGE_A = { base64: 'AAAA', uri: 'file:///a.jpg' }
const IMAGE_B = { base64: 'BBBB', uri: 'file:///b.jpg' }
const SCOPE_A = 'h\0w\0tab-a'
const SCOPE_B = 'h\0w\0tab-b'
const CTRL_U = { text: '\x15', enter: false }

/** A terminal chat's text send: its words, preview URIs, the action's budget, no attachments, and
 *  when Send was pressed. */
const textSend = (text: string, previews?: string[]) =>
  [text, previews, expect.any(Number), undefined, expect.any(Number)] as const

const outcomes = (...list: Awaited<ReturnType<HookArgs['baseSend']>>[]) =>
  list.reduce((send, outcome) => send.mockResolvedValueOnce(outcome), vi.fn<HookArgs['baseSend']>())

function mount(replies: readonly RpcResponse[] = [], overrides: Partial<HookArgs> = {}) {
  const client = rpcTestClient(replies)
  const baseSend = vi.fn<HookArgs['baseSend']>().mockResolvedValue('accepted')
  const onSendError = vi.fn()
  const args: HookArgs = {
    client,
    agent: 'claude',
    activeHandleRef: { current: 'term-1' },
    deviceTokenRef: { current: null },
    getActiveWorktreeConnectionId: async () => null,
    connState: 'connected',
    scopeKey: SCOPE_A,
    enabled: true,
    structuredNativeChat: false,
    showToast: vi.fn(),
    onSendError,
    baseSend,
    readSeededLaunchDraft: () => null,
    sleep: async () => {},
    ...overrides
  }
  const hook = mountHook(useMobileNativeChatImageAttachments, args)
  return {
    client,
    args,
    hook,
    baseSend: args.baseSend,
    onSendError,
    attach: () =>
      act(async () => {
        await hook.current.attachImage('library')
      }),
    send: async (text: string) => {
      let accepted: boolean | undefined
      await act(async () => {
        accepted = await hook.current.sendNativeChat(text)
      })
      return accepted
    },
    remove: (id: string) => act(async () => hook.current.removeAttachment(id)),
    /** Params of every terminal write, in order. */
    writes: () =>
      client.sendRequest.mock.calls
        .filter(([method]) => method === 'terminal.send')
        .map(([, params]) => params as Record<string, unknown>)
  }
}

/** Starts `run` and drains microtasks until it parks on the awaited seam. */
async function startUntilParked<T>(
  run: () => Promise<T>,
  parked: () => boolean
): Promise<{ result: Promise<T> }> {
  let result!: Promise<T>
  await act(async () => {
    result = run()
    for (let i = 0; i < 50 && !parked(); i++) {
      await Promise.resolve()
    }
  })
  expect(parked()).toBe(true)
  return { result }
}

describe('useMobileNativeChatImageAttachments', () => {
  beforeEach(() => {
    pick.mockReset()
    pick.mockResolvedValue([IMAGE_A])
    // Stale markers and write locks live at module scope, so they outlive a test.
    resetMobileNativeChatStaleInputForTests()
    resetMobileNativeChatTerminalWritesForTests()
  })

  it('adds an uploaded image as a chip without pasting to the terminal', async () => {
    const chat = mount(upload(), {
      deviceTokenRef: { current: 'device-1' },
      getActiveWorktreeConnectionId: async () => 'conn-1'
    })
    await chat.attach()

    expect(chat.hook.current.attachments).toEqual([
      { id: 'img-1', path: '/tmp/a.png', previewUri: 'file:///a.jpg' }
    ])
    expect(chat.writes()).toEqual([])
  })

  it.each(['claude', 'omp'])('rides %s images along before the text', async (agent) => {
    const order: string[] = []
    const chat = mount([...upload(), SENT, SENT], {
      agent,
      deviceTokenRef: { current: 'device-1' },
      baseSend: vi.fn(async (text: string) => {
        order.push(`text:${text}`)
        return 'accepted' as const
      }),
      sleep: async () => {
        order.push('settle')
      }
    })
    const reply = chat.client.sendRequest.getMockImplementation()!
    chat.client.sendRequest.mockImplementation((method, params) => {
      if (method === 'terminal.send') {
        order.push((params as { text?: string }).text === '\x15' ? 'clear' : 'paste')
      }
      return reply(method, params)
    })
    await chat.attach()

    await expect(chat.send('look at this')).resolves.toBe(true)
    const paste = `\x1b[200~${agent === 'omp' ? '@' : ''}/tmp/a.png\x1b[201~ `
    expect(chat.writes()).toEqual([
      expect.objectContaining(CTRL_U),
      expect.objectContaining({ text: paste, enter: false })
    ])
    expect(order).toEqual(['clear', 'paste', 'settle', 'text:look at this'])
    // The local preview URI rides along so the sent bubble shows the photo.
    expect(chat.baseSend).toHaveBeenCalledWith(...textSend('look at this', ['file:///a.jpg']))
    expect(chat.hook.current.attachments).toEqual([])
  })

  it('leads the image paste with a clear sized to a parked multi-line launch draft', async () => {
    // A single Ctrl+U kills only the last line, leaving the draft's earlier lines in the prompt.
    const draft = 'Linked Linear issue: ABC-123\nhttps://linear.app/x/issue/ABC-123'
    const chat = mount([...upload(), SENT, SENT], {
      deviceTokenRef: { current: 'device-1' },
      readSeededLaunchDraft: () => draft
    })
    await chat.attach()
    await chat.send('look at this')

    expect(chat.writes()[0]).toMatchObject({
      text: buildAgentTuiClearInputForText(draft),
      enter: false
    })
    expect(chat.writes()[0]?.text).not.toBe('\x15')
  })

  it('spends one budget and one press time across the image paste and the text body', async () => {
    vi.useFakeTimers()
    try {
      const chat = mount([...upload(), SENT, SENT])
      const reply = chat.client.sendRequest.getMockImplementation()!
      chat.client.sendRequest.mockImplementation((method, params) => {
        if (method === 'terminal.send') {
          // A slow relay: each write burns 5s of the action's budget.
          vi.setSystemTime(Date.now() + 5_000)
        }
        return reply(method, params)
      })
      await chat.attach()
      const pressedAt = Date.now()
      await chat.send('look at this')

      // The paste spent 10s of 15s; a fresh budget here would hold `sending` for ~30s.
      const sent = vi.mocked(chat.baseSend).mock.calls[0]
      expect((sent?.[2] as number) - Date.now()).toBeLessThanOrEqual(5_300)
      // The message is timed at the press, as desktop times it, not 10s later.
      expect(sent?.[4]).toBe(pressedAt)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['empty', ''],
    ['whitespace-only', '   ']
  ])('routes an attachments-only send through baseSend with %s text', async (_label, text) => {
    const chat = mount([...upload(), SENT, SENT])
    await chat.attach()

    await expect(chat.send(text)).resolves.toBe(true)
    // baseSend submits Enter, so the optimistic echo carries the preview URI.
    expect(chat.baseSend).toHaveBeenCalledWith(...textSend(text, ['file:///a.jpg']))
    expect(chat.writes()).toHaveLength(2)
    expect(chat.writes()[1]?.text).toBe('\x1b[200~/tmp/a.png\x1b[201~')
    expect(chat.hook.current.attachments).toEqual([])
  })

  it('delegates straight to baseSend when there are no attachments', async () => {
    const chat = mount()
    await chat.send('just text')

    expect(chat.baseSend).toHaveBeenCalledWith(...textSend('just text'))
    expect(chat.client.sendRequest).not.toHaveBeenCalled()
  })

  it.each<[string, RpcResponse[], Partial<HookArgs>, string]>([
    [
      'keeps the chips and does not submit when the image paste is rejected',
      [...upload(), SENT, SEND_REJECTED],
      {},
      'Message not sent'
    ],
    [
      'keeps the chips and reports failure when the paste transport throws',
      // No terminal.send reply queued: the clear write throws.
      upload(),
      {},
      'Message not sent'
    ],
    [
      'surfaces an error instead of a silent no-op when the input lease gate is closed',
      // Attaching is allowed without the lease; only the send is gated on it.
      upload(),
      { enabled: false },
      'Message not sent (disconnected)'
    ]
  ])('%s', async (_name, replies, overrides, message) => {
    const chat = mount(replies, overrides)
    await chat.attach()

    await expect(chat.send('hi')).resolves.toBe(false)
    expect(chat.baseSend).not.toHaveBeenCalled()
    expect(chat.onSendError).toHaveBeenCalledWith(message)
    expect(chat.hook.current.attachments).toHaveLength(1)
  })

  it('scopes chips to the tab that attached them', async () => {
    const chat = mount(upload())
    await chat.attach()
    expect(chat.hook.current.attachments).toHaveLength(1)

    // Another tab sees no chip, and a send there is plain text.
    chat.hook.rerender({ ...chat.args, scopeKey: SCOPE_B })
    expect(chat.hook.current.attachments).toEqual([])
    await chat.send('hi')
    expect(chat.baseSend).toHaveBeenCalledWith(...textSend('hi'))
    expect(chat.writes()).toEqual([])

    chat.hook.rerender(chat.args)
    expect(chat.hook.current.attachments).toHaveLength(1)
  })

  it('keeps isAttaching true when a cancelled pick overlaps a genuine in-flight upload', async () => {
    const connection = deferredPromise<string | null>()
    const getConnectionId = vi.fn(() => connection.promise)
    const chat = mount(upload(), { getActiveWorktreeConnectionId: getConnectionId })

    const upload1 = await startUntilParked(
      () => chat.hook.current.attachImage('library'),
      () => getConnectionId.mock.calls.length > 0
    )
    expect(chat.hook.current.isAttaching).toBe(true)

    // The cancelled pick never incremented the counter, so it must not decrement it.
    pick.mockResolvedValue([])
    await chat.attach()
    expect(chat.hook.current.isAttaching).toBe(true)

    await act(async () => {
      connection.resolve('conn-1')
      await upload1.result
    })
    expect(chat.hook.current.isAttaching).toBe(false)
    expect(chat.hook.current.attachments).toHaveLength(1)
  })

  it('clears only the chips that were sent, keeping one attached mid-send', async () => {
    const settle = deferredPromise<void>()
    const sleep = vi.fn(() => settle.promise)
    const chat = mount([...upload(), SENT, SENT, ...upload('/tmp/b.png')], { sleep })
    await chat.attach()
    const first = await startUntilParked(
      () => chat.hook.current.sendNativeChat('hi'),
      () => sleep.mock.calls.length > 0
    )

    pick.mockResolvedValue([IMAGE_B])
    await chat.attach()
    await expect(chat.send('too soon')).resolves.toBe(false)
    expect(chat.baseSend).not.toHaveBeenCalled()
    expect(chat.writes()).toHaveLength(2)

    await act(async () => {
      settle.resolve()
      await first.result
    })
    expect(chat.baseSend).toHaveBeenCalledWith(...textSend('hi', ['file:///a.jpg']))
    expect(chat.hook.current.attachments.map((a) => a.previewUri)).toEqual(['file:///b.jpg'])
  })

  it('aborts the send when the active terminal changes during the settle window', async () => {
    const settle = deferredPromise<void>()
    const sleep = vi.fn(() => settle.promise)
    const activeHandleRef = { current: 'term-1' }
    const chat = mount([...upload(), SENT, SENT], { activeHandleRef, sleep })
    await chat.attach()
    const first = await startUntilParked(
      () => chat.hook.current.sendNativeChat('hi'),
      () => sleep.mock.calls.length > 0
    )
    // The images went to term-1, so the text + Enter must not land in term-2.
    activeHandleRef.current = 'term-2'
    await act(async () => {
      settle.resolve()
      await expect(first.result).resolves.toBe(false)
    })

    expect(chat.baseSend).not.toHaveBeenCalled()
    expect(chat.onSendError).toHaveBeenCalledWith('Message not sent')
    expect(chat.hook.current.attachments).toHaveLength(1)
  })

  it('leads the next text-only send with Ctrl+U after a failed paste, even with the chip removed', async () => {
    // Clear, rejected paste (stale input left in term-1), then the healing Ctrl+U.
    const chat = mount([...upload(), SENT, SEND_REJECTED, SENT])
    await chat.attach()
    await chat.send('hi')
    expect(chat.baseSend).not.toHaveBeenCalled()

    await chat.remove('img-1')
    expect(chat.hook.current.attachments).toEqual([])
    await expect(chat.send('hi again')).resolves.toBe(true)
    expect(chat.writes()).toHaveLength(3)
    expect(chat.writes()[2]).toMatchObject(CTRL_U)
    expect(chat.baseSend).toHaveBeenCalledWith(...textSend('hi again'))
  })

  // The orphaned paste sits on the HOST's input line, so a fresh hook must still clear it.
  it.each([
    {
      name: 'heals before the next text-only send when an image submit delivery is unknown (#10228)',
      remount: false
    },
    { name: 'still heals after the session screen unmounts and remounts (#10228)', remount: true }
  ])('$name', async ({ remount }) => {
    const baseSend = outcomes('unknown', 'accepted')
    let chat = mount([...upload(), SENT, SENT, SENT], { baseSend })
    await chat.attach()
    // 'unknown' usually was delivered: no failure surfaced, no chip left to double-send.
    await expect(chat.send('pic')).resolves.toBe(true)
    expect(chat.hook.current.attachments).toEqual([])

    const writesSoFar = chat.writes()
    let writes = () => chat.writes()
    if (remount) {
      chat.hook.unmount()
      chat = mount([SENT], { baseSend })
      expect(chat.hook.current.attachments).toEqual([])
      writes = () => [...writesSoFar, ...chat.writes()]
    }

    await expect(chat.send('later message')).resolves.toBe(true)
    expect(writes()).toHaveLength(3)
    expect(writes()[2]).toMatchObject({ terminal: 'term-1', ...CTRL_U })
    expect(baseSend).toHaveBeenNthCalledWith(1, ...textSend('pic', ['file:///a.jpg']))
    expect(baseSend).toHaveBeenNthCalledWith(2, ...textSend('later message'))
  })

  it('does not heal after an unknown text-only send (nothing was pasted first)', async () => {
    const chat = mount([], { baseSend: outcomes('unknown', 'accepted') })

    await expect(chat.send('first')).resolves.toBe(true)
    await expect(chat.send('second')).resolves.toBe(true)
    expect(chat.client.sendRequest).not.toHaveBeenCalled()
  })

  it('retains the stale marker when a rejected healing clear blocks text-only send', async () => {
    const baseSend = outcomes('rejected', 'accepted')
    const chat = mount([...upload(), SENT, SENT, SEND_REJECTED, SENT], { baseSend })
    await chat.attach()
    await chat.send('hi')
    expect(chat.hook.current.attachments).toHaveLength(1)
    await chat.remove('img-1')

    await expect(chat.send('hi again')).resolves.toBe(false)
    expect(baseSend).toHaveBeenCalledTimes(1)

    await expect(chat.send('hi again')).resolves.toBe(true)
    expect(chat.writes()).toHaveLength(4)
    expect(chat.writes().slice(2)).toMatchObject([CTRL_U, CTRL_U])
    expect(baseSend).toHaveBeenNthCalledWith(1, ...textSend('hi', ['file:///a.jpg']))
    expect(baseSend).toHaveBeenNthCalledWith(2, ...textSend('hi again'))
  })

  it('does not reroute text when the active terminal changes during a healing clear', async () => {
    const heldClear = deferredPromise<RpcResponse>()
    const activeHandleRef = { current: 'term-1' }
    const chat = mount([...upload(), SENT, SENT], {
      activeHandleRef,
      baseSend: outcomes('rejected')
    })
    await chat.attach()
    await chat.send('hi')
    await chat.remove('img-1')
    chat.client.sendRequest.mockImplementationOnce(() => heldClear.promise)

    const retry = await startUntilParked(
      () => chat.hook.current.sendNativeChat('hi again'),
      () => chat.writes().length === 3
    )
    activeHandleRef.current = 'term-2'
    await act(async () => {
      heldClear.resolve(SENT)
      await expect(retry.result).resolves.toBe(false)
    })

    expect(chat.baseSend).toHaveBeenCalledTimes(1)
    expect(chat.writes()[2]).toMatchObject({ terminal: 'term-1', ...CTRL_U })
  })

  it('defers the heal instead of burning a rejected clear while the lease is closed', async () => {
    const chat = mount([...upload(), SENT, SENT, SENT], {
      baseSend: outcomes('rejected', 'accepted')
    })
    await chat.attach()
    await chat.send('hi')
    await chat.remove('img-1')

    // The heal is a terminal.send too, so it must not be attempted without the lease.
    chat.hook.rerender({ ...chat.args, enabled: false })
    await expect(chat.send('hi again')).resolves.toBe(false)
    expect(chat.onSendError).toHaveBeenLastCalledWith('Message not sent (disconnected)')
    expect(chat.writes()).toHaveLength(2)

    chat.hook.rerender({ ...chat.args, enabled: true })
    await expect(chat.send('hi again')).resolves.toBe(true)
    expect(chat.writes()).toHaveLength(3)
    expect(chat.writes()[2]).toMatchObject(CTRL_U)
  })

  it('heals rejected image submits independently across terminals', async () => {
    pick.mockResolvedValueOnce([IMAGE_A]).mockResolvedValueOnce([IMAGE_B])
    const activeHandleRef = { current: 'term-1' }
    const baseSend = outcomes('rejected', 'rejected', 'accepted', 'accepted')
    const chat = mount([...upload(), SENT, SENT, ...upload('/tmp/b.png'), SENT, SENT, SENT, SENT], {
      activeHandleRef,
      baseSend
    })
    const showSecondTab = () => {
      activeHandleRef.current = 'term-2'
      chat.hook.rerender({ ...chat.args, scopeKey: SCOPE_B })
    }
    const showFirstTab = () => {
      activeHandleRef.current = 'term-1'
      chat.hook.rerender(chat.args)
    }
    await chat.attach()
    await chat.send('first')
    showSecondTab()
    await chat.attach()
    await chat.send('second')
    await chat.remove('img-2')

    showFirstTab()
    await chat.remove('img-1')
    await expect(chat.send('retry first')).resolves.toBe(true)
    showSecondTab()
    await expect(chat.send('retry second')).resolves.toBe(true)

    expect(chat.writes().slice(4)).toMatchObject([
      { terminal: 'term-1', ...CTRL_U },
      { terminal: 'term-2', ...CTRL_U }
    ])
    expect(baseSend).toHaveBeenCalledTimes(4)
  })

  it('reports a disconnected attach failure via the live connection state', async () => {
    const connection = deferredPromise<string | null>()
    const getConnectionId = vi.fn(() => connection.promise)
    const showToast = vi.fn()
    const chat = mount([], { showToast, getActiveWorktreeConnectionId: getConnectionId })
    const attach = await startUntilParked(
      () => chat.hook.current.attachImage('library'),
      () => getConnectionId.mock.calls.length > 0
    )
    // The closure captured 'connected' at call time; only a live read can toast accurately.
    chat.hook.rerender({ ...chat.args, connState: 'connecting' })
    await act(async () => {
      connection.reject(new Error('socket closed'))
      await attach.result
    })
    expect(showToast).toHaveBeenCalledWith('Attach failed (disconnected)', 1500)
  })
})
