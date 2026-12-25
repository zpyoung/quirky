// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import { useAppStore } from '@/store'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import LoopsPanel from './LoopsPanel'
import {
  LEAF_ID,
  makePairedLoop,
  MIRRORED_TAB_ID,
  setFolderOwners,
  setPairedContact
} from './paired-loop-host.test-fixture'
import { pairedLoopsStore } from './paired-loops-store'

const hostLoops = vi.hoisted((): LoopSnapshot[] => [])

vi.mock('@/lib/reveal-terminal-pane', () => ({ revealTerminalPane: vi.fn(() => true) }))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: async () => [...hostLoops]
}))

const initialState = useAppStore.getInitialState()

beforeEach(() => {
  useAppStore.setState(initialState, true)
  useAppStore.setState({
    runtimeEnvironments: [
      {
        id: 'env-a',
        name: 'Studio',
        createdAt: 0,
        updatedAt: 0,
        lastUsedAt: null,
        runtimeId: 'runtime-1',
        endpoints: [],
        preferredEndpointId: 'e1'
      }
    ],
    activeWorktreeId: 'folder:f1'
  })
  setPairedContact('env-a', 'live')
  setFolderOwners('runtime:env-a')
})

afterEach(() => {
  cleanup()
  hostLoops.length = 0
  pairedLoopsStore.setState({ reads: new Map() })
  useAppStore.setState(initialState, true)
})

it('asks nothing of a lost host when a loop has no tab to show', async () => {
  hostLoops.push(makePairedLoop({ detached: true }))
  await act(async () => {
    render(<LoopsPanel visible />)
  })
  const row = screen.getByRole('button', { name: /Fix the flaky tests/ })
  expect(row).toBeEnabled()

  act(() => setPairedContact('env-a', 'lost'))
  expect(row).toBeDisabled()
})

it('opens the mirrored tab of a paired loop and marks the row when its host is lost', async () => {
  hostLoops.push(makePairedLoop())
  await act(async () => {
    render(<LoopsPanel visible />)
  })
  fireEvent.click(screen.getByRole('button', { name: /Fix the flaky tests/ }))

  expect(revealTerminalPane).toHaveBeenCalledWith({
    worktreeId: 'folder:f1',
    tabId: MIRRORED_TAB_ID,
    leafId: LEAF_ID,
    executionHostId: 'runtime:env-a'
  })

  act(() => setPairedContact('env-a', 'lost'))
  expect(screen.getByRole('button', { name: /Fix the flaky tests/ })).toHaveTextContent(
    'Out of date'
  )
  expect(screen.queryByText('This host does not report loops.')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Start a loop' })).not.toBeInTheDocument()
})
