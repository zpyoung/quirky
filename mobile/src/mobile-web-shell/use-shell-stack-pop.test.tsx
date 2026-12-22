// `canGoBack()` reads committed state while `back()` only queues, which a mock would hide, so this
// runs expo-router's shipped routing module with its externals stubbed.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { ReactElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BridgeNavigateBackOutcome } from './bridge-host-contract'

type RoutingModule = {
  canGoBack: () => boolean
  goBack: () => void
  routingQueue: { run: (ref: unknown) => void }
}

type NavigationRef = {
  current: { canGoBack: () => boolean; dispatch: (action: { type: string }) => void }
}

const requireFrom = createRequire(import.meta.url)

/** The shipped bytes, not a re-implementation: only what the module reaches outward for is stubbed. */
function loadRoutingModule(ref: NavigationRef): RoutingModule {
  const root = dirname(requireFrom.resolve('expo-router/package.json'))
  const source = readFileSync(join(root, 'build/global-state/routing.js'), 'utf8')
  const loaded: { exports: Partial<RoutingModule> } = { exports: {} }
  const stubs: Record<string, unknown> = {
    'expo/dom': { IS_DOM: false },
    './router-store': { store: { navigationRef: { isReady: () => true, ...ref } } },
    '../domComponents/emitDomEvent': { emitDomGoBack: () => false }
  }
  new Function('require', 'exports', 'module', source)(
    (id: string) => stubs[id] ?? {},
    loaded.exports,
    loaded
  )
  const { canGoBack, goBack, routingQueue } = loaded.exports
  // Catches an expo-router upgrade that renames or drops one of these.
  if (canGoBack === undefined || goBack === undefined || routingQueue === undefined) {
    throw new Error('the routing module did not define canGoBack, goBack and routingQueue')
  }
  return { canGoBack, goBack, routingQueue }
}

/** A stack the real `GO_BACK` action pops, so a pop that was queued twice is visible as two. */
function stackRef(screens: string[]): NavigationRef {
  return {
    current: {
      canGoBack: () => screens.length > 1,
      dispatch: (action) => {
        if (action.type === 'GO_BACK' && screens.length > 1) {
          screens.pop()
        }
      }
    }
  }
}

type MountedRouter = { canGoBack: () => boolean; back: () => void }

const router = vi.hoisted((): { value: MountedRouter | null; pathname: string } => ({
  value: null,
  pathname: '/h/host-a/tasks'
}))

// `useRouter` answers with the real routing module's own members, wired the way
// `expo-router/build/imperative-api.js` wires them: `back: () => goBack()`, `canGoBack` direct.
vi.mock('expo-router', () => ({
  useRouter: () => router.value,
  usePathname: () => router.pathname
}))

import { mountTree } from '../test-support/mounted-react'
import { useShellStackPop } from './use-shell-stack-pop'

type Harness = {
  pop: () => BridgeNavigateBackOutcome
  /** A second `MobileWebShellScreen` over the same native stack, as a pushed route mounts one. */
  mountSecondShell: () => void
  /** The second shell's own pop, through whichever instance is mounted when it is called. */
  secondPop: () => BridgeNavigateBackOutcome
  /** Unmounts the screen that took the latch and leaves the second one mounted. */
  removeHolder: () => void
  screens: string[]
  drain: () => void
  commitRoute: (pathname: string) => void
}

function mount(screens: string[]): Harness {
  const ref = stackRef(screens)
  const routing = loadRoutingModule(ref)
  router.value = { canGoBack: routing.canGoBack, back: () => routing.goBack() }
  const held: {
    pop: (() => BridgeNavigateBackOutcome) | null
    second: (() => BridgeNavigateBackOutcome) | null
  } = {
    pop: null,
    second: null
  }
  function Screen(): null {
    held.pop = useShellStackPop()
    return null
  }
  function SecondShell(): null {
    held.second = useShellStackPop()
    return null
  }
  // One root with a slot per shell: swapping the root element would remount every hook under it.
  function Shells(props: { holder: boolean; second: boolean }): ReactElement {
    return (
      <>
        {props.holder ? <Screen /> : null}
        {props.second ? <SecondShell /> : null}
      </>
    )
  }
  const tree = mountTree(<Shells holder second={false} />)
  mounted.push(tree)
  /** Re-read on every call, so a pop always goes through the instance that is mounted now. */
  function callHeld(which: 'pop' | 'second'): BridgeNavigateBackOutcome {
    const pop = held[which]
    if (pop === null) {
      throw new Error(`no ${which} shell is mounted`)
    }
    return pop()
  }
  if (held.pop === null) {
    throw new Error('nothing mounted')
  }
  return {
    pop: () => callHeld('pop'),
    secondPop: () => callHeld('second'),
    mountSecondShell: () => {
      act(() => {
        tree.update(<Shells holder second />)
      })
      if (held.second === null) {
        throw new Error('the second shell did not mount')
      }
    },
    removeHolder: () => {
      act(() => {
        tree.update(<Shells holder={false} second />)
      })
    },
    screens,
    drain: () => {
      routing.routingQueue.run(ref)
    },
    commitRoute: (pathname) => {
      router.pathname = pathname
      act(() => {
        tree.update(<Screen />)
      })
    }
  }
}

// The latch outlives a tree that is only dropped, so each case unmounts its own.
const mounted: ReturnType<typeof mountTree>[] = []

beforeEach(() => {
  router.pathname = '/h/host-a/tasks'
})

function unmountAll(): void {
  act(() => {
    for (const tree of mounted.splice(0)) {
      tree.unmount()
    }
  })
}

afterEach(() => {
  unmountAll()
  // A screen mounted after every other one is gone must still be able to pop.
  const probe = mount(['home', 'host'])
  expect(probe.pop(), 'a case left the stack latch set').toBe('popped')
  unmountAll()
})

describe('a page that asks to go back twice in one batch', () => {
  it('pops once, because the second frame reads a stack the first has not left yet', () => {
    const harness = mount(['home', 'host', 'tasks'])
    // One native batch: both frames are dispatched before React commits anything.
    expect(harness.pop()).toBe('popped')
    expect(harness.pop()).toBe('pop-pending')
    harness.drain()
    // Without the latch both `GO_BACK`s are queued and this is `['home']` — the host screen the
    // page was opened over is gone.
    expect(harness.screens).toEqual(['home', 'host'])
  })

  it('takes the next pop once the route the first one produced has committed', () => {
    const harness = mount(['home', 'host', 'tasks'])
    expect(harness.pop()).toBe('popped')
    harness.drain()
    harness.commitRoute('/h/host-a')
    expect(harness.pop()).toBe('popped')
    harness.drain()
    expect(harness.screens).toEqual(['home'])
  })

  it('refuses with its own reason when the stack has nothing to pop', () => {
    const harness = mount(['home'])
    expect(harness.pop()).toBe('nothing-to-pop')
    harness.drain()
    expect(harness.screens).toEqual(['home'])
  })
})

// A pushed route leaves both shells mounted over one stack, so the latch cannot be per screen.
describe('two shells over one stack', () => {
  it('share the latch, so the second one cannot pop what the first already queued', () => {
    const harness = mount(['home', 'host', 'tasks'])
    harness.mountSecondShell()
    expect(harness.pop()).toBe('popped')
    expect(harness.secondPop()).toBe('pop-pending')
    harness.drain()
    expect(harness.screens).toEqual(['home', 'host'])
  })

  it('release the latch when the screen holding it goes away, so a stick cannot outlive it', () => {
    const harness = mount(['home', 'host', 'tasks'])
    harness.mountSecondShell()
    expect(harness.pop()).toBe('popped')
    // The pop is discarded rather than committed, which is what `routingQueue.run` does when the
    // container ref is gone: no route commits, so nothing else would ever clear this.
    harness.removeHolder()
    expect(harness.secondPop()).toBe('popped')
  })
})
