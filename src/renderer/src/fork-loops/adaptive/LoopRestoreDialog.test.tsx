// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LoopRestorePreview,
  LoopRestoreRecord
} from '../../../../shared/fork-loops/loop-checkpoint'
import { checkpointView } from '../../../../shared/fork-loops/loop-result-comparison.test-fixture'
import { LOCAL_LOOP_HOST } from '../loop-host'
import { LoopRestoreDialog } from './LoopRestoreDialog'

const previewRestore = vi.fn()
const applyRestore = vi.fn()
const onRestored = vi.fn()

const preview: LoopRestorePreview = {
  reference: checkpointView(2).reference,
  token: 'token-1',
  files: [
    { path: 'score.txt', change: 'replace', owner: 'loop', state: 'ready', reason: null },
    {
      path: 'mine.txt',
      change: 'remove',
      owner: 'other',
      state: 'needs-consent',
      reason: 'someone else changed it'
    },
    { path: 'open.txt', change: null, owner: 'unknown', state: 'blocked', reason: 'it is open' },
    { path: 'locked.txt', change: null, owner: 'other', state: 'kept', reason: 'it is protected' }
  ],
  diff: '-90\n+80\n',
  diffTruncated: false,
  effects: [
    { seq: 1, at: 1, iteration: null, kind: 'reported', description: 'Deployed to staging' }
  ],
  recovery: { state: 'full', reasons: [] }
}
const record = (overrides: Partial<LoopRestoreRecord>): LoopRestoreRecord => ({
  seq: 1,
  checkpoint: 2,
  trigger: 'user',
  state: 'applied',
  at: 1,
  files: ['score.txt'],
  reason: null,
  differs: [],
  diff: null,
  ...overrides
})
const box = (name: RegExp): HTMLElement => screen.getByRole('checkbox', { name })
const button = (name: string): HTMLElement => screen.getByRole('button', { name })

async function open(): Promise<void> {
  render(
    <LoopRestoreDialog
      loopId="loop-1"
      checkpoint={2}
      host={LOCAL_LOOP_HOST}
      onRestored={onRestored}
      onClose={vi.fn()}
    />
  )
  await screen.findByText('score.txt')
}

beforeEach(() => {
  previewRestore.mockReset().mockResolvedValue(preview)
  applyRestore.mockReset().mockResolvedValue(record({}))
  onRestored.mockReset()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { loops: { previewRestore, applyRestore } }
  })
})

afterEach(cleanup)

describe('LoopRestoreDialog', () => {
  it("ticks only the loop's own files and names what a restore can not undo", async () => {
    await open()
    expect(box(/score\.txt/)).toBeChecked()
    expect(box(/mine\.txt/)).not.toBeChecked()
    expect(box(/open\.txt/)).toBeDisabled()
    expect(box(/locked\.txt/)).toBeDisabled()
    expect(screen.getByText('someone else changed it')).toBeInTheDocument()
    expect(screen.getByText('Deployed to staging')).toBeInTheDocument()
    fireEvent.click(button('Restore 1 file'))
    expect(applyRestore).toHaveBeenCalledWith('loop-1', {
      checkpoint: 2,
      token: 'token-1',
      paths: ['score.txt']
    })
    expect(await screen.findByText('Restored 1 file.')).toBeInTheDocument()
    expect(onRestored).toHaveBeenCalledTimes(1)
  })

  it("asks to write someone else's file only once it was ticked", async () => {
    await open()
    fireEvent.click(box(/mine\.txt/))
    fireEvent.click(button('Restore 2 files'))
    expect(applyRestore).toHaveBeenCalledWith('loop-1', {
      checkpoint: 2,
      token: 'token-1',
      paths: ['score.txt', 'mine.txt'],
      includeNotOwned: true
    })
    await screen.findByRole('status')
  })

  it('keeps a conflict on screen and restores nothing until it was previewed again', async () => {
    applyRestore.mockResolvedValue(
      record({ state: 'conflict', files: [], reason: 'score.txt changed since the preview' })
    )
    await open()
    fireEvent.click(button('Restore 1 file'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Restored nothing. score.txt changed since the preview'
    )
    expect(screen.queryByRole('button', { name: 'Restore 1 file' })).not.toBeInTheDocument()
    previewRestore.mockResolvedValue({ ...preview, token: 'token-2' })
    fireEvent.click(button('Preview again'))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore 1 file' }))
    expect(applyRestore).toHaveBeenLastCalledWith(
      'loop-1',
      expect.objectContaining({ token: 'token-2' })
    )
  })
})
