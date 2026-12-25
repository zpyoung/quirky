// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type * as clientModule from './needs-you-client'
import {
  needsYouItemView,
  worktreeKeysWaiting,
  type NeedsYouAnswerDelivery,
  type NeedsYouItem
} from '../../../../shared/needs-you/needs-you-types'
import NeedsYouPanel from './NeedsYouPanel'

const mocks = vi.hoisted(() => ({ answer: vi.fn(), recent: vi.fn() }))

vi.mock('./needs-you-client', async (importOriginal) => ({
  ...(await importOriginal<typeof clientModule>()),
  answerNeedsYouItem: mocks.answer,
  readNeedsYouRecent: mocks.recent
}))

const initialState = useAppStore.getState()

const open: NeedsYouItem = needsYouItemView({
  id: 'itm_approval',
  kind: 'approval',
  source: { kind: 'plugin-approval', id: 'approval-1' },
  originalText: 'Ship the release?',
  title: 'Ship the release?',
  floor: null,
  blocked: true,
  informational: false,
  holdKey: 'approval-1',
  directNotice: null,
  hostId: 'local',
  remoteItemId: null,
  summary: null,
  deadlineAt: 0,
  state: 'direct',
  batchId: null,
  settledBy: null,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  answerOptions: [
    { id: 'approve', label: 'Approve' },
    { id: 'reject', label: 'Reject' }
  ],
  origin: {
    projectLabel: null,
    workspaceLabel: 'Workstreams',
    workspaceKind: null,
    worktreeId: null,
    paneKey: null,
    workstreamId: null,
    workstreamLabel: null,
    loopLabel: null,
    agentLabel: null
  }
})

function answered(answerDelivery?: NeedsYouAnswerDelivery): NeedsYouItem {
  return {
    ...open,
    state: 'resolved',
    resolution: {
      by: 'you',
      surface: 'desktop',
      answerLabel: 'Approve',
      reason: 'answered',
      at: Date.now()
    },
    ...(answerDelivery === undefined ? {} : { answerDelivery })
  }
}

function setHost(items: readonly NeedsYouItem[], endedRevision: number): void {
  useAppStore.setState({
    needsYouHosts: {
      local: {
        hostKey: 'local',
        environmentId: null,
        label: 'This computer',
        mode: 'ledger',
        items,
        waitingWorktreeIds: worktreeKeysWaiting(items),
        endedRevision
      }
    }
  })
}

function renderPanel(items: readonly NeedsYouItem[]): void {
  setHost(items, 0)
  render(
    <TooltipProvider>
      <NeedsYouPanel />
    </TooltipProvider>
  )
}

beforeEach(() => {
  mocks.answer.mockReset()
  mocks.recent.mockReset()
  mocks.recent.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

describe('Needs you answer delivery', () => {
  it.each([
    { delivery: 'pending', message: 'Sent “Approve”. Waiting for Workstreams to pick it up.' },
    { delivery: 'unconfirmed', message: 'Sent “Approved”.' },
    { delivery: undefined, message: 'Sent “Approved”.' }
  ] as const)('confirms a $delivery answer in the row', async ({ delivery, message }) => {
    mocks.answer.mockResolvedValueOnce(answered(delivery))
    renderPanel([open])

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))

    expect(await screen.findByText(message)).toBeInTheDocument()
  })

  it.each([
    { delivery: 'pending', waiting: true },
    { delivery: 'acknowledged', waiting: false },
    { delivery: 'unconfirmed', waiting: false }
  ] as const)('marks a $delivery answer in Recent: $waiting', async ({ delivery, waiting }) => {
    mocks.recent.mockResolvedValue([answered(delivery)])
    renderPanel([])
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Recent' }), { button: 0 })

    expect(await screen.findByText('Ship the release?')).toBeInTheDocument()
    expect(screen.queryByText('waiting to be picked up') !== null).toBe(waiting)
  })

  it('re-reads Recent after a pickup that changes no open item', async () => {
    mocks.recent.mockResolvedValue([answered('pending')])
    renderPanel([])
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Recent' }), { button: 0 })
    expect(await screen.findByText('waiting to be picked up')).toBeInTheDocument()

    mocks.recent.mockResolvedValue([answered('acknowledged')])
    act(() => setHost([], 1))

    await waitFor(() => expect(screen.queryByText('waiting to be picked up')).toBeNull())
  })
})
