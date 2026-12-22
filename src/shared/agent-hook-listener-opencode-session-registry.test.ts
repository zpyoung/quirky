import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeHookPayload } from './agent-hook-listener'
import {
  createHookListenerState,
  type HookListenerState
} from './agent-hook-listener/listener-state'
import {
  bindOpenCodeSession,
  bindOpenCodeTuiSession,
  lookupOpenCodePaneLaunchToken,
  lookupOpenCodeSessionPane,
  moveOpenCodeSessionBindings,
  OPENCODE_SESSION_BINDINGS_MAX,
  type OpenCodeSessionBinding,
  trackOpenCodePaneLaunchToken,
  unbindOpenCodeSessionsOfPane
} from './agent-hook-listener/opencode-session-registry'
import { makePaneKey } from './stable-pane-id'
import { hookPane } from './agent-hook-listener-test-harness'

const PANE_A = makePaneKey('tab-a', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
const PANE_B = makePaneKey('tab-b', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')

let state: HookListenerState

beforeEach(() => {
  state = createHookListenerState()
})

const bind = (sessionId: string, paneKey: string, extra: Partial<OpenCodeSessionBinding> = {}) =>
  bindOpenCodeSession(state, sessionId, { paneKey, boundAt: 1, basis: 'argv', ...extra })
const owner = (sessionId: string) => lookupOpenCodeSessionPane(state, sessionId)

describe('opencode session registry', () => {
  it('binds and looks up a session owner', () => {
    expect(bind('ses_1', PANE_A)).toBe(true)
    expect(owner('ses_1')?.paneKey).toBe(PANE_A)
    expect(owner('ses_unknown')).toBeUndefined()
  })

  it('refuses blank ids and malformed pane keys', () => {
    expect(bind('  ', PANE_A)).toBe(false)
    expect(bind('ses_1', 'not-a-pane')).toBe(false)
    expect(state.opencodeSessionPaneBySessionId.size).toBe(0)
  })

  it('rebinds a session to a new owner and refreshes eviction order', () => {
    bind('ses_1', PANE_A)
    bind('ses_1', PANE_B, { boundAt: 2, basis: 'creation-correlation' })
    expect(owner('ses_1')).toMatchObject({ paneKey: PANE_B, basis: 'creation-correlation' })
  })

  it('evicts oldest-bound first once capped', () => {
    for (let i = 0; i < OPENCODE_SESSION_BINDINGS_MAX + 5; i += 1) {
      bind(`ses_${i}`, PANE_A, { boundAt: i })
    }
    expect(state.opencodeSessionPaneBySessionId.size).toBe(OPENCODE_SESSION_BINDINGS_MAX)
    expect(owner('ses_0')).toBeUndefined()
    expect(owner(`ses_${OPENCODE_SESSION_BINDINGS_MAX + 4}`)).toBeDefined()
  })

  it('unbinds every session of a closed pane', () => {
    bind('ses_1', PANE_A)
    bind('ses_2', PANE_A, { boundAt: 2 })
    bind('ses_3', PANE_B, { boundAt: 3 })
    expect(unbindOpenCodeSessionsOfPane(state, PANE_A)).toBe(2)
    expect(owner('ses_1')).toBeUndefined()
    expect(owner('ses_3')?.paneKey).toBe(PANE_B)
  })

  it('moves bindings with a pane', () => {
    bind('ses_1', PANE_A)
    moveOpenCodeSessionBindings(state, PANE_A, PANE_B)
    expect(owner('ses_1')?.paneKey).toBe(PANE_B)
  })

  it('tracks last-seen launch tokens per pane', () => {
    trackOpenCodePaneLaunchToken(state, PANE_A, '  ')
    expect(lookupOpenCodePaneLaunchToken(state, PANE_A)).toBeUndefined()
    trackOpenCodePaneLaunchToken(state, PANE_A, 'token-1')
    trackOpenCodePaneLaunchToken(state, PANE_A, 'token-2')
    expect(lookupOpenCodePaneLaunchToken(state, PANE_A)).toBe('token-2')
  })
})

describe('OpenCode 1 shared-server reattribution (#21359)', () => {
  const busy = (paneKey: string, sessionID: string, envelope: Record<string, unknown> = {}) =>
    hookPane('opencode', state, paneKey).post(
      { hook_event_name: 'SessionBusy', sessionID },
      { launchToken: '', ...envelope }
    )
  const claudeStop = (paneKey: string, envelope = {}, payload = {}) =>
    hookPane('claude', state, paneKey).post({ hook_event_name: 'Stop', ...payload }, envelope)

  it('reattributes a bound session to its real pane', () => {
    bind('ses_1', PANE_B, { basis: 'creation-correlation' })
    const result = busy(PANE_A, 'ses_1')
    expect(result).toMatchObject({ paneKey: PANE_B, tabId: 'tab-b' })
    expect(result?.payload.state).toBe('working')
  })

  it('keeps the stamped pane for unbound sessions', () => {
    expect(busy(PANE_A, 'ses_unknown')?.paneKey).toBe(PANE_A)
  })

  it('substitutes the bound pane live token so its fence passes', () => {
    // A tokened post teaches the listener pane B's live token.
    claudeStop(PANE_B, { launchToken: 'token-b-live' })
    bind('ses_1', PANE_B)
    expect(busy(PANE_A, 'ses_1')).toMatchObject({ paneKey: PANE_B, launchToken: 'token-b-live' })
  })

  it('leaves an OpenCode 2 post on the pane it names', () => {
    bind('ses_1', PANE_B)
    const result = busy(PANE_A, 'ses_1', { launchToken: 'token-a', opencodeMajor: 2 })
    expect(result).toMatchObject({ paneKey: PANE_A, launchToken: 'token-a' })
  })

  it('leaves other sources untouched', () => {
    // a Claude-shaped id: Claude hooks carrying an OpenCode `ses_` id are dropped as plugin replays
    const sharedId = '6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e'
    bind(sharedId, PANE_B)
    expect(claudeStop(PANE_A, {}, { session_id: sharedId })?.paneKey).toBe(PANE_A)
  })

  it('never lets a stale same-pane stamp overwrite the live token', () => {
    // A tokened post teaches the listener pane B's live token.
    claudeStop(PANE_B, { launchToken: 'token-b-live' })
    bind('ses_1', PANE_B)
    // The shared server's frozen stamp carries a stale token for the same pane.
    const stale = { launchToken: 'token-b-stale' }
    expect(busy(PANE_B, 'ses_1', stale)).toMatchObject({
      paneKey: PANE_B,
      launchToken: 'token-b-live'
    })
    // And the stale stamp must not have poisoned the cache: a later lookup
    // still returns the live token.
    expect(busy(PANE_B, 'ses_1', stale)?.launchToken).toBe('token-b-live')
  })

  it('drops the stamped worktree when the binding has none', () => {
    bind('ses_1', PANE_B)
    const result = busy(PANE_A, 'ses_1', { worktreeId: 'repo::/stamped-worktree' })
    expect(result?.paneKey).toBe(PANE_B)
    expect(result?.worktreeId).toBeUndefined()
  })
})

describe('legacy structural TUI identity at the execution-host boundary', () => {
  const body = (paneKey = PANE_B, extra = {}) => ({
    paneKey,
    worktreeId: 'folder::same-folder',
    launchToken: 'live-token',
    env: 'test',
    opencodeTui: 1,
    payload: { hook_event_name: 'SessionBusy', sessionID: 'ses_b' },
    ...extra
  })
  const sharedServer = () => body(PANE_A, { opencodeTui: undefined, opencodeSharedServer: 1 })
  const oldServer = () => body(PANE_A, { opencodeTui: undefined })
  const ingest = (post: unknown, options?: Parameters<typeof normalizeHookPayload>[4]) =>
    normalizeHookPayload(state, 'opencode', post, 'test', options)
  const bindTui = (post: unknown, sessionId: string | undefined = 'ses_b') =>
    bindOpenCodeTuiSession(state, 'opencode', post, sessionId)

  it('binds accepted structural evidence and suppresses subsequent shared aggregate posts', () => {
    const tui = body()
    expect(ingest(tui)?.paneKey).toBe(PANE_B)
    expect(owner('ses_b')).toBeUndefined()
    bindTui(tui)
    expect(owner('ses_b')).toMatchObject({
      paneKey: PANE_B,
      worktreeId: 'folder::same-folder',
      basis: 'tui'
    })
    expect(ingest(sharedServer())).toBeNull()
    expect(ingest(oldServer())).toBeNull()
  })

  it('preserves a known creator when a second pane views the same session', () => {
    bind('ses_b', PANE_A, { worktreeId: 'original-folder' })
    const tui = body()
    const creator = { paneKey: PANE_A, worktreeId: 'original-folder' }
    expect(ingest(tui)).toMatchObject(creator)
    bindTui(tui)
    expect(owner('ses_b')).toMatchObject({ ...creator, basis: 'tui' })
  })

  it('checks the physical identity before creator rewriting or listener cache mutation', () => {
    bind('ses_b', PANE_A)
    trackOpenCodePaneLaunchToken(state, PANE_A, 'creator-live')
    const tokens = [...state.lastLaunchTokenByPaneKey]
    const before = owner('ses_b')
    const admitOpenCodeTui = vi.fn(() => false)
    expect(ingest(body(), { admitOpenCodeTui })).toBeNull()
    expect(admitOpenCodeTui).toHaveBeenCalledExactlyOnceWith({
      paneKey: PANE_B,
      launchToken: 'live-token',
      hookEventName: 'SessionBusy',
      hasExplicitPrompt: false
    })
    expect([...state.lastLaunchTokenByPaneKey]).toEqual(tokens)
    expect(owner('ses_b')).toBe(before)
    expect(state.lastStatusByPaneKey.size).toBe(0)
    expect(state.lastPromptByPaneKey.size).toBe(0)
  })

  it.each([{ opencodeTui: undefined }, { opencodeMajor: 2 }])(
    'keeps frozen server and v2 posts outside physical legacy TUI admission: %j',
    (extra) => {
      bind('ses_b', PANE_A)
      const admitOpenCodeTui = vi.fn(() => false)
      const event = ingest(body(PANE_B, extra), { admitOpenCodeTui })
      expect(event?.paneKey).toBe('opencodeMajor' in extra ? PANE_B : PANE_A)
      expect(admitOpenCodeTui).not.toHaveBeenCalled()
    }
  )

  it('keeps an existing server owner before structural evidence and abstains on capable unknown sessions', () => {
    expect(ingest(sharedServer())).toBeNull()
    expect(ingest(oldServer())?.paneKey).toBe(PANE_A)
    bind('ses_b', PANE_B)
    expect(ingest(sharedServer())?.paneKey).toBe(PANE_B)
  })

  it.each(['opencode2', 'mimo-code', 'claude'] as const)(
    'does not bind another provider: %s',
    (source) => {
      bindOpenCodeTuiSession(state, source, body(), 'ses_b')
      expect(owner('ses_b')).toBeUndefined()
    }
  )

  it('keeps OpenCode 2 off the legacy binder even when an old id or optional marker coincides', () => {
    bind('ses_b', PANE_A, { basis: 'tui' })
    const next = body(PANE_B, { opencodeMajor: 2 })
    bindTui(next)
    expect(owner('ses_b')?.paneKey).toBe(PANE_A)
    expect(ingest(next)?.paneKey).toBe(PANE_B)
  })

  it('moves and tears down structural bindings using the existing pane lifecycle', () => {
    bindTui(body(PANE_A))
    moveOpenCodeSessionBindings(state, PANE_A, PANE_B)
    expect(owner('ses_b')?.paneKey).toBe(PANE_B)
    unbindOpenCodeSessionsOfPane(state, PANE_B)
    expect(owner('ses_b')).toBeUndefined()
    bindTui(body(PANE_A))
    expect(owner('ses_b')?.paneKey).toBe(PANE_A)
  })

  it('requires a real provider session for structural evidence', () => {
    expect(ingest(body(PANE_B, { payload: { hook_event_name: 'SessionBusy' } }))).toBeNull()
    bindOpenCodeTuiSession(state, 'opencode', body(), undefined)
    expect(owner('ses_b')).toBeUndefined()
  })
})
