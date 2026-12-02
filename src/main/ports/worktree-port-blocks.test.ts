import { describe, expect, it } from 'vitest'
import type { WorktreePortBlock } from '../../shared/worktree/port-block-types'
import {
  applyPortBlockEnv,
  portBlockEnv,
  WORKTREE_PORT_RANGE_END,
  WORKTREE_PORT_RANGE_START,
  WorktreePortBlocks
} from './worktree-port-blocks'

function createBlocks() {
  const stored: Record<string, WorktreePortBlock> = {}
  let saves = 0
  const blocks = new WorktreePortBlocks({
    blocks: () => stored,
    changed: () => {
      saves += 1
    }
  })
  return { blocks, stored, saves: () => saves }
}

const SLOT_COUNT = (WORKTREE_PORT_RANGE_END - WORKTREE_PORT_RANGE_START + 1) / 10

describe('WorktreePortBlocks', () => {
  it('hands out aligned blocks of 10 from the start of the range', () => {
    const { blocks } = createBlocks()
    expect(blocks.allocate('a')).toEqual({ start: 41000, size: 10 })
    expect(blocks.allocate('b')).toEqual({ start: 41010, size: 10 })
  })

  it('is idempotent per key and saves only the first time', () => {
    const { blocks, saves } = createBlocks()
    const first = blocks.allocate('a')
    expect(blocks.allocate('a')).toEqual(first)
    expect(blocks.get('a')).toEqual(first)
    expect(saves()).toBe(1)
  })

  it('never hands one block to two keys across the whole range', () => {
    const { blocks, stored } = createBlocks()
    for (let index = 0; index < SLOT_COUNT; index += 1) {
      expect(blocks.allocate(`k${index}`)).not.toBeNull()
    }
    const starts = Object.values(stored).map((block) => block.start)
    expect(new Set(starts).size).toBe(SLOT_COUNT)
    expect(Math.max(...starts) + 9).toBe(WORKTREE_PORT_RANGE_END)
  })

  it('returns null once the range is exhausted, and reuses a released block', () => {
    const { blocks } = createBlocks()
    for (let index = 0; index < SLOT_COUNT; index += 1) {
      blocks.allocate(`k${index}`)
    }
    expect(blocks.isExhausted()).toBe(true)
    expect(blocks.allocate('extra')).toBeNull()

    const freed = blocks.get('k3')
    expect(blocks.release('k3')).toBe(true)
    expect(blocks.release('k3')).toBe(false)
    expect(blocks.isExhausted()).toBe(false)
    expect(blocks.allocate('extra')).toEqual(freed)
  })

  it('ignores a malformed persisted row instead of reserving or returning it', () => {
    const { blocks, stored } = createBlocks()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates untrusted JSON read from disk.
    stored.bad = { start: 'x', size: 3 } as unknown as WorktreePortBlock
    expect(blocks.get('bad')).toBeNull()
    expect(blocks.allocate('bad')).toEqual({ start: 41000, size: 10 })
  })

  it('ignores an unaligned persisted block so a new block never overlaps it', () => {
    const { blocks, stored } = createBlocks()
    stored.legacy = { start: 41001, size: 10 }
    expect(blocks.get('legacy')).toBeNull()
    expect(blocks.allocate('a')).toEqual({ start: 41000, size: 10 })
    expect(blocks.allocate('legacy')).toEqual({ start: 41010, size: 10 })
  })
})

describe('port block env', () => {
  it('sets exactly the three variables to the first port', () => {
    expect(portBlockEnv({ start: 41020, size: 10 })).toEqual({
      PORT: '41020',
      QUIRKY_PORT: '41020',
      CONDUCTOR_PORT: '41020'
    })
  })

  it('is empty without a block and scrubs inherited values', () => {
    expect(portBlockEnv(null)).toEqual({})
    expect(
      applyPortBlockEnv({ PORT: '3000', QUIRKY_PORT: '1', CONDUCTOR_PORT: '2', KEEP: 'x' }, null)
    ).toEqual({ KEEP: 'x' })
  })

  it('overrides inherited values when a block exists', () => {
    expect(applyPortBlockEnv({ PORT: '3000' }, { start: 41030, size: 10 })).toMatchObject({
      PORT: '41030'
    })
  })
})
