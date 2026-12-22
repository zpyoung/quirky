import { existsSync } from 'node:fs'
import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

type Doubles = { removalRejection: unknown; alerts: unknown[][] }

const doubles = vi.hoisted((): Doubles => ({
  removalRejection: new Error('still paired'),
  alerts: []
}))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Alert: {
      alert: (...args: unknown[]) => {
        doubles.alerts.push(args)
      }
    }
  })
)
vi.mock('./host-screen-header', () => ({ HostScreenHeader: () => null }))
vi.mock('./host-workspace-list', () => ({ HostWorkspaceList: () => null }))
vi.mock('./host-screen-overlays', () => ({ HostScreenOverlays: () => null }))
vi.mock('../transport/host-removal-lifecycle', () => ({
  removeHostAndCloseClient: () => Promise.reject(doubles.removalRejection)
}))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('../host-route-exit', () => ({ leaveHostRoute: vi.fn() }))

import { mountHookAsync, mountTree } from '../test-support/mounted-react'
import { useRouter } from 'expo-router'
import { PageHostRemovalUnavailableError } from '../transport/page-host-removal-refusal'
import { HostScreenView } from './host-screen-view'
import { useHostWorktreeActions } from './use-host-worktree-actions'
import type { HostScreenState } from './use-host-screen-state'

function byName(tree: ReactTestRenderer, name: string): ReactTestInstance[] {
  return tree.root.findAll((node) => String(node.type) === name)
}

function controllerWith(fields: { error: string; actionError: string }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `HostScreenView` reads `state.error` and then hands the controller to three mocked children, so these two fields are the whole reachable surface.
  return { state: fields } as unknown as Parameters<typeof HostScreenView>[0]['controller']
}

const render = (fields: { error: string; actionError: string }) =>
  mountTree(createElement(HostScreenView, { controller: controllerWith(fields) }))

type RemovalWrites = { action: string[]; identity: string[]; confirm: boolean[] }

/** One run of `handleRemoveHost` against a scripted rejection, reporting what it wrote. */
async function runRemoval(rejection: unknown): Promise<RemovalWrites> {
  doubles.alerts.length = 0
  doubles.removalRejection = rejection
  const writes: RemovalWrites = { action: [], identity: [], confirm: [] }
  const partialState = {
    setActionError: (value: string) => writes.action.push(value),
    setError: (value: string) => writes.identity.push(value),
    setConfirmRemoveHost: (value: boolean) => writes.confirm.push(value)
  }
  const actions = await mountHookAsync(
    () =>
      useHostWorktreeActions({
        client: null,
        connState: 'connected',
        embedded: false,
        fetchWorktrees: () => Promise.resolve(),
        forgetHostClient: () => {},
        hostId: 'host-a',
        pathname: '/h/host-a',
        router: useRouter(),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the removal path reads exactly these three setters and `hostId`; no other member of the state is reachable from it.
        state: partialState as unknown as HostScreenState
      }),
    undefined
  )
  await act(async () => {
    await actions.current.handleRemoveHost()
  })
  return writes
}

describe('a removal that failed', () => {
  it('keeps the list, the header and the overlays on screen', () => {
    // the confirm this failure re-opens lives in the overlays
    const tree = render({ error: '', actionError: 'Could not remove host. Please try again.' })
    expect(byName(tree, 'SafeAreaView')).toHaveLength(1)
    expect(byName(tree, 'Text')).toEqual([])
  })

  it('still lets the identity error take the whole screen, which is what it is for', () => {
    const tree = render({ error: 'Host not found', actionError: '' })
    expect(byName(tree, 'SafeAreaView')).toEqual([])
    expect(byName(tree, 'Text')[0]?.props.children).toBe('Host not found')
  })

  it('writes the transient surface and never the identity one, and raises no alert', async () => {
    const writes = await runRemoval(new Error('still paired'))
    expect(writes.action).toEqual(['Could not remove host. Please try again.'])
    expect(writes.identity).toEqual([])
    expect(writes.confirm).toEqual([true])
    // `Alert.alert` is a silent no-op in React Native Web
    expect(doubles.alerts).toEqual([])
  })

  it('says where removal happens when the page refuses, and re-offers nothing', async () => {
    const writes = await runRemoval(new PageHostRemovalUnavailableError())
    expect(writes.action).toEqual(['Remove this host from the host list in the Quirky app.'])
    expect(writes.confirm).toEqual([])
    expect(writes.identity).toEqual([])
  })

  it('renders from the same module on both platforms, so one check covers each', () => {
    // with no `.web.tsx` sibling, the two render assertions above hold for the page too
    for (const module of ['host-screen-view', 'host-workspace-list']) {
      expect(existsSync(new URL(`./${module}.web.tsx`, import.meta.url)), module).toBe(false)
    }
  })
})
