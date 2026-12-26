// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  makeRecovery,
  olderHostExpectation,
  olderHostWithResult
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_RECOVERY_RUNTIME_CAPABILITY
} from '../../../../shared/fork-loops/capability'
import {
  LOOP_RECOVERY_UNSUPPORTED_TEXT,
  LOOP_WAIT_TEXT
} from '../../../../shared/fork-loops/loop-recovery-text'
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

const answers = (): [string, unknown][] =>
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
  expect(screen.queryByText(LOOP_RECOVERY_UNSUPPORTED_TEXT)).not.toBeInTheDocument()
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

it('keeps why a loop waits through an outage, and stops only the loop the person saw', async () => {
  const text = LOOP_WAIT_TEXT.loop_turn_unconfirmed
  const waiting: LoopSnapshot = {
    ...loop,
    ownerDecisions: undefined,
    pauseReason: 'interrupted-by-restart',
    revisions: { config: 1, action: 9 },
    recovery: makeRecovery('loop_turn_unconfirmed')
  }
  recordPairedLoopList('env-a', [waiting])
  const newHost = [...CURRENT_HOST, LOOPS_RECOVERY_RUNTIME_CAPABILITY]
  const stopNow = (): void => {
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    fireEvent.click(screen.getByRole('button', { name: 'Now' }))
  }
  setPairedContact('env-a', 'live', newHost)
  render(<LoopRail paneKey={`${MIRRORED_TAB_ID}:${LEAF_ID}`} />)
  expect(screen.getAllByText(text)).toHaveLength(1)
  expect(screen.getAllByText('Why it paused')).toHaveLength(1)

  act(() => setPairedContact('env-a', 'lost'))
  expect(screen.getByText(text)).toBeInTheDocument()
  expect(screen.queryByText(LOOP_RECOVERY_UNSUPPORTED_TEXT)).not.toBeInTheDocument()

  act(() => setPairedContact('env-a', 'live', newHost))
  expect(answers()).toEqual([])
  rpc.call.mockRejectedValueOnce(new Error('The loop changed since you looked at it.'))
  stopNow()
  expect(await screen.findByRole('alert')).toHaveTextContent('The loop changed')
  expect(answers().filter(([method]) => method === 'loops:stop')).toEqual([
    ['loops:stop', { loopId: 'loop-1', mode: 'now', expectedRevision: 9 }]
  ])
})

it('says once that an older host can not explain the wait, and never sends it a revision', async () => {
  const waiting = { ...loop, ownerDecisions: undefined, revisions: { config: 1, action: 9 } }
  recordPairedLoopList('env-a', [waiting])
  render(<LoopRail paneKey={`${MIRRORED_TAB_ID}:${LEAF_ID}`} />)
  expect(screen.getAllByText(LOOP_RECOVERY_UNSUPPORTED_TEXT)).toHaveLength(1)

  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  fireEvent.click(screen.getByRole('button', { name: 'Now' }))
  await waitFor(() =>
    expect(answers()).toContainEqual(['loops:stop', { loopId: 'loop-1', mode: 'now' }])
  )
})
