// @vitest-environment happy-dom

import { toast } from 'sonner'
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { openLoopDraft } from './open-loop-draft'

vi.mock('sonner', () => ({ toast: { info: vi.fn() } }))

const TARGET = { operationId: 'draft-1', worktreeId: 'wt-1', name: 'Fix tests', prompt: 'Fix them' }

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ ...useAppStore.getInitialState() })
})

it('fills New loop in for the workspace', () => {
  openLoopDraft(TARGET)

  const { worktreeId, ...draft } = TARGET
  expect(useAppStore.getState().loopSetupDialog).toEqual({ open: true, worktreeId, draft })
  expect(toast.info).not.toHaveBeenCalled()
})

it('keeps the New loop that is already open', () => {
  useAppStore.getState().openLoopSetup({ worktreeId: 'wt-2' })

  openLoopDraft(TARGET)

  expect(useAppStore.getState().loopSetupDialog).toEqual({ open: true, worktreeId: 'wt-2' })
  expect(toast.info).toHaveBeenCalledExactlyOnceWith('Finish or close the open loop first.')
})
