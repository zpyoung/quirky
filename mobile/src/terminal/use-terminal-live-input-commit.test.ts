import type { TextInput } from 'react-native'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import type { TerminalLiveInputSender } from './terminal-live-input-sender'
import { TERMINAL_LIVE_HELD_PREEDIT_COMMIT_DELAY_MS } from './terminal-live-preedit-mirror'
import { useTerminalLiveInputCommit } from './use-terminal-live-input-commit'

const composingRange = vi.hoisted(() => ({ hostReportsNone: false }))
vi.mock('../platform/live-input-composing-range', () => ({
  reportedLiveInputComposing: (isComposing: boolean | undefined) =>
    composingRange.hostReportsNone ? undefined : isComposing
}))

const SETTLE_MS = TERMINAL_LIVE_HELD_PREEDIT_COMMIT_DELAY_MS
const CLICK = '\x1b[<0;9;31M\x1b[<0;9;31m'

type Handlers = ReturnType<typeof useTerminalLiveInputCommit<string>>
type Tab = { handle: string; type: string | undefined; connected: boolean }

/** `sender` decides each send's result after it is recorded, so a test can hold one in flight. */
function mountCommit({
  sendResult = true,
  sender
}: { sendResult?: boolean; sender?: TerminalLiveInputSender } = {}) {
  let tab: Tab = { handle: 'terminal-a', type: 'terminal', connected: true }
  let currentSendResult = sendResult
  const activeHandleRef = { current: tab.handle as string | null }
  const activeSessionTabTypeRef = { current: 'terminal' as string | null }
  const liveInputRef: { current: TextInput | null } = { current: null }
  const liveInputTerminalHandles = new Set([tab.handle])
  const liveInputTerminalHandlesRef = { current: new Set([tab.handle]) }
  const captures: string[] = []
  const sent: string[] = []
  const sendLiveTerminalInputRef: { current: TerminalLiveInputSender } = {
    current: async (handle, bytes) => {
      sent.push(bytes)
      return sender ? sender(handle, bytes) : currentSendResult
    }
  }
  const setLiveInputCapture = (text: string): void => {
    captures.push(text)
  }
  const hook = mountHook(
    (current: Tab) =>
      useTerminalLiveInputCommit({
        activeHandle: current.handle,
        activeHandleRef,
        activeSessionTabType: current.type,
        activeSessionTabTypeRef,
        connected: current.connected,
        liveInputRef,
        liveInputTerminalHandles,
        liveInputTerminalHandlesRef,
        sendLiveTerminalInputRef,
        setLiveInputCapture
      }),
    tab
  )
  const update = (next: Partial<Tab>) => {
    tab = { ...tab, ...next }
    hook.rerender(tab)
  }
  return {
    captures,
    sent,
    get handlers(): Handlers {
      return hook.current
    },
    unmount: hook.unmount,
    change: (text: string, isComposing?: boolean, inputType?: string) =>
      hook.current.handleLiveInputChange({ nativeEvent: { text, isComposing, inputType } }),
    press: (key: string) => hook.current.handleLiveInputKeyPress({ nativeEvent: { key } }),
    changeHandle: (handle: string) => {
      activeHandleRef.current = handle
      liveInputTerminalHandles.add(handle)
      liveInputTerminalHandlesRef.current.add(handle)
      update({ handle })
    },
    setActiveSessionTabType: (type: string | undefined) => {
      // Couple tab ref and prop as production does; both become null during inventory lag.
      activeSessionTabTypeRef.current = type ?? null
      update({ type })
    },
    setConnected: (connected: boolean) => update({ connected }),
    setSendResult: (next: boolean) => {
      currentSendResult = next
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  composingRange.hostReportsNone = false
})

describe('terminal live input commit hook', () => {
  it('Given Cheonjiin jamo reported as not composing When typing pauses Then the jamo stay held', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('안녕하', false)
    live.change('안녕하ᄉᆞ', false)
    await vi.advanceTimersByTimeAsync(3000)
    expect(live.sent.join('')).toBe('안녕하')
    expect(live.captures.at(-1)).toBe('안녕하ᄉᆞ')
  })

  it('Given held Cheonjiin jamo When submit is requested Then sends them once before carriage return', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('안녕하', false)
    live.change('안녕하ᄉᆞ', false)
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent.join('')).toBe('안녕하')
    expect(await live.handlers.handleLiveInputSubmit()).toBe(true)
    expect(live.sent.join('')).toBe('안녕하ᄉᆞ\r')
    expect(live.captures.at(-1)).toBe('')
  })

  it('Given Hangul composition and no marked-text report When steps arrive Then no jamo leaks', async () => {
    vi.useFakeTimers()
    const live = mountCommit()

    for (const fieldText of ['ㅎ', '하', '한', '한ㄱ', '한그', '한글']) {
      live.change(fieldText)
      await vi.advanceTimersByTimeAsync(50)
    }

    await vi.waitFor(() => expect(live.sent).toEqual(['한글']))
  })

  it('Given Japanese romaji When the marked-text range is reported Then no reading reaches the terminal', async () => {
    vi.useFakeTimers()
    const live = mountCommit()

    for (const fieldText of ['s', 'さ', 'さく', 'さくら']) {
      live.change(fieldText, true)
      await vi.advanceTimersByTimeAsync(50)
    }
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 4)
    live.change('桜', false)

    await vi.waitFor(() => expect(live.sent).toEqual(['桜']))
  })

  it('Given a reported preedit that goes idle When the settle delay passes Then nothing is committed on a timer', async () => {
    // Explicit preedit is not committed text and must never be promoted by an idle timer.
    vi.useFakeTimers()
    const live = mountCommit()

    live.change('nihao', true)
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 10)

    expect(live.sent).toEqual([])
  })

  it('Given an Android WebView composing each word When letters follow a slash Then each reaches the terminal as typed', async () => {
    composingRange.hostReportsNone = true
    const live = mountCommit()

    live.change('/', false)
    await vi.waitFor(() => expect(live.sent).toHaveLength(1))
    for (const fieldText of ['/t', '/tu', '/tui']) {
      live.change(fieldText, true)
      // Await each keystroke so batching cannot hide a held character.
      await vi.waitFor(() => expect(live.sent).toHaveLength(fieldText.length))
    }

    await vi.waitFor(() => expect(live.sent).toEqual(['/', 't', 'u', 'i']))
  })

  it('Given an Android WebView composing Hangul When steps arrive Then the non-ASCII run still settles on the timer', async () => {
    vi.useFakeTimers()
    composingRange.hostReportsNone = true
    const live = mountCommit()

    for (const fieldText of ['ㅎ', '하', '한']) {
      live.change(fieldText, true)
      await vi.advanceTimersByTimeAsync(50)
    }
    await vi.advanceTimersByTimeAsync(SETTLE_MS)

    await vi.waitFor(() => expect(live.sent).toEqual(['한']))
  })

  it('Given an iOS pinyin preedit When accessory Backspace edits it Then only the candidate reaches the terminal', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('ni hao', true)

    await live.handlers.handleLiveInputAccessoryBytes({ bytes: '\x7f', localEdit: 'backspace' })
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 2)
    live.change('你好', false)

    await vi.waitFor(() => expect(live.sent).toEqual(['你好']))
  })

  it('Given an Android heuristic hold When accessory Backspace edits it Then the remaining text still settles', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('한글')

    await live.handlers.handleLiveInputAccessoryBytes({ bytes: '\x7f', localEdit: 'backspace' })
    await vi.advanceTimersByTimeAsync(SETTLE_MS)

    await vi.waitFor(() => expect(live.sent).toEqual(['한']))
  })

  it('Given a held syllable When an accessory Esc arrives Then commits the syllable before the Esc', async () => {
    const live = mountCommit()
    live.change('한')

    await live.handlers.handleLiveInputAccessoryBytes({ bytes: '\x1b' })

    expect(live.sent).toEqual(['한', '\x1b'])
  })

  it('Given mirrored text When an accessory Enter arrives Then later typing starts a new line', async () => {
    const live = mountCommit()
    live.change('ls')

    await live.handlers.handleLiveInputAccessoryBytes({ bytes: '\r' })
    live.change('x')

    await vi.waitFor(() => expect(live.sent).toEqual(['ls', '\r', 'x']))
  })

  it('Given a failed mirrored Backspace When accessory input commits Then reports failure', async () => {
    const live = mountCommit({ sendResult: false })
    live.change('a', false)
    await vi.waitFor(() => expect(live.sent).toEqual(['a']))

    const result = await live.handlers.handleLiveInputAccessoryBytes({
      bytes: '\x7f',
      localEdit: 'backspace'
    })

    expect(live.sent).toEqual(['a', '\x7f'])
    expect(result).toEqual({ kind: 'suppress-raw' })
  })

  it('Given a held syllable When the settle timer elapses Then commits it to the terminal', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('한')

    await vi.advanceTimersByTimeAsync(SETTLE_MS)

    await vi.waitFor(() => expect(live.sent).toEqual(['한']))
  })

  it('Given a timer-committed syllable When composition continues Then corrects with DEL and recommits', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('하')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    await vi.waitFor(() => expect(live.sent).toEqual(['하']))

    live.change('한')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)

    await vi.waitFor(() => expect(live.sent).toEqual(['하', '\x7f', '한']))
  })

  it('Given Hangul pending text When submit is requested Then sends composed text before carriage return', async () => {
    const live = mountCommit()
    live.change('한')

    const accepted = await live.handlers.handleLiveInputSubmit()

    expect(accepted).toBe(true)
    await vi.waitFor(() => expect(live.sent).toEqual(['한', '\r']))
  })

  it('Given no pending text When submit is requested Then sends only carriage return', async () => {
    const live = mountCommit()

    const accepted = await live.handlers.handleLiveInputSubmit()

    expect(accepted).toBe(true)
    await vi.waitFor(() => expect(live.sent).toEqual(['\r']))
  })

  it('increments a stable interaction generation for typing, submit, and accessory Enter', async () => {
    const live = mountCommit()
    const getter = live.handlers.getLiveInputInteractionGeneration
    const initialGeneration = getter()

    live.change('newer text')
    const typedGeneration = getter()
    await live.handlers.handleLiveInputSubmit()
    const submitGeneration = getter()
    await live.handlers.handleLiveInputAccessoryBytes({ bytes: '\r' })
    live.setActiveSessionTabType(undefined)

    expect(live.handlers.getLiveInputInteractionGeneration).toBe(getter)
    expect(typedGeneration).toBe(initialGeneration + 1)
    expect(submitGeneration).toBeGreaterThan(typedGeneration)
    expect(getter()).toBeGreaterThan(submitGeneration)
  })

  it('Given a rejected held-text send When submit is requested Then suppresses the carriage return', async () => {
    const live = mountCommit({ sendResult: false })
    live.change('한')

    const accepted = await live.handlers.handleLiveInputSubmit()

    expect(accepted).toBe(false)
    await vi.waitFor(() => expect(live.sent).toEqual(['한']))
  })

  it('Given a rejected carriage return When submit is requested Then reports rejection', async () => {
    const live = mountCommit({ sendResult: false })

    const accepted = await live.handlers.handleLiveInputSubmit()

    expect(accepted).toBe(false)
    expect(live.sent).toEqual(['\r'])
  })

  it('Given ASCII typing When changes arrive Then mirrors immediately', async () => {
    const live = mountCommit()

    live.change('a')
    live.change('ab')

    await vi.waitFor(() => expect(live.sent).toEqual(['a', 'b']))
  })

  it('Given iOS smart-dash text When the change arrives Then the capture echoes the raw field text and the PTY gets normalized bytes', async () => {
    const live = mountCommit()

    live.change('a–')

    // Echo native smart punctuation verbatim; controlled write-back would kill active iOS dictation/IME.
    expect(live.captures).toEqual(['a–'])
    await vi.waitFor(() => expect(live.sent).toEqual(['a--']))
  })

  it('Given dictation-style hypothesis revisions When changes arrive Then the field is never rewritten and the PTY converges', async () => {
    const live = mountCommit()

    live.change('high')
    live.change('hi there')

    expect(live.captures).toEqual(['high', 'hi there'])
    await vi.waitFor(() => expect(live.sent).toEqual(['high', '\x7f\x7f there']))
  })

  it('Given a trailing space after Hangul When the change arrives Then the space commits the held syllable', async () => {
    const live = mountCommit()
    live.change('한')

    live.change('한 ')

    await vi.waitFor(() => expect(live.sent).toEqual(['한 ']))
  })

  it('Given Hangul pending text When an external terminal send is requested Then flushes composed text first', async () => {
    const live = mountCommit()
    live.change('한')

    const flushed = await live.handlers.flushPendingLiveInputBeforeExternalSend('terminal-a')

    expect(flushed).toBe(true)
    expect(live.sent).toEqual(['한'])
  })

  it('Given pending text cannot be sent When an external terminal send is requested Then reports failure', async () => {
    const live = mountCommit({ sendResult: false })
    live.change('한')

    const flushed = await live.handlers.flushPendingLiveInputBeforeExternalSend('terminal-a')

    expect(flushed).toBe(false)
    expect(live.sent).toEqual(['한'])
  })

  it('Given non-Hangul IME text When changes arrive Then mirrors immediately without a settle window', async () => {
    const live = mountCommit()

    live.change('你好')

    await vi.waitFor(() => expect(live.sent).toEqual(['你好']))
  })

  it('Given a held syllable When the hook unmounts Then cancels the settle timer', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('한')

    live.unmount()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(live.sent).toEqual([])
  })

  it('Given Backspace with field text When the key arrives Then edits locally without terminal bytes', async () => {
    const live = mountCommit()
    live.change('한')

    live.press('Backspace')

    await vi.waitFor(() => expect(live.sent).toEqual([]))
  })

  it('Given Tab with a held syllable When the key arrives Then commits the syllable before the tab bytes', async () => {
    const live = mountCommit()
    live.change('한')

    live.press('Tab')

    await vi.waitFor(() => expect(live.sent).toEqual(['한', '\t']))
  })

  it('Given Hangul pending When the tab type lags to undefined Then keeps the composition state', async () => {
    const live = mountCommit()
    live.change('한')

    live.setActiveSessionTabType(undefined)
    live.handlers.handleLiveInputSubmit()

    await vi.waitFor(() => expect(live.sent).toEqual(['한', '\r']))
  })

  it('Given Hangul pending When the tab genuinely changes to non-terminal Then clears the composition state', async () => {
    const live = mountCommit()
    live.change('한')

    live.setActiveSessionTabType('chat')
    live.handlers.handleLiveInputSubmit()

    await vi.waitFor(() => expect(live.sent).toEqual(['\r']))
  })

  it('Given bytes lost in a silent stall When the disconnect is detected Then the first post-recovery send carries no stale fragment or phantom erases', async () => {
    // Simulate a stalled link where mirror bytes never reach PTY acceptance.
    const live = mountCommit({ sendResult: false })
    live.change('XYZZY')
    await vi.waitFor(() => expect(live.sent).toEqual(['XYZZY']))

    live.setConnected(false)
    live.setSendResult(true)
    live.setConnected(true)

    // Fresh typing after reconnect must neither replay stale bytes nor DEL characters that never arrived.
    expect(live.captures.at(-1)).toBe('')
    const sentBeforeRecovery = live.sent.length
    live.change('echo CLEANLINE')
    await vi.waitFor(() => expect(live.sent.slice(sentBeforeRecovery)).toEqual(['echo CLEANLINE']))
  })

  it('Given a held syllable during an outage When the disconnect is detected Then the settle timer cannot commit it later', async () => {
    vi.useFakeTimers()
    const live = mountCommit({
      sendResult: false
    })
    live.change('한')

    live.setConnected(false)
    await vi.advanceTimersByTimeAsync(SETTLE_MS)

    expect(live.sent).toEqual([])
  })
})

// A tap on the prompt sends a click the program answers by moving its cursor. The field mirrors
// what it typed by erasing back from the end of its own text, so after the click it must restart
// at the new cursor, and nothing typed for the old cursor may land after the click.
describe('terminal live input around a click', () => {
  it('Given typed text When a click arrives Then later typing reaches the new cursor alone', async () => {
    const live = mountCommit()
    live.change('hello world', false)
    await vi.waitFor(() => expect(live.sent.join('')).toBe('hello world'))

    await live.handlers.sendLiveInputClick('terminal-a', CLICK)
    expect(live.captures.at(-1)).toBe('')

    live.change('big ', false)
    await vi.waitFor(() => expect(live.sent.join('')).toBe('hello world' + CLICK + 'big '))
  })

  it('Given a composing Hangul syllable When a click arrives Then it lands before the click', async () => {
    const live = mountCommit()
    live.change('안녕하세', false)
    live.change('안녕하세요', true)
    await vi.waitFor(() => expect(live.sent.join('')).toBe('안녕하세'))

    await live.handlers.sendLiveInputClick('terminal-a', CLICK)
    live.change('네', true)
    live.change('네', false)

    await vi.waitFor(() => expect(live.sent.join('')).toBe('안녕하세요' + CLICK + '네'))
  })

  it('Given a send still in flight When a click arrives Then the click waits behind it', async () => {
    const first = deferredPromise<boolean>()
    const live = mountCommit({
      sender: (_handle, bytes) => (bytes === 'abc' ? first.promise : Promise.resolve(true))
    })
    live.change('abc', false)
    await vi.waitFor(() => expect(live.sent).toEqual(['abc']))

    const clicked = live.handlers.sendLiveInputClick('terminal-a', CLICK)
    live.change('X', false)
    expect(live.sent).toEqual(['abc'])

    first.resolve(true)
    expect(await clicked).toBe(true)
    await vi.waitFor(() => expect(live.sent).toEqual(['abc', CLICK + 'X']))
  })

  it('Given a cleared field When Backspace is pressed Then one raw erase reaches the new cursor', async () => {
    const live = mountCommit()
    live.change('hello', false)
    await live.handlers.sendLiveInputClick('terminal-a', CLICK)

    live.press('Backspace')

    await vi.waitFor(() => expect(live.sent.join('')).toBe('hello' + CLICK + '\x7f'))
  })

  it("Given the field's stale event with its old text When it arrives after the click Then it is not retyped", async () => {
    const live = mountCommit()
    live.change('hello', false)
    await live.handlers.sendLiveInputClick('terminal-a', CLICK)

    live.change('hello', false)
    live.change('X', false)

    await vi.waitFor(() => expect(live.sent.join('')).toBe('hello' + CLICK + 'X'))
    expect(live.captures.at(-1)).toBe('X')
  })

  it('Given the same text typed again later When it is new input Then it is mirrored', async () => {
    vi.useFakeTimers()
    const live = mountCommit()
    live.change('ok', false)
    await vi.advanceTimersByTimeAsync(0)
    await live.handlers.sendLiveInputClick('terminal-a', CLICK)
    await vi.advanceTimersByTimeAsync(1000)

    live.change('ok', false)
    await vi.advanceTimersByTimeAsync(0)

    expect(live.sent.join('')).toBe('ok' + CLICK + 'ok')
  })
  it('mirrors the same character typed again immediately after a click', async () => {
    const live = mountCommit()
    live.change('x', false)
    await live.handlers.sendLiveInputClick('terminal-a', CLICK)
    live.press('x')
    live.change('x', false)
    await vi.waitFor(() => expect(live.sent.join('')).toBe('x' + CLICK + 'x'))
  })

  it.each(['insertText', 'insertFromPaste', 'insertCompositionText'])(
    'preserves immediate matching DOM input %s without a key event',
    async (inputType) => {
      const live = mountCommit()
      live.change('x', false)
      await live.handlers.sendLiveInputClick('terminal-a', CLICK)
      live.change('x', false, inputType)
      await vi.waitFor(() => expect(live.sent.join('')).toBe('x' + CLICK + 'x'))
      expect(live.captures.at(-1)).toBe('x')
    }
  )

  it('does not discard matching input after switching to another terminal', async () => {
    const live = mountCommit()
    live.change('x', false)
    await live.handlers.sendLiveInputClick('terminal-a', CLICK)
    live.changeHandle('terminal-b')
    live.change('x', false)
    await vi.waitFor(() => expect(live.sent.join('')).toBe('x' + CLICK + 'x'))
  })
})
