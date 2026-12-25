// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  olderHostExpectation,
  olderHostWithResult
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import { LOOPS_DECISIONS_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { LoopRail } from '../LoopRail'
import {
  HOST_TAB_ID,
  LEAF_ID,
  MIRRORED_TAB_ID,
  setFolderOwners,
  setPairedContact
} from '../paired-loop-host.test-fixture'
import { pairedLoopsStore, recordPairedLoopList } from '../paired-loops-store'

const rpc = vi.hoisted(() => ({
  call: vi.fn<(method: string, params: unknown) => Promise<unknown>>()
}))

vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: (_target: unknown, method: string, params: unknown) => rpc.call(method, params)
}))

const initialState = useAppStore.getInitialState()
const CURRENT_HOST = [...olderHostWithResult.capabilities, LOOPS_DECISIONS_RUNTIME_CAPABILITY]
const loop: LoopSnapshot = {
  ...olderHostWithResult.loop,
  tab: { tabId: HOST_TAB_ID, paneKey: `${HOST_TAB_ID}:${LEAF_ID}` }
}

const answers = (): unknown[] =>
  rpc.call.mock.calls.filter(([method]) => method !== 'loops:iterations')
const restore = (): HTMLElement => screen.getByRole('button', { name: 'Restore files' })
const keep = (): HTMLElement => screen.getByRole('button', { name: 'Keep current work' })

beforeEach(() => {
  useAppStore.setState(initialState, true)
  setFolderOwners('runtime:env-a')
  setPairedContact('env-a', 'live', olderHostWithResult.capabilities)
  recordPairedLoopList('env-a', [loop])
  rpc.call.mockReset()
  rpc.call.mockImplementation(async (method) => (method === 'loops:iterations' ? [] : loop))
})

afterEach(() => {
  cleanup()
  pairedLoopsStore.setState({ reads: new Map() })
  useAppStore.setState(initialState, true)
})

it('shows an older host its result and one reason, then sends only what is pressed after it returns', async () => {
  render(<LoopRail paneKey={`${MIRRORED_TAB_ID}:${LEAF_ID}`} />)

  for (const result of olderHostExpectation.resultText) {
    expect(screen.getByText(result)).toBeInTheDocument()
  }
  expect(screen.getByText(olderHostExpectation.reasonText)).toBeInTheDocument()
  expect(keep()).toBeDisabled()
  expect(restore()).toBeDisabled()
  fireEvent.click(keep())

  act(() => setPairedContact('env-a', 'lost'))
  expect(
    screen.getAllByText("Quirky can't reach this host. Actions return when it reconnects.")
  ).toHaveLength(1)
  fireEvent.click(keep())
  act(() => setPairedContact('env-a', 'live', CURRENT_HOST))

  expect(restore()).toBeEnabled()
  expect(answers()).toEqual([])

  fireEvent.click(keep())
  await waitFor(() =>
    expect(answers()).toEqual([
      ['loops:decide', { loopId: 'loop-1', decisionId: 'decision-1', answer: 'decline' }]
    ])
  )
})
