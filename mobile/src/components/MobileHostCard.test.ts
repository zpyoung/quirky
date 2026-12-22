import { createElement, type ComponentProps } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import {
  recordHostDescriptor,
  resetHostDescriptorStoreForTests
} from '../transport/host-descriptor-store'
import type { HostProfile } from '../transport/types'
import {
  markHomeWorktreeCatalogUnavailable,
  type HostWorktreeInfo
} from '../worktree/home-worktree-info'
import { MobileHostCard } from './MobileHostCard'

vi.mock('./StatusDot', () => ({ StatusDot: 'StatusDot' }))

const desk: HostProfile = {
  id: 'desk',
  name: 'Desk',
  endpoint: 'ws://192.168.1.2:6768',
  deviceToken: 'token',
  publicKeyB64: 'key',
  lastConnected: 1
}
const loaded: HostWorktreeInfo = {
  hostId: 'desk',
  totalWorktrees: 12,
  activeCount: 2,
  lastActiveWorktree: null,
  countsProvenAt: Date.now()
}

type CardProps = ComponentProps<typeof MobileHostCard>

/** Mounts the card, failing on any console error other than the renderer's deprecation notice. */
async function renderCard(overrides: Partial<CardProps> = {}): Promise<ReactTestRenderer> {
  const consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => {
    if (typeof args[0] !== 'string' || !args[0].includes('react-test-renderer is deprecated')) {
      throw new Error(String(args[0]))
    }
  })
  const renderer = await mountTreeAsync(
    createElement(MobileHostCard, {
      host: desk,
      state: 'connected',
      verdict: { kind: 'normal', label: 'Connected' },
      path: 'lan',
      onPress: vi.fn(),
      onLongPress: vi.fn(),
      onOpenActions: vi.fn(),
      ...overrides
    })
  )
  consoleError.mockRestore()
  return renderer
}

const ofType = (renderer: ReactTestRenderer, type: string) =>
  renderer.root.findAll((node) => String(node.type) === type)
const pressables = (renderer: ReactTestRenderer) => ofType(renderer, 'Pressable')
const joinedTexts = (renderer: ReactTestRenderer) =>
  ofType(renderer, 'Text').map((node) => node.children.join(''))

async function cardLines(overrides: Partial<CardProps> = {}): Promise<string[]> {
  const renderer = await renderCard(overrides)
  return ofType(renderer, 'Text').flatMap((node) =>
    node.children.filter((child) => typeof child === 'string')
  )
}

describe('MobileHostCard', () => {
  afterEach(() => {
    resetHostDescriptorStoreForTests()
    vi.restoreAllMocks()
  })

  it('keeps host navigation and actions as separate accessible controls', async () => {
    const onPress = vi.fn()
    const onLongPress = vi.fn()
    const onOpenActions = vi.fn()
    const renderer = await renderCard({
      state: 'disconnected',
      verdict: { kind: 'normal', label: 'Disconnected' },
      onPress,
      onLongPress,
      onOpenActions
    })

    const buttons = pressables(renderer)
    expect(buttons).toHaveLength(2)
    expect(buttons[0].props.accessibilityRole).toBe('button')
    expect(buttons[0].props.accessibilityLabel).toBe('Open Desk, Disconnected')
    expect(buttons[1].props.accessibilityRole).toBe('button')
    expect(buttons[1].props.accessibilityLabel).toBe('Actions for Desk')
    expect(buttons[1].props.hitSlop).toBe(8)
    expect(buttons[1].props.style({ pressed: false })[0]).toMatchObject({ width: 40, height: 40 })
    expect(ofType(renderer, 'MoreVertical')).toHaveLength(1)
    expect(ofType(renderer, 'ChevronRight')).toHaveLength(0)

    act(() => buttons[1].props.onPress())
    expect(onOpenActions).toHaveBeenCalledOnce()
    expect(onPress).not.toHaveBeenCalled()

    act(() => buttons[0].props.onPress())
    act(() => buttons[0].props.onLongPress())
    expect(onPress).toHaveBeenCalledOnce()
    expect(onLongPress).toHaveBeenCalledOnce()
  })

  it('announces the connection path without the visual separator', async () => {
    const renderer = await renderCard({
      path: 'tailscale',
      worktreeInfo: { ...loaded, totalWorktrees: 3 }
    })

    expect(pressables(renderer)[0].props.accessibilityLabel).toBe(
      'Open Desk, Connected, Direct via Tailscale, 3 worktrees, 2 active'
    )
  })

  it('keeps a phone rename above a disagreeing machine descriptor', async () => {
    recordHostDescriptor('desk', { machineName: 'm4airs-Air', platform: 'darwin' })
    const renderer = await renderCard({
      host: { ...desk, name: 'Windows-Low Spec', personalName: 'Windows-Low Spec' }
    })

    const texts = joinedTexts(renderer)
    expect(texts).toContain('Windows-Low Spec')
    expect(texts).toContain('macOS · m4airs-Air')
  })

  it('titles an unrenamed host with the live machine name before its stored name catches up', async () => {
    // The desktop was renamed; the stored `name` still holds the old machine name until reload.
    recordHostDescriptor('desk', { machineName: 'Studio 2', platform: 'darwin' })
    const renderer = await renderCard({
      host: {
        ...desk,
        name: 'Studio',
        lastKnownMachineName: 'Studio',
        lastKnownHostPlatform: 'darwin'
      }
    })

    const texts = joinedTexts(renderer)
    expect(texts).toContain('Studio 2')
    expect(texts).toContain('macOS')
    expect(texts).not.toContain('Studio')
  })

  it('shows the stored descriptor when the host is offline, as after a restart', async () => {
    // No live descriptor is recorded: the row has only what the stored profile carries.
    const renderer = await renderCard({
      host: {
        ...desk,
        personalName: 'Desk',
        lastKnownMachineName: 'm4airs-Air',
        lastKnownHostPlatform: 'darwin'
      },
      state: 'disconnected',
      verdict: { kind: 'normal', label: 'Disconnected' }
    })

    expect(joinedTexts(renderer)).toContain('macOS · m4airs-Air')
  })

  it('collapses the machine name into the OS line when it is the shown name', async () => {
    recordHostDescriptor('desk', { machineName: 'Desk', platform: 'darwin' })
    const texts = joinedTexts(await renderCard())

    expect(texts).toContain('macOS')
    expect(texts).not.toContain('macOS · Desk')
  })

  it('preserves the connected worktree-catalog failure state', async () => {
    const renderer = await renderCard({
      path: 'tailscale',
      worktreeInfo: {
        hostId: 'desk',
        totalWorktrees: 0,
        activeCount: 0,
        lastActiveWorktree: null,
        catalogUnavailable: true
      }
    })

    expect(pressables(renderer)[0].props.accessibilityLabel).toBe(
      'Open Desk, Connected, Direct via Tailscale, Worktree list unavailable'
    )
    expect(
      ofType(renderer, 'Text').some((node) => node.children.includes('Worktree list unavailable'))
    ).toBe(true)
  })

  it('renders the verdict detail as a second line and announces it', async () => {
    const detail = "Check it's awake, Quirky is running, and you're signed in"
    const renderer = await renderCard({
      host: { ...desk, name: 'Host 1' },
      state: 'connecting',
      verdict: {
        kind: 'unreachable',
        label: 'Host 1 is offline',
        reason: 'never-connected',
        detail
      }
    })

    const texts = ofType(renderer, 'Text').map((node) => node.props.children)
    expect(texts).toContainEqual(detail)
    expect(pressables(renderer)[0]?.props.accessibilityLabel).toBe(
      `Open Host 1, Host 1 is offline, ${detail}`
    )
  })

  it.each([
    ['renders the counts the host proved', loaded, '12 worktrees · 2 active'],
    // The caller once dropped the counts the failure path deliberately preserved.
    [
      'keeps rendering the last proven counts after a failed refresh',
      markHomeWorktreeCatalogUnavailable(loaded, 'desk'),
      'Last known: 12 worktrees · 2 active'
    ],
    [
      'never asserts a count for a catalog that failed with nothing proven',
      markHomeWorktreeCatalogUnavailable(undefined, 'desk'),
      'Worktree list unavailable'
    ]
  ])('%s', async (_name, worktreeInfo, line) => {
    expect(await cardLines({ worktreeInfo })).toContain(line)
  })

  it.each<[string, Partial<CardProps>]>([
    [
      'leaves an idle disconnected host unlabelled',
      { state: 'disconnected', verdict: { kind: 'normal', label: 'Disconnected' } }
    ],
    [
      'does not guess a direct path before the dial resolves',
      { state: 'connecting', verdict: { kind: 'normal', label: 'Connecting…' } }
    ]
  ])('%s', async (_name, props) => {
    expect(await cardLines(props)).not.toContain(' · Direct · LAN')
  })

  it('shows no worktree line before the first read lands', async () => {
    const lines = await cardLines()

    expect(lines).not.toContain('0 worktrees')
    expect(lines).not.toContain('Worktree list unavailable')
  })

  it('offers re-pairing when the credential is missing', async () => {
    const lines = await cardLines({
      worktreeInfo: loaded,
      verdict: { kind: 'auth-failed', label: 'Pairing invalid' },
      credentialStatus: 'missing'
    })

    expect(lines).toContain('Pairing invalid')
    expect(lines).toContain('Tap to re-pair with your desktop')
    expect(lines).not.toContain('12 worktrees · 2 active')
  })

  it('offers a retry without declaring a transient read failure invalid', async () => {
    const lines = await cardLines({
      state: 'disconnected',
      verdict: { kind: 'normal', label: 'Disconnected' },
      credentialStatus: 'temporarily-unavailable'
    })

    expect(lines).toContain('Pairing temporarily unavailable')
    expect(lines).toContain('Unlock your phone, then tap to retry')
    expect(lines).not.toContain('Pairing invalid')
  })
})
