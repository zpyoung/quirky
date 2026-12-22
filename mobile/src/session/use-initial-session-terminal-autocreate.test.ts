import { type RefObject, act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import {
  useInitialSessionTerminalAutoCreate,
  useWorktreeSessionTabsLoaded
} from './use-initial-session-terminal-autocreate'

type HarnessProps = {
  newlyCreatedWorkspace: boolean
  terminalsLoaded: boolean
  visibleTabCount: number
  worktreeId: string
  connected?: boolean
  hasClient?: boolean
}

const NEW_EMPTY: HarnessProps = {
  newlyCreatedWorkspace: true,
  terminalsLoaded: true,
  visibleTabCount: 0,
  worktreeId: 'new'
}

describe('useInitialSessionTerminalAutoCreate', () => {
  let hook: MountedHook<HarnessProps, void> | null = null
  let stateRef: RefObject<{
    autoCreatedForWorktree: string | null
    sawSessionTabs: boolean
  }>
  const consumeCreationRoute = vi.fn()
  const createTerminal = vi.fn()

  function useAutoCreate(props: HarnessProps): void {
    useInitialSessionTerminalAutoCreate({
      client: props.hasClient === false ? null : {},
      newlyCreatedWorkspace: props.newlyCreatedWorkspace,
      connState: props.connected === false ? 'disconnected' : 'connected',
      terminalsLoaded: props.terminalsLoaded,
      visibleTabCount: props.visibleTabCount,
      activeHandle: null,
      createInFlight: false,
      stateRef,
      worktreeId: props.worktreeId,
      consumeCreationRoute,
      createTerminal
    })
  }

  async function render(props: HarnessProps): Promise<void> {
    if (hook) {
      await hook.rerenderAsync(props)
    } else {
      hook = await mountHookAsync(useAutoCreate, props)
    }
  }

  function freshState(): void {
    hook = null
    stateRef = { current: { autoCreatedForWorktree: null, sawSessionTabs: false } }
  }

  beforeEach(() => {
    freshState()
    consumeCreationRoute.mockClear()
    createTerminal.mockClear()
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      if (typeof args[0] !== 'string' || !args[0].includes('react-test-renderer is deprecated')) {
        throw new Error(String(args[0]))
      }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('waits for the new worktree snapshot after route reuse', async () => {
    await render({
      newlyCreatedWorkspace: false,
      terminalsLoaded: true,
      visibleTabCount: 0,
      worktreeId: 'existing'
    })
    await render({
      newlyCreatedWorkspace: true,
      terminalsLoaded: false,
      visibleTabCount: 0,
      worktreeId: 'new'
    })
    expect(consumeCreationRoute).not.toHaveBeenCalled()
    expect(createTerminal).not.toHaveBeenCalled()

    await render(NEW_EMPTY)
    expect(consumeCreationRoute).not.toHaveBeenCalled()
    expect(createTerminal).toHaveBeenCalledOnce()

    await render({ ...NEW_EMPTY, visibleTabCount: 1 })
    expect(consumeCreationRoute).toHaveBeenCalledOnce()
    expect(createTerminal).toHaveBeenCalledOnce()
  })

  it('consumes a populated creation route before a later remount', async () => {
    await render({ ...NEW_EMPTY, visibleTabCount: 1 })
    expect(consumeCreationRoute).toHaveBeenCalledOnce()
    expect(createTerminal).not.toHaveBeenCalled()

    hook?.unmount()
    freshState()
    await render({
      newlyCreatedWorkspace: false,
      terminalsLoaded: true,
      visibleTabCount: 0,
      worktreeId: 'new'
    })
    expect(createTerminal).not.toHaveBeenCalled()
  })

  it.each([
    { connected: false, hasClient: true },
    { connected: true, hasClient: false }
  ])(
    'keeps the creation route armed until a client reconnects (connected=$connected, hasClient=$hasClient)',
    async ({ connected, hasClient }) => {
      await render({ ...NEW_EMPTY, connected, hasClient })
      expect(consumeCreationRoute).not.toHaveBeenCalled()
      expect(createTerminal).not.toHaveBeenCalled()

      await render(NEW_EMPTY)
      expect(consumeCreationRoute).not.toHaveBeenCalled()
      expect(createTerminal).toHaveBeenCalledOnce()
    }
  )
})

describe('useWorktreeSessionTabsLoaded', () => {
  it('does not carry a loaded snapshot across a reused route', async () => {
    const loaded = await mountHookAsync<string, ReturnType<typeof useWorktreeSessionTabsLoaded>>(
      useWorktreeSessionTabsLoaded,
      'existing'
    )
    act(() => loaded.current[1](true))
    expect(loaded.current[0]).toBe(true)

    await loaded.rerenderAsync('new')
    expect(loaded.current[0]).toBe(false)
  })
})
