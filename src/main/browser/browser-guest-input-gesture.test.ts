import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../../shared/browser-guest-link-chord-click'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../../shared/browser-guest-noopener-navigation'
import { withAgentInputInjection } from './agent-input-injection'
import {
  BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS,
  forgetBrowserGuestInputGestures,
  isSystemBrowserLinkChord,
  trackBrowserGuestInputGesture
} from './browser-guest-input-gesture'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from './browser-guest-noopener-popup'
import { isSystemBrowserChordPopupRequest } from './browser-popup-new-tab-intent'

function createFakeGuest(): { guest: WebContents; emitter: EventEmitter } {
  const emitter = new EventEmitter()
  const fake: unknown = Object.assign(emitter, {
    id: 42,
    session: {},
    isDestroyed: () => false,
    setIgnoreMenuShortcuts: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the WebContents subset read by trackBrowserGuestInputGesture and withAgentInputInjection.
  return { guest: fake as WebContents, emitter }
}

const chord = { shiftKey: true, metaKey: true, ctrlKey: false, altKey: false }

describe('system-browser link chord', () => {
  it.each([
    [chord, true],
    [{ ...chord, shiftKey: false }, false],
    [{ ...chord, altKey: true }, false],
    [{ ...chord, metaKey: false, ctrlKey: true }, false],
    [null, false],
    ['shift', false]
  ])('reads %j as %s', (payload, expected) => {
    expect(isSystemBrowserLinkChord(payload)).toBe(expected)
  })

  it('only foreground-tab GET opens take it', () => {
    expect(isSystemBrowserChordPopupRequest({ disposition: 'foreground-tab' }, true)).toBe(true)
    expect(isSystemBrowserChordPopupRequest({ disposition: 'background-tab' }, true)).toBe(false)
    expect(isSystemBrowserChordPopupRequest({ disposition: 'foreground-tab' }, false)).toBe(false)
  })
})

it('attributes injected input without reusing a previous desktop click for a DOM tap', async () => {
  const { guest, emitter } = createFakeGuest()
  const tracked = trackBrowserGuestInputGesture(guest, () => 0, {
    isAgentCommandShownHere: () => true
  })
  const click = (): void => {
    emitter.emit('input-event', {}, { type: 'mouseUp' })
  }
  click()
  expect(tracked.consume()).toEqual({ byAgent: false, fromThisDesktop: true })
  click()
  forgetBrowserGuestInputGestures(guest)
  expect(tracked.consume()).toBeNull()
  await withAgentInputInjection(guest, async () => click())
  expect(tracked.consume()).toEqual({ byAgent: true, fromThisDesktop: true })
  tracked.dispose()
})

describe('trackBrowserGuestInputGesture chord reports', () => {
  function track(now: () => number) {
    const { guest, emitter } = createFakeGuest()
    const gesture = trackBrowserGuestInputGesture(guest, now)
    return {
      guest,
      gesture,
      click: () => emitter.emit('input-event', {}, { type: 'mouseUp' }),
      press: () => emitter.emit('input-event', {}, { type: 'keyDown' }),
      report: (payload: unknown = chord) =>
        emitter.emit('ipc-message', {}, BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, payload)
    }
  }

  it('qualifies a fresh desktop mouse click once', () => {
    const t = track(() => 1_000)
    t.click()
    t.report()
    expect(t.gesture.takeSystemBrowserChord()).toBe(true)
    expect(t.gesture.takeSystemBrowserChord()).toBe(false)
  })

  it('ignores a report with no click, after a key press, or once the click is stale', () => {
    let clock = 0
    const t = track(() => clock)
    t.report()
    expect(t.gesture.takeSystemBrowserChord()).toBe(false)

    t.press()
    t.report()
    expect(t.gesture.takeSystemBrowserChord()).toBe(false)

    t.click()
    t.report()
    clock += BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS + 1
    expect(t.gesture.takeSystemBrowserChord()).toBe(false)
  })

  it('does not let a later plain click inherit the chord', () => {
    const t = track(() => 1_000)
    t.click()
    t.report()
    t.click()
    expect(t.gesture.takeSystemBrowserChord()).toBe(false)
  })

  it('never qualifies a click an agent injected', async () => {
    const t = track(() => 1_000)
    await withAgentInputInjection(t.guest, async () => {
      t.click()
    })
    t.report()
    expect(t.gesture.takeSystemBrowserChord()).toBe(false)
  })
})

describe('trackBrowserGuestInputGesture noopener navigation matching', () => {
  it('matches target/features/method, keeps non-matches, and preserves sandbox', () => {
    const { guest, emitter } = createFakeGuest()
    Object.assign(guest, { getType: () => 'webview' })
    const gesture = trackBrowserGuestInputGesture(guest, () => 1_000)
    const url = 'https://auth.example.com/authorize'
    const send = (p: unknown, senderFrame?: unknown) =>
      emitter.emit('ipc-message', { senderFrame }, BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL, p)
    type Req = { frameName?: string; features?: string; postBody?: Electron.PostBody | null }
    const resOf = (req: Req = {}) =>
      resolveGuestNoOpenerPopup({ source: guest, gesture, url, ...req })
    const open = (req?: Req) => {
      const r = resOf(req)
      return [r.isGuestNoOpener, r.preserveSandbox, r.suppressReferrer]
    }
    const blank = { kind: 'link', url, target: '_blank', suppressReferrer: true }
    const no = [false, false, false]
    const yes = [true, false, true]
    void (send(blank), expect(open({ frameName: 'oauth' })).toEqual(no))
    expect(open({ frameName: '', features: 'width=500' })).toEqual(no)
    expect(open({ frameName: '' })).toEqual(yes)
    expect(open({ frameName: '' })).toEqual(no)
    send(blank)
    forgetBrowserGuestInputGestures(guest)
    expect(open({ frameName: '' })).toEqual(no)
    send({ kind: 'link', url, target: 'help', suppressReferrer: false })
    expect(open({ frameName: 'help' })).toEqual([true, false, false])
    send({ ...blank, kind: 'form' })
    expect(open({ postBody: { contentType: 'text/plain', data: [] } })).toEqual(no)
    void (emitter.emit('did-navigate'), expect(open({ frameName: '' })).toEqual(no))
    const frames: unknown[] = []
    const main = { frameTreeNodeId: 1, origin: 'https://app.example', parent: null, frames }
    const child = { frameTreeNodeId: 2, origin: 'null', parent: main, frames: [] }
    void (frames.push(child), Object.assign(guest, { mainFrame: main }))
    void (send(blank, main), send(null, child))
    expect(open({ frameName: '' })).toEqual(yes)
    void (send(blank, main), send(null, main))
    expect(open({ frameName: '' })).toEqual(no)
    expect(open({ features: 'noopener,width=400' })).toEqual([false, true, false])
    send({ kind: 'sandbox', restricted: false, safeOpaque: 1 }, main)
    expect(open({ features: 'noopener,width=400' })).toEqual([true, false, false])
    child.origin = 'https://embed.example'
    send({ kind: 'sandbox', restricted: true, safeOpaque: 0 }, main)
    const sb = resOf({ features: 'noopener,width=400' })
    let tab = false
    const pop = buildManagedGuestChildPopupResponse({
      guest,
      url,
      features: 'noopener,width=400',
      noOpener: sb,
      hasOwner: () => true,
      tryOpenAsTabWithoutOpener: () => ((tab = true), true),
      createChildWindow: () => guest
    })
    void (pop.action === 'allow' && pop.createWindow?.({}))
    const got = [sb.isGuestNoOpener, sb.preserveSandbox, pop.action, tab]
    expect(got).toEqual([false, true, 'allow', false])
    void (send(blank, main), expect(open({ frameName: '' })).toEqual(yes))
    void (send(blank, child), expect(open({ frameName: '' })).toEqual([false, true, true]))
    gesture.dispose()
  })
})
