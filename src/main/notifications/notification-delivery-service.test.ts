import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { AvatarDatabase } from '../avatar/avatar-database'
import { AvatarHold, setAvatarHold } from '../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../avatar/avatar-hold-persistence'
import { createAvatarStores } from '../avatar/avatar-stores'
import { setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'
import { createNotificationDeliveryService } from './notification-delivery-service'
import type { NotificationDeliveryDependencies } from './notification-delivery-service'
import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../shared/notification-settings-types'

function makeSettings(overrides: Partial<NotificationSettings> = {}): NotificationSettings {
  return {
    enabled: true,
    suppressWhenFocused: false,
    customSoundId: 'system',
    customSoundPath: null,
    customSoundVolume: 1,
    mutedNotificationSourceIds: [],
    notifyHiddenWorkspaces: true,
    ...overrides
  }
}

function makeRequest(
  overrides: Partial<NotificationDispatchRequest> = {}
): NotificationDispatchRequest {
  return {
    source: 'agent-task-complete',
    agentState: 'blocked',
    worktreeId: 'wt-1',
    worktreeLabel: 'wt-1',
    ...overrides
  }
}

type Harness = {
  deps: NotificationDeliveryDependencies
  order: string[]
  dispatchMobileNotification: ReturnType<typeof vi.fn>
  deliverNative: ReturnType<typeof vi.fn>
}

let now = 1_000

/** The delivery policy only asks a window whether it is focused. */
function makeFocusedWindowStub(): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only isFocused(); a full BrowserWindow cannot be constructed outside Electron.
  return { isFocused: () => true } as unknown as BrowserWindow
}

function makeHarness(settings: NotificationSettings, windowVisible = false): Harness {
  const order: string[] = []
  const dispatchMobileNotification = vi.fn(() => order.push('mobile'))
  const deliverNative = vi.fn(() => {
    order.push('native')
    return { delivered: true } as const
  })
  return {
    order,
    dispatchMobileNotification,
    deliverNative,
    deps: {
      readNotificationSettings: () => settings,
      findActiveWindow: () => null,
      isWindowVisible: () => windowVisible,
      isNotificationSupported: () => true,
      dispatchMobileNotification,
      readAuthorizationStatus: () => Promise.resolve('authorized'),
      recordDeliveryOutcome: vi.fn(),
      deliverNative,
      platform: 'linux',
      now: () => now
    }
  }
}

beforeEach(() => {
  now += 60_000
})

describe('createNotificationDeliveryService', () => {
  it('fans out to mobile before the desktop-disabled early return', () => {
    const harness = makeHarness(makeSettings({ enabled: false }))
    const result = createNotificationDeliveryService(harness.deps).dispatch(makeRequest())

    expect(result).toEqual({ delivered: false, reason: 'disabled' })
    expect(harness.dispatchMobileNotification).toHaveBeenCalledWith(
      expect.objectContaining({ desktopAllowed: false, source: 'agent-task-complete' })
    )
    expect(harness.order).toEqual(['mobile'])
  })

  it.each([{}, { agentTaskComplete: true, terminalBell: true }])(
    'never alerts for a finished agent or terminal bell with retired preferences %j',
    (legacy) => {
      const harness = makeHarness(makeSettings(legacy))
      const service = createNotificationDeliveryService(harness.deps)

      for (const update of [
        makeRequest({ agentState: 'done' }),
        makeRequest({ agentState: undefined }),
        makeRequest({ source: 'terminal-bell', agentState: undefined })
      ]) {
        expect(service.dispatch(update)).toEqual({ delivered: false, reason: 'source-disabled' })
      }
      expect(harness.dispatchMobileNotification).not.toHaveBeenCalled()
      expect(harness.deliverNative).not.toHaveBeenCalled()
    }
  )

  it('pushes a pending ask to the phone with its own title, body and worktree', () => {
    const harness = makeHarness(makeSettings())
    createNotificationDeliveryService(harness.deps).dispatch(
      makeRequest({
        source: 'pending-ask',
        notificationId: 'ask-pending-a1',
        title: 'Pending question in wt-1',
        body: 'Waiting for your answer.'
      })
    )

    expect(harness.dispatchMobileNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'pending-ask',
        notificationId: 'ask-pending-a1',
        worktreeId: 'wt-1',
        title: 'Pending question in wt-1',
        body: 'Waiting for your answer.'
      })
    )
  })

  describe('with an avatar hold', () => {
    afterEach(() => {
      setAvatarHold(null)
    })

    function holdAsk(holdKey: string): AvatarHold {
      const hold = new AvatarHold({
        hostId: 'local',
        persistence: createInboxStoreHoldPersistence(
          createAvatarStores(new AvatarDatabase(':memory:')).inbox
        ),
        deliver: async () => true,
        hasReceipt: () => false,
        warn: () => {}
      })
      hold.setPresence({ avatarHostId: 'desktop', expiresAt: Date.now() + 60_000 })
      hold.offer({
        kind: 'ask',
        source: { kind: 'ask', id: 'a1' },
        originalText: 'Which region?',
        floor: null,
        blocked: true,
        informational: false,
        holdKey,
        directNotice: {
          channel: 'delivery-service',
          request: makeRequest({ source: 'pending-ask' })
        }
      })
      setAvatarHold(hold)
      return hold
    }

    it('skips a request whose holdKey the avatar holds, on the desktop and the phone alike', () => {
      const hold = holdAsk('ask:local:a1')
      const harness = makeHarness(makeSettings())
      const service = createNotificationDeliveryService(harness.deps)

      const held = service.dispatch(makeRequest({ source: 'pending-ask', holdKey: 'ask:local:a1' }))
      hold.resolveHoldKey('ask:local:a1')
      const released = service.dispatch(
        makeRequest({ source: 'pending-ask', holdKey: 'ask:local:a1' })
      )

      expect(held).toEqual({ delivered: false, reason: 'held-by-avatar' })
      expect(released).toEqual({ delivered: true })
      expect(harness.dispatchMobileNotification).toHaveBeenCalledTimes(1)
      expect(harness.deliverNative).toHaveBeenCalledTimes(1)
      hold.dispose()
    })
  })

  describe('for a blocking Needs you item', () => {
    afterEach(() => {
      setNeedsYouLedger(null)
    })

    it('keys the alert on the item and tells the phone which item to open', () => {
      const { ledger, dispose } = sourceTestLedger()
      setNeedsYouLedger(ledger)
      ledger.record({
        kind: 'approval',
        source: { kind: 'ask', id: 'a9', worktreeId: 'wt-1' },
        originalText: 'Claude wants to: push',
        floor: null,
        blocked: true,
        informational: false,
        holdKey: 'approval:local:a9',
        directNotice: null
      })
      const [item] = ledger.snapshot()
      const harness = makeHarness(makeSettings())
      const service = createNotificationDeliveryService(harness.deps)

      service.dispatch(makeRequest({ source: 'pending-ask', notificationId: 'ask-pending-a9' }))

      expect(harness.dispatchMobileNotification).toHaveBeenCalledWith(
        expect.objectContaining({ attentionKey: 'approval:local:a9', needsYouItemId: item?.id })
      )
      expect(harness.deliverNative).toHaveBeenCalledWith(
        expect.objectContaining({
          holdKey: 'approval:local:a9',
          attentionKey: 'approval:local:a9'
        }),
        expect.anything(),
        expect.anything()
      )
      dispose()
    })
  })

  it("keeps an avatar notice's own title and body, and sends it to the phone as a plugin alert", () => {
    const harness = makeHarness(makeSettings())
    createNotificationDeliveryService(harness.deps).dispatch(
      makeRequest({ source: 'avatar', title: '3 need you', body: 'Two asks and a loop' })
    )

    expect(harness.dispatchMobileNotification).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'plugin', title: '3 need you' })
    )
    expect(harness.deliverNative).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ title: '3 need you', body: 'Two asks and a loop' }),
      expect.anything()
    )
  })

  it('hands a decision batch to the phone with its workstream, and leaves the key off otherwise', () => {
    const harness = makeHarness(makeSettings())
    const service = createNotificationDeliveryService(harness.deps)
    service.dispatch(
      makeRequest({
        source: 'workstream-decisions',
        notificationId: 'workstream-decisions:ws-1:b1',
        attentionKey: 'workstream-decision:workstream-decisions:ws-1:b1',
        workstreamId: 'ws-1',
        title: '2 decisions need you',
        body: 'Open the workstream.'
      })
    )
    service.dispatch(makeRequest({ source: 'pending-ask', title: 'Pending', body: 'Waiting.' }))

    expect(harness.dispatchMobileNotification).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ source: 'plugin', workstreamId: 'ws-1' })
    )
    expect(harness.dispatchMobileNotification.mock.calls[1]?.[0]).not.toHaveProperty('workstreamId')
  })

  it('drops a user-muted workspace alert for both the desktop and the phone', () => {
    const harness = makeHarness(makeSettings())
    const service = createNotificationDeliveryService({
      ...harness.deps,
      isWorkspaceMutedByUser: (worktreeId) => worktreeId === 'wt-1'
    })

    expect(service.dispatch(makeRequest())).toEqual({ delivered: false, reason: 'host-muted' })
    expect(harness.order).toEqual([])
    expect(service.dispatch(makeRequest({ worktreeId: 'wt-2' }))).toMatchObject({
      delivered: true
    })
  })

  it('skips the desktop banner for a muted machine but still reaches the phone', () => {
    const harness = makeHarness(makeSettings({ mutedNotificationSourceIds: ['runtime:m4air'] }))
    const service = createNotificationDeliveryService(harness.deps)

    expect(service.dispatch(makeRequest({ notificationSourceId: 'runtime:m4air' }))).toEqual({
      delivered: false,
      reason: 'host-muted'
    })
    expect(harness.dispatchMobileNotification).toHaveBeenCalledWith(
      expect.not.objectContaining({ desktopAllowed: false })
    )
    expect(harness.deliverNative).not.toHaveBeenCalled()

    // Other machines, and requests whose machine is unknown, still notify.
    expect(
      service.dispatch(
        makeRequest({ notificationSourceId: 'local', worktreeId: 'wt-2', worktreeLabel: 'wt-2' })
      )
    ).toEqual({ delivered: true })
    expect(service.dispatch(makeRequest({ worktreeId: 'wt-3', worktreeLabel: 'wt-3' }))).toEqual({
      delivered: true
    })
  })

  it('reports the master switch over a muted machine', () => {
    const harness = makeHarness(
      makeSettings({ enabled: false, mutedNotificationSourceIds: ['runtime:m4air'] })
    )
    expect(
      createNotificationDeliveryService(harness.deps).dispatch(
        makeRequest({ notificationSourceId: 'runtime:m4air' })
      )
    ).toEqual({ delivered: false, reason: 'disabled' })
  })

  it('suppresses a focused active workspace without touching mobile delivery', () => {
    const harness = makeHarness(makeSettings({ suppressWhenFocused: true }))
    const focusedWindow = makeFocusedWindowStub()
    harness.deps.findActiveWindow = () => focusedWindow
    const result = createNotificationDeliveryService(harness.deps).dispatch(
      makeRequest({ isActiveWorktree: true })
    )

    expect(result).toEqual({ delivered: false, reason: 'suppressed-focus' })
    expect(harness.dispatchMobileNotification).toHaveBeenCalledTimes(1)
  })

  it('dedupes desktop bursts per workspace but still reports the first delivery', () => {
    const harness = makeHarness(makeSettings())
    const service = createNotificationDeliveryService(harness.deps)
    expect(service.dispatch(makeRequest())).toEqual({ delivered: true })
    expect(service.dispatch(makeRequest({ source: 'pending-ask' }))).toEqual({
      delivered: false,
      reason: 'cooldown'
    })
  })

  it('lets keyed news through the workspace window, collapsing only its own repeat', () => {
    const harness = makeHarness(makeSettings())
    const service = createNotificationDeliveryService(harness.deps)
    expect(service.dispatch(makeRequest())).toEqual({ delivered: true })
    const prompt = (attentionKey: string) => makeRequest({ agentState: 'blocked', attentionKey })
    expect(service.dispatch(prompt('p1'))).toEqual({ delivered: true })
    expect(service.dispatch(prompt('p2'))).toEqual({ delivered: true })
    expect(service.dispatch(prompt('p2'))).toEqual({ delivered: false, reason: 'cooldown' })
    expect(harness.dispatchMobileNotification).toHaveBeenCalledWith(
      expect.objectContaining({ attentionKey: 'p1', agentState: 'blocked' })
    )
  })

  it('leaves the phone to the execution host when it already pushed', () => {
    const harness = makeHarness(makeSettings())
    const service = createNotificationDeliveryService(harness.deps)
    expect(service.dispatch(makeRequest({ mobileDeliveredByHost: true }))).toEqual({
      delivered: true
    })
    expect(harness.dispatchMobileNotification).not.toHaveBeenCalled()
  })

  it('skips mobile fan-out entirely when no runtime is paired', () => {
    const harness = makeHarness(makeSettings())
    harness.deps.dispatchMobileNotification = null
    expect(createNotificationDeliveryService(harness.deps).dispatch(makeRequest())).toEqual({
      delivered: true
    })
    expect(harness.dispatchMobileNotification).not.toHaveBeenCalled()
  })

  it('reports blocked-by-system on macOS when permission is undecided', async () => {
    const harness = makeHarness(makeSettings())
    harness.deps.platform = 'darwin'
    harness.deps.readAuthorizationStatus = () => Promise.resolve('not-determined')
    await expect(
      createNotificationDeliveryService(harness.deps).dispatch(makeRequest())
    ).resolves.toEqual({ delivered: false, reason: 'blocked-by-system' })
    expect(harness.deliverNative).not.toHaveBeenCalled()
  })
})

it.each<Partial<NotificationSettings>>([{}, { enabled: false }])(
  'preserves mobile event content when a machine is muted (%j)',
  (overrides) => {
    const events: Parameters<
      NonNullable<NotificationDeliveryDependencies['dispatchMobileNotification']>
    >[0][] = []
    for (const muted of [false, true]) {
      const harness = makeHarness(
        makeSettings({ ...overrides, mutedNotificationSourceIds: muted ? ['runtime:qa'] : [] })
      )
      harness.deps.dispatchMobileNotification = (event) => {
        events.push(event)
      }
      createNotificationDeliveryService(harness.deps).dispatch(
        makeRequest({ notificationSourceId: 'runtime:qa' })
      )
    }
    expect(events[1]).toEqual(events[0])
  }
)

it('changing a machine mute preserves mobile cooldown and does not reserve desktop cooldown', () => {
  const settings = makeSettings({ mutedNotificationSourceIds: ['runtime:qa'] })
  const harness = makeHarness(settings)
  const service = createNotificationDeliveryService(harness.deps)
  const request = makeRequest({ notificationSourceId: 'runtime:qa' })
  expect(service.dispatch(request)).toEqual({ delivered: false, reason: 'host-muted' })
  settings.mutedNotificationSourceIds = []
  expect(service.dispatch(request)).toEqual({ delivered: true })
  expect(harness.dispatchMobileNotification).toHaveBeenCalledTimes(1)
})
