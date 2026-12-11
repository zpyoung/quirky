import { describe, expect, it } from 'vitest'
import {
  applyAskStreamFrame,
  currentLiveAsksForWorktree,
  EMPTY_ASK_REGISTRY_STATE,
  liveAsksForPane,
  settledAsksForWorktree,
  type AskRegistryState
} from './ask-registry-state'
import {
  readAskStreamFrame,
  type AskStreamEvent,
  type AskStreamFrameInput
} from './ask-stream-frame-schema'

const SPEC = { questions: [{ id: 'q1', type: 'text', question: 'Name?' }] }

function event(overrides: Partial<AskStreamEvent> & { askId: string }): AskStreamEvent {
  return {
    seq: 1,
    epoch: 'e1',
    paneKey: 'pane-a',
    status: 'registered',
    spec: SPEC,
    worktreeId: 'wt-1',
    ...overrides
  }
}

function apply(start: AskRegistryState, ...input: AskStreamFrameInput[]): AskRegistryState {
  return input.reduce(applyAskStreamFrame, start)
}

describe('ask registry state', () => {
  it('shows only the earliest-registered live ask of a pane as current', () => {
    const state = apply(
      EMPTY_ASK_REGISTRY_STATE,
      { type: 'snapshot', event: event({ askId: 'a1', seq: 1 }) },
      { type: 'snapshot', event: event({ askId: 'a2', seq: 2 }) },
      { type: 'snapshot', event: event({ askId: 'b1', seq: 3, paneKey: 'pane-b' }) },
      { type: 'watermark', seq: 3, epoch: 'e1' }
    )
    expect(currentLiveAsksForWorktree(state, 'wt-1').map((ask) => ask.askId)).toEqual(['a1', 'b1'])
  })

  it('promotes the queued ask once the current one settles', () => {
    const state = apply(
      EMPTY_ASK_REGISTRY_STATE,
      { type: 'snapshot', event: event({ askId: 'a1' }) },
      { type: 'snapshot', event: event({ askId: 'a2', seq: 2 }) },
      { type: 'watermark', seq: 2, epoch: 'e1' },
      {
        type: 'event',
        event: event({
          askId: 'a1',
          seq: 3,
          status: 'answered',
          spec: undefined,
          result: { summary: 'Name: Ada', skipped: [] }
        })
      }
    )
    expect(currentLiveAsksForWorktree(state, 'wt-1').map((ask) => ask.askId)).toEqual(['a2'])
    expect(settledAsksForWorktree(state, 'wt-1')[0]?.result?.summary).toBe('Name: Ada')
  })

  it('keeps the earliest-registered ask current even when its event arrives second', () => {
    const state = apply(
      EMPTY_ASK_REGISTRY_STATE,
      {
        type: 'event',
        event: event({ askId: 'a2', seq: 5, createdAt: '2026-01-01T00:00:02.000Z' })
      },
      {
        type: 'event',
        event: event({ askId: 'a1', seq: 6, createdAt: '2026-01-01T00:00:01.000Z' })
      }
    )
    expect(currentLiveAsksForWorktree(state, 'wt-1').map((ask) => ask.askId)).toEqual(['a1'])
  })

  it('keeps a pane ask with no worktree for its pane but shows it in no worktree', () => {
    const state = apply(
      EMPTY_ASK_REGISTRY_STATE,
      { type: 'event', event: event({ askId: 'n1', worktreeId: null }) },
      {
        type: 'event',
        event: event({ askId: 'n2', worktreeId: null, paneKey: null, origin: 'cli' })
      }
    )
    expect(liveAsksForPane(state, 'pane-a').map((ask) => ask.askId)).toEqual(['n1'])
    expect(currentLiveAsksForWorktree(state, 'wt-1')).toEqual([])
    expect(state.asks.has('n2')).toBe(false)
  })

  it('shows every live no-pane ask of the worktree alongside pane asks', () => {
    const state = apply(
      EMPTY_ASK_REGISTRY_STATE,
      { type: 'event', event: event({ askId: 'p1', seq: 1 }) },
      { type: 'event', event: event({ askId: 'g1', seq: 2, paneKey: null, origin: 'cli' }) },
      { type: 'event', event: event({ askId: 'g2', seq: 3, paneKey: null, origin: 'cli' }) }
    )
    expect(currentLiveAsksForWorktree(state, 'wt-1').map((ask) => ask.askId)).toEqual([
      'p1',
      'g1',
      'g2'
    ])
  })

  it('keeps the native caller on one card in its original worktree dock through replay and settlement', () => {
    const callerSessionId = 'codex_00000000_0000_4000_8000_000000000001'
    const workspace = 'folder:workstream-home'
    const initial = event({
      askId: 'native-ask',
      paneKey: null,
      callerSessionId,
      worktreeId: workspace,
      origin: 'cli'
    })
    const ingest = (state: AskRegistryState, wire: unknown) => {
      const frame = readAskStreamFrame(wire)
      if (!frame) {
        throw new Error(`unexpected frame ${JSON.stringify(wire)}`)
      }
      return applyAskStreamFrame(state, frame)
    }
    const replay = [
      { type: 'snapshot', event: initial },
      { type: 'watermark', seq: 1, epoch: 'e1' },
      {
        type: 'event',
        event: { ...initial, seq: 2, callerSessionId: undefined, partial: { q1: { draft: 'Ada' } } }
      }
    ].reduce(ingest, EMPTY_ASK_REGISTRY_STATE)

    expect(currentLiveAsksForWorktree(replay, workspace)).toMatchObject([
      { askId: initial.askId, callerSessionId, paneKey: null, partial: { q1: { draft: 'Ada' } } }
    ])
    expect(currentLiveAsksForWorktree(replay, 'folder:other')).toEqual([])
    const settled = ingest(replay, {
      type: 'event',
      event: {
        ...initial,
        seq: 3,
        status: 'answered',
        spec: undefined,
        result: { summary: 'Name: Ada', skipped: [] }
      }
    })
    expect(currentLiveAsksForWorktree(settled, workspace)).toEqual([])
    expect(settledAsksForWorktree(settled, workspace)).toMatchObject([
      { askId: initial.askId, callerSessionId }
    ])
  })

  it('drops no-pane handoff asks, and no-pane asks from a host that sends no origin', () => {
    const state = apply(
      EMPTY_ASK_REGISTRY_STATE,
      { type: 'event', event: event({ askId: 'h1', paneKey: null, origin: 'handoff' }) },
      { type: 'event', event: event({ askId: 'u1', seq: 2, paneKey: null }) }
    )
    expect(state.asks.size).toBe(0)
  })

  it('drops an ask whose spec the shared validator rejects', () => {
    const state = apply(EMPTY_ASK_REGISTRY_STATE, {
      type: 'event',
      event: event({ askId: 'x', spec: { questions: [] } })
    })
    expect(state.asks.size).toBe(0)
  })

  it('replaces the pending set atomically at the watermark and keeps settled summaries', () => {
    const before = apply(
      EMPTY_ASK_REGISTRY_STATE,
      { type: 'snapshot', event: event({ askId: 'gone' }) },
      { type: 'watermark', seq: 1, epoch: 'e1' },
      { type: 'event', event: event({ askId: 'done', seq: 2, status: 'declined' }) }
    )
    const after = apply(
      before,
      { type: 'snapshot', event: event({ askId: 'fresh', seq: 5, epoch: 'e2' }) },
      { type: 'watermark', seq: 5, epoch: 'e2' }
    )
    expect([...after.asks.keys()].sort()).toEqual(['done', 'fresh'])
    expect(after.cursor).toEqual({ seq: 5, epoch: 'e2' })
  })

  it('tracks the resume cursor from events and clears it when the epoch changes', () => {
    const live = apply(
      EMPTY_ASK_REGISTRY_STATE,
      { type: 'watermark', seq: 4, epoch: 'e1' },
      { type: 'event', event: event({ askId: 'a1', seq: 9 }) }
    )
    expect(live.cursor).toEqual({ seq: 9, epoch: 'e1' })
    expect(apply(live, { type: 'end', reason: 'epoch_changed' }).cursor).toBeNull()
    expect(apply(live, { type: 'end', reason: 'closed' }).cursor).toEqual(live.cursor)
  })
})
