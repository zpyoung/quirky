import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceTreeSnapshot } from '../../../git/turn-tree-snapshot'
import { TURN_START_SNAPSHOT_WAIT_MS, TurnStartSnapshots } from './turn-start-snapshots'

const SESSION = 'session-1'
const TREE = { tree: 'a'.repeat(40) }

describe('turn start snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function capture(
    starts: TurnStartSnapshots,
    send: string,
    snapshot: Promise<WorkspaceTreeSnapshot | null>,
    signal?: AbortSignal
  ) {
    const returned = vi.fn()
    const done = starts
      .capture(SESSION, send, { take: () => snapshot, writersAtSend: Promise.resolve([]) }, signal)
      .then(returned)
    return { done, returned }
  }

  it('holds the send until the tree is written', async () => {
    const starts = new TurnStartSnapshots()
    const snapshot = Promise.withResolvers<WorkspaceTreeSnapshot>()
    const { done, returned } = capture(starts, 'send-1', snapshot.promise)

    await vi.advanceTimersByTimeAsync(TURN_START_SNAPSHOT_WAIT_MS - 1)
    expect(returned).not.toHaveBeenCalled()
    snapshot.resolve(TREE)
    await done

    expect(starts.claim(SESSION, 'send-1')).toMatchObject({ outcome: 'ready', snapshot: TREE })
  })

  it('lets the send go after five seconds and never takes the late tree', async () => {
    const starts = new TurnStartSnapshots()
    const snapshot = Promise.withResolvers<WorkspaceTreeSnapshot>()
    const { done } = capture(starts, 'send-1', snapshot.promise)

    await vi.advanceTimersByTimeAsync(TURN_START_SNAPSHOT_WAIT_MS)
    await done
    snapshot.resolve(TREE)
    await vi.advanceTimersByTimeAsync(0)

    expect(starts.claim(SESSION, 'send-1')).toMatchObject({ outcome: 'late' })
    expect(TURN_START_SNAPSHOT_WAIT_MS).toBe(5_000)
  })

  it('says the snapshot failed when git could not write it', async () => {
    const starts = new TurnStartSnapshots()
    await capture(starts, 'send-1', Promise.resolve({ failed: 'boom' })).done
    await capture(starts, 'send-2', Promise.reject(new Error('no directory'))).done

    expect(starts.claim(SESSION, 'send-1')).toMatchObject({ outcome: 'failed' })
    expect(starts.claim(SESSION, 'send-2')).toMatchObject({ outcome: 'failed' })
  })

  it('returns as soon as the send is cancelled', async () => {
    const starts = new TurnStartSnapshots()
    const abort = new AbortController()
    const { done, returned } = capture(starts, 'send-1', new Promise(() => {}), abort.signal)

    abort.abort()
    await done

    expect(returned).toHaveBeenCalled()
  })

  it('gives each send only its own tree, and says when another turn has ended since', async () => {
    const starts = new TurnStartSnapshots()
    await capture(starts, 'send-1', Promise.resolve({ tree: '1'.repeat(40) })).done
    await capture(starts, 'send-2', Promise.resolve({ tree: '2'.repeat(40) })).done

    expect(starts.claim(SESSION, 'send-1')).toMatchObject({
      snapshot: { tree: '1'.repeat(40) },
      overtaken: false
    })
    starts.turnEnded(SESSION)

    expect(starts.claim(SESSION, 'send-2')).toMatchObject({
      snapshot: { tree: '2'.repeat(40) },
      overtaken: true
    })
    expect(starts.claim(SESSION, 'send-2')).toBeNull()
  })

  it('drops the tree of a send that never reached the agent', async () => {
    const starts = new TurnStartSnapshots()
    await capture(starts, 'send-1', Promise.resolve(TREE)).done

    starts.discard(SESSION, 'send-1')

    expect(starts.claim(SESSION, 'send-1')).toBeNull()
  })

  it('keeps nothing for a chat with no directory on this host', async () => {
    const starts = new TurnStartSnapshots()
    await capture(starts, 'send-1', Promise.resolve(null)).done

    expect(starts.claim(SESSION, 'send-1')).toBeNull()
  })
})
