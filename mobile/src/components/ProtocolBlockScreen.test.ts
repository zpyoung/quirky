import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import type { KnownAppUpdate } from '../storage/app-update-preferences'
import type { BlockedVerdict } from './ProtocolBlockScreen'
import { ProtocolBlockScreen } from './ProtocolBlockScreen'

const nativeTestState = vi.hoisted(() => {
  // Declared wide so a test can switch stores; an assertion here would only widen the same literal.
  const platform: { OS: 'ios' | 'android' } = { OS: 'ios' }
  return { openUrl: vi.fn(), platform }
})

const wallUpdate = vi.hoisted(() => {
  const state: { current: KnownAppUpdate | null } = { current: null }
  return state
})

// The release the installed app's update check found; the real hook imports the checker module.
vi.mock('../app-update/use-wall-app-update', () => ({ useWallAppUpdate: () => wallUpdate.current }))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Linking: { openURL: nativeTestState.openUrl },
    Platform: nativeTestState.platform
  })
)

vi.mock('expo-router', () => ({
  router: { replace: vi.fn() },
  // `ProtocolBlockScreen` reaches the router through the navigation handoff now, and the handoff's
  // native form is this hook. Its web form is what posts the target to the shell.
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn(), dismissTo: vi.fn() })
}))

const RELEASES_URL = 'https://github.com/zpyoung/quirky/releases'
const DESKTOP_TOO_OLD =
  'This paired desktop app is too old for your current Quirky Mobile app. Update Quirky on your computer, then try this host again.'

let renderer: ReactTestRenderer

function render(verdict: BlockedVerdict, mobileUpdate: KnownAppUpdate | null = null): string {
  wallUpdate.current = mobileUpdate
  renderer = mountTree(createElement(ProtocolBlockScreen, { verdict }))
  return JSON.stringify(renderer.toJSON())
}

const pressables = () => renderer.root.findAll((node) => String(node.type) === 'Pressable')

function primaryActionUrl(): unknown {
  act(() => pressables()[0]?.props.onPress())
  return nativeTestState.openUrl.mock.calls[0]?.[0]
}

const MOBILE_TOO_OLD = {
  kind: 'blocked',
  reason: 'mobile-too-old',
  desktopVersion: 5,
  requiredMobileVersion: 9
} as const

describe('ProtocolBlockScreen', () => {
  beforeEach(() => {
    nativeTestState.openUrl.mockClear()
    nativeTestState.platform.OS = 'ios'
  })

  // Why: the protocol wall shipped before the bundle one; its copy is what users already see.
  it('keeps the existing protocol wall rendering unchanged', () => {
    const mobile = render({
      kind: 'blocked',
      reason: 'mobile-too-old',
      desktopVersion: 5,
      requiredMobileVersion: 99
    })
    expect(mobile).toContain('Update Quirky Mobile')
    expect(mobile).toContain(
      'This desktop needs a newer Quirky Mobile app. Update Quirky Mobile from TestFlight, then try this host again.'
    )
    expect(mobile).not.toContain('Open App Store')
    act(() => renderer.unmount())

    const desktop = render({
      kind: 'blocked',
      reason: 'desktop-too-old',
      desktopVersion: 0,
      requiredDesktopVersion: 2
    })
    expect(desktop).toContain('Update Quirky on your computer')
    expect(desktop).toContain(DESKTOP_TOO_OLD)
    expect(desktop).toContain('Open GitHub Releases')
  })

  it('tells a host without a bundle, or without this screen, the desktop is too old', () => {
    for (const reason of ['bundle-unavailable', 'page-route-unlisted'] as const) {
      const output = render({ kind: 'blocked', reason })
      expect(output).toContain('Update Quirky on your computer')
      expect(output).toContain(DESKTOP_TOO_OLD)
      expect(output).not.toContain('does not include the mobile workspace')
      expect(primaryActionUrl()).toBe(RELEASES_URL)
    }
  })

  it('sends a screen that needs a grant this app lacks to the mobile update', () => {
    const output = render({ kind: 'blocked', reason: 'page-route-grant-missing' })
    expect(output).toContain('Update Quirky Mobile')
    expect(output).toContain("This desktop's mobile workspace needs a newer Quirky Mobile app.")
  })

  it('sends an unknown manifest schema to the mobile update', () => {
    const output = render({
      kind: 'blocked',
      reason: 'bundle-shell-too-old',
      schemaVersion: 2
    })
    expect(output).toContain('Update Quirky Mobile')
    expect(output).toContain(
      "This desktop's mobile workspace needs a newer Quirky Mobile app. Update Quirky Mobile from TestFlight, then try this host again."
    )
    expect(output).not.toContain('Open App Store')
  })

  it('offers no download for a cached bundle the host outgrew, because none would clear it', () => {
    const output = render({
      kind: 'blocked',
      reason: 'bundle-incompatible',
      side: 'mobile',
      bundleRuntimeProtocolVersion: 3,
      requiredBundleRuntimeProtocolVersion: 4
    })

    expect(output).toContain('Refresh the mobile workspace')
    expect(output).toContain(
      'The workspace cached for this host is older than the desktop expects. Reconnect to this host to download the current one.'
    )
    // A store update cannot replace a stale cache, so neither store link is offered.
    expect(output).not.toContain('Open App Store')
    expect(output).not.toContain('Open GitHub Releases')
    expect(output).not.toContain('Update Quirky')
    // Back to hosts is the only button left, and it is not a download.
    expect(pressables()).toHaveLength(1)
    expect(output).toContain('Back to hosts')
    // Nothing was "already updated" here; the note keeps only the pairing fallback.
    expect(output).not.toContain('Already updated?')
    expect(output).toContain('If this message stays, remove this host and pair it again.')
  })

  it.each([
    [
      'sends a host older than its own bundle to the desktop update',
      { hostProtocolVersion: 1, requiredHostProtocolVersion: 2 }
    ],
    [
      'sends a desktop whose page is older than this shell to the desktop update',
      { pageVersion: 0, requiredPageVersion: 1 }
    ]
  ])('%s', (_name, versions) => {
    const output = render({
      kind: 'blocked',
      reason: 'bundle-incompatible',
      side: 'desktop',
      ...versions
    })
    expect(output).toContain('Update Quirky on your computer')
    expect(output).toContain(
      'This paired desktop app is too old for your current Quirky Mobile app'
    )
    expect(primaryActionUrl()).toBe(RELEASES_URL)
  })

  it('routes an Android bundle wall to GitHub Releases, not a store that has no listing', () => {
    nativeTestState.platform.OS = 'android'
    const output = render({
      kind: 'blocked',
      reason: 'bundle-shell-too-old',
      schemaVersion: 2
    })
    expect(output).toContain('Update Quirky Mobile from GitHub Releases')
    expect(primaryActionUrl()).toBe(RELEASES_URL)
  })

  it('keeps the update walls on two buttons and the full recovery note', () => {
    const output = render({ kind: 'blocked', reason: 'bundle-unavailable' })
    expect(output).toContain('Already updated? Go back to Hosts and refresh the connection.')
    // The presence precondition for the absence asserted on the refresh wall above.
    expect(pressables()).toHaveLength(2)
  })

  describe('with the newest release known', () => {
    const release = {
      version: '0.0.52',
      url: 'https://github.com/zpyoung/quirky/releases/tag/mobile-v0.0.52'
    }

    it.each(['ios', 'android'] as const)('opens that exact release on %s', (os) => {
      nativeTestState.platform.OS = os
      const output = render(
        { kind: 'blocked', reason: 'bundle-shell-too-old', schemaVersion: 2 },
        release
      )
      expect(output).toContain('Get Quirky 0.0.52')
      expect(output).not.toContain('Open App Store')
      expect(output).not.toContain('Open GitHub Releases')
      expect(primaryActionUrl()).toBe(release.url)
    })

    it('leaves the desktop wall on the desktop releases', () => {
      const output = render({ kind: 'blocked', reason: 'bundle-unavailable' }, release)
      expect(output).not.toContain('Get Quirky')
      expect(primaryActionUrl()).toBe(RELEASES_URL)
    })
  })

  it('keeps the android store link when no release is known', () => {
    nativeTestState.platform.OS = 'android'
    const output = render(MOBILE_TOO_OLD)
    expect(output).toContain('Open GitHub Releases')
    expect(output).not.toContain('Get Quirky')
    expect(primaryActionUrl()).toBe(RELEASES_URL)
  })

  it('offers no install button on ios while there is no install link', () => {
    const output = render(MOBILE_TOO_OLD)
    expect(output).not.toContain('Open App Store')
    expect(pressables()).toHaveLength(1)
  })
})
