// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { parseScreenContextEnvelope } from '../../../../shared/avatar/avatar-envelopes'

type MockState = { state: Record<string, unknown>; listeners: Set<() => void> }

const mocks = vi.hoisted((): MockState => ({
  state: {},
  listeners: new Set<() => void>()
}))

vi.mock('@/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
      useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener)
          return () => mocks.listeners.delete(listener)
        },
        () => selector(mocks.state)
      )
  }
})

import { AvatarContextChip } from './AvatarContextChip'
import { useNextSendScreenContext, type NextSendScreenContext } from './use-screen-context'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

const OPEN_FILE = {
  id: '/src/billing/src/invoices/totals.ts',
  filePath: '/src/billing/src/invoices/totals.ts',
  relativePath: 'src/invoices/totals.ts',
  mode: 'diff',
  // never read into the context: only the path and mode are
  content: 'const total = roundHalfEven(sum(lines))'
}

function storeState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    activeView: 'terminal',
    activeWorktreeId: 'wt-billing',
    activeWorkspaceExecutionHostId: 'local',
    activeTabId: 'tab-editor',
    activeTabType: 'editor',
    activeFileId: OPEN_FILE.id,
    openFiles: [OPEN_FILE],
    getKnownWorktreeById: (id: string) =>
      id === 'wt-billing' ? { displayName: 'refactor-invoices', repoId: 'r1' } : undefined,
    repos: [{ id: 'r1', displayName: 'billing-api' }],
    ...overrides
  }
}

function setStore(next: Record<string, unknown>): void {
  act(() => {
    mocks.state = next
    mocks.listeners.forEach((listener) => listener())
  })
}

let latest: NextSendScreenContext | null = null

function Harness(): React.JSX.Element | null {
  const screen = useNextSendScreenContext()
  latest = screen
  return screen.context ? (
    <AvatarContextChip context={screen.context} onClear={screen.clear} />
  ) : null
}

let container: HTMLDivElement
let root: Root

function chip(): HTMLElement | null {
  return container.querySelector('[data-testid="avatar-context-chip"]')
}

function takeEnvelope(): string | null {
  let envelope: string | null = null
  act(() => {
    envelope = latest?.takeEnvelope() ?? null
  })
  return envelope
}

beforeEach(() => {
  mocks.state = storeState()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<Harness />))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('AvatarContextChip', () => {
  it('names what this window shows and sends it as the screen-context envelope', () => {
    expect(chip()?.textContent).toContain('refactor-invoices · billing-api · totals.ts diff')

    const { ctx } = parseScreenContextEnvelope(`${takeEnvelope()}\nkeep it small`)
    expect(ctx).toMatchObject({
      view: 'terminal',
      worktreeId: 'wt-billing',
      hostId: 'local',
      tab: { type: 'editor', id: 'tab-editor' },
      file: { relativePath: 'src/invoices/totals.ts', mode: 'diff' }
    })
    expect(JSON.stringify(ctx)).not.toContain('roundHalfEven')
  })

  it('drops the context for one send when cleared, then shows it again', () => {
    const clear = [...container.querySelectorAll('button')][0]
    act(() => clear?.click())

    expect(chip()).toBeNull()
    expect(takeEnvelope()).toBeNull()
    expect(chip()).not.toBeNull()
    expect(takeEnvelope()).not.toBeNull()
  })

  it('shows a new screen after you move, even if you cleared the last one', () => {
    act(() => container.querySelector('button')?.click())
    setStore(storeState({ activeView: 'avatar-rules' }))

    expect(chip()?.textContent).toContain('Avatar rules')
    expect(parseScreenContextEnvelope(`${takeEnvelope()}\nhi`).ctx).toMatchObject({
      view: 'avatar-rules',
      label: 'Avatar rules'
    })
  })

  it('names a remote folder and restores its suggestion after exactly one context-free send', () => {
    setStore(
      storeState({
        activeWorkspaceKey: 'folder:docs',
        activeWorktreeId: null,
        activeWorkspaceExecutionHostId: 'runtime:builder',
        runtimeEnvironments: [{ id: 'builder', name: 'build-host' }],
        folderWorkspaces: [{ id: 'docs', name: 'Docs', executionHostId: 'runtime:builder' }],
        activeTabId: null,
        activeFileId: null
      })
    )
    expect(chip()?.textContent).toContain('build-host / Docs')
    act(() => container.querySelector('button')?.click())
    expect(latest?.peekEnvelope()).toBeNull()
    expect(latest?.peekEnvelope()).toBeNull()
    expect(takeEnvelope()).toBeNull()
    expect(chip()?.textContent).toContain('build-host / Docs')
    expect(parseScreenContextEnvelope(`${takeEnvelope()}\nWhat needs me?`).ctx).toMatchObject({
      label: 'build-host / Docs',
      worktreeId: 'folder:docs',
      hostId: 'runtime:builder',
      tab: null,
      file: null
    })
  })

  it('does not suggest the floating terminal or its file', () => {
    setStore(storeState({ activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID }))
    expect(parseScreenContextEnvelope(`${takeEnvelope()}\nHi`).ctx).toMatchObject({
      label: 'Home',
      worktreeId: null,
      hostId: null,
      tab: null,
      file: null
    })
  })

  it('consumes a cleared suggestion synchronously for consecutive sends', () => {
    const envelopes: (string | null)[] = []
    act(() => {
      latest?.clear()
      envelopes.push(latest?.takeEnvelope() ?? null)
      envelopes.push(latest?.takeEnvelope() ?? null)
    })
    expect(envelopes[0]).toBeNull()
    expect(parseScreenContextEnvelope(`${envelopes[1]}\nHi`).ctx?.worktreeId).toBe('wt-billing')
  })

  it('reads the home screen when no workspace is open', () => {
    setStore(storeState({ activeWorktreeId: null }))

    expect(chip()?.textContent).toContain('Home')
  })
})
