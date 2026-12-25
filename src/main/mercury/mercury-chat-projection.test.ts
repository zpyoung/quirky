import { describe, expect, it } from 'vitest'
import { MercuryChatProjection, type MercuryChatUpdate } from './mercury-chat-projection'
import type { MercuryEvent } from './mercury-native-connection'

const SESSION = 'session-1'
const EPOCH = 'epoch-a'
const ADMISSION = 'admission-1'

function event(
  seq: number | null,
  type: string,
  payload: Record<string, unknown>,
  overrides: Partial<MercuryEvent> = {}
): MercuryEvent {
  return {
    type,
    sessionId: SESSION,
    seq,
    replayEpoch: EPOCH,
    admissionId: ADMISSION,
    executionGeneration: 1,
    replayed: false,
    payload,
    ...overrides
  }
}

/** A short turn as the fork streams it: start, two deltas, completion. */
function helloTurn(): MercuryEvent[] {
  return [
    event(1, 'message.start', { turn_id: ADMISSION }),
    event(2, 'message.delta', { text: 'Hello ', turn_id: ADMISSION, segment: 0, offset: 0 }),
    event(3, 'message.delta', { text: 'there.', turn_id: ADMISSION, segment: 0, offset: 6 }),
    event(4, 'message.complete', { status: 'complete', text: 'Hello there.', error: null })
  ]
}

function run(projection: MercuryChatProjection, events: MercuryEvent[]): MercuryChatUpdate[] {
  return events.flatMap((entry) => projection.ingest(entry))
}

function terminals(updates: MercuryChatUpdate[]): MercuryChatUpdate[] {
  return updates.filter((update) => update.kind === 'turn-ended')
}

function lastRow(updates: MercuryChatUpdate[], itemId: string): unknown {
  return updates
    .flatMap((update) =>
      update.kind === 'item' && update.item.itemId === itemId ? [update.item.body] : []
    )
    .at(-1)
}

describe('Mercury chat projection', () => {
  it('renders one terminal result for a turn delivered twice', () => {
    const projection = new MercuryChatProjection(SESSION)
    const turn = helloTurn()
    const updates = run(projection, [...turn, ...turn, turn[3]])
    expect(terminals(updates)).toEqual([
      { kind: 'turn-ended', admissionId: ADMISSION, state: 'completed', outcome: 'success' }
    ])
    expect(lastRow(updates, `mercury:${ADMISSION}:message:0`)).toMatchObject({
      blocks: [{ type: 'text', text: 'Hello there.' }],
      state: 'completed'
    })
    expect(projection.position).toEqual({ lastSequence: 4, replayEpoch: EPOCH })
  })

  it('treats a replayed overlap of already-applied deltas as nothing new', () => {
    const projection = new MercuryChatProjection(SESSION)
    const [start, first, second] = helloTurn()
    run(projection, [start, first, second])
    const replayedOverlap = { ...second, seq: 4, replayed: true }
    expect(projection.ingest(replayedOverlap)).toEqual([])
  })

  it('stops at a missing frame and asks for a resume instead of guessing', () => {
    const projection = new MercuryChatProjection(SESSION)
    const [start, , second, complete] = helloTurn()
    const updates = run(projection, [start, second, complete])
    expect(updates.filter((update) => update.kind === 'resync')).toEqual([
      { kind: 'resync', reason: 'gap' }
    ])
    expect(terminals(updates)).toEqual([])
    expect(projection.resyncRequired).toBe('gap')
    expect(projection.position).toEqual({ lastSequence: 1, replayEpoch: EPOCH })
  })

  it('stops on a new replay epoch and on a replay gap from backpressure', () => {
    const projection = new MercuryChatProjection(SESSION, {
      cursor: { lastSequence: 4, replayEpoch: EPOCH }
    })
    expect(projection.ingest(event(5, 'message.start', {}, { replayEpoch: 'epoch-b' }))).toEqual([
      { kind: 'resync', reason: 'epoch' }
    ])
    const other = new MercuryChatProjection(SESSION)
    expect(other.ingest(event(null, 'session.replay_gap', { snapshot_required: true }))).toEqual([
      { kind: 'resync', reason: 'replay-gap' }
    ])
  })

  it('resumes from a snapshot cursor and applies only what follows it', () => {
    const projection = new MercuryChatProjection(SESSION)
    const [start, , second, complete] = helloTurn()
    run(projection, [start, second])
    projection.restart({ lastSequence: 3, replayEpoch: EPOCH }, [])
    const updates = run(projection, [second, complete])
    expect(terminals(updates)).toHaveLength(1)
  })

  it('adopts a turn joined mid-message after a restart, with the full text at completion', () => {
    const projection = new MercuryChatProjection(SESSION, {
      cursor: { lastSequence: 2, replayEpoch: EPOCH }
    })
    const [, , second, complete] = helloTurn()
    const updates = run(projection, [second, complete])
    expect(updates.some((update) => update.kind === 'resync')).toBe(false)
    expect(lastRow(updates, `mercury:${ADMISSION}:message:0`)).toMatchObject({
      blocks: [{ type: 'text', text: 'Hello there.' }]
    })
    expect(terminals(updates)).toHaveLength(1)
  })

  it('reconciles a completion the stream never showed from the receipt, once', () => {
    const projection = new MercuryChatProjection(SESSION)
    run(projection, helloTurn().slice(0, 2))
    const receipt = {
      admissionId: ADMISSION,
      status: 'terminal' as const,
      outcome: 'complete',
      executionGeneration: 1,
      authorityEpoch: 1,
      sequence: 1,
      resultText: 'Hello there.',
      unknownExecution: false
    }
    const first = projection.applyReceipt(receipt)
    expect(terminals(first)).toHaveLength(1)
    expect(projection.applyReceipt(receipt)).toEqual([])
    expect(
      run(
        projection,
        [helloTurn()[3]].map((entry) => ({ ...entry, seq: 3 }))
      )
    ).toEqual([])
  })

  it('keeps an unknown outcome visible and unsettled', () => {
    const projection = new MercuryChatProjection(SESSION)
    const updates = projection.applyReceipt({
      admissionId: ADMISSION,
      status: 'unknown',
      outcome: null,
      executionGeneration: 1,
      authorityEpoch: 2,
      sequence: 1,
      resultText: null,
      unknownExecution: false
    })
    expect(terminals(updates)).toEqual([])
    expect(lastRow(updates, `mercury:${ADMISSION}:turn`)).toMatchObject({ state: 'unverifiable' })
    expect(lastRow(updates, `mercury:${ADMISSION}:unknown`)).toMatchObject({
      kind: 'status',
      tone: 'warning'
    })
  })

  it('keeps the reply a lost turn streamed when it is resolved with no text', () => {
    const projection = new MercuryChatProjection(SESSION)
    run(projection, helloTurn().slice(0, 2))
    const receipt = {
      admissionId: ADMISSION,
      outcome: null,
      executionGeneration: 1,
      authorityEpoch: 2,
      sequence: 1,
      resultText: null,
      unknownExecution: false
    }
    projection.applyReceipt({ ...receipt, status: 'unknown' })
    const resolved = projection.applyReceipt({
      ...receipt,
      status: 'terminal',
      outcome: 'interrupted',
      resultText: '',
      unknownExecution: true
    })
    expect(lastRow(resolved, `mercury:${ADMISSION}:message:0`)).toBeUndefined()
    expect(terminals(resolved)).toHaveLength(1)
  })

  it('records a stop Quirky asked for as a cancellation, and one it did not as an interruption', () => {
    const asked = new MercuryChatProjection(SESSION)
    asked.ingest(event(1, 'message.start', {}))
    asked.noteCancelRequested(ADMISSION)
    const stopped = asked.ingest(
      event(2, 'message.complete', { status: 'interrupted', text: 'Wai' })
    )
    expect(terminals(stopped)).toEqual([
      { kind: 'turn-ended', admissionId: ADMISSION, state: 'interrupted', outcome: 'cancellation' }
    ])
    const unasked = new MercuryChatProjection(SESSION)
    unasked.ingest(event(1, 'message.start', {}))
    const ended = unasked.ingest(event(2, 'message.complete', { status: 'interrupted', text: '' }))
    expect(terminals(ended)).toEqual([
      { kind: 'turn-ended', admissionId: ADMISSION, state: 'interrupted' }
    ])
  })

  it('opens an approval once, settles it, and drops a prompt the snapshot no longer offers', () => {
    const projection = new MercuryChatProjection(SESSION)
    const request = event(1, 'approval.request', {
      kind: 'approval',
      prompt_id: 'prompt-1',
      request_id: 'prompt-1',
      execution_generation: 1,
      choices: ['once', 'deny', 'always'],
      tool_name: 'terminal',
      command: 'terminal({"command":"ls"})'
    })
    const opened = projection.ingest(request)
    expect(opened).toContainEqual({
      kind: 'prompt-opened',
      prompt: {
        promptId: 'prompt-1',
        kind: 'approval',
        admissionId: ADMISSION,
        executionGeneration: 1,
        choices: ['once', 'deny']
      }
    })
    expect(projection.ingest({ ...request, seq: 2 })).toEqual([])
    const stale = projection.restart({ lastSequence: 9, replayEpoch: EPOCH }, [])
    expect(stale).toContainEqual({ kind: 'prompt-closed', promptId: 'prompt-1' })
    expect(lastRow(stale, 'mercury:prompt:prompt-1')).toMatchObject({
      kind: 'approval',
      title: 'Allow terminal?',
      resolution: { state: 'cancelled' }
    })
    expect(projection.openPrompts()).toEqual([])
  })

  it('ends a turn with its prompts, so no answer can follow its result', () => {
    const projection = new MercuryChatProjection(SESSION)
    projection.ingest(
      event(1, 'clarify.request', {
        request_id: 'ask-1',
        execution_generation: 1,
        question: 'Which?',
        choices: ['a', 'b']
      })
    )
    const updates = projection.ingest(
      event(2, 'message.complete', { status: 'complete', text: 'done' })
    )
    expect(updates).toContainEqual({ kind: 'prompt-closed', promptId: 'ask-1' })
    expect(projection.openPrompts()).toEqual([])
  })

  it('bounds tool output and counts events it has no row for', () => {
    const projection = new MercuryChatProjection(SESSION)
    projection.ingest(
      event(1, 'tool.start', { tool_id: 't1', name: 'read_file', args: { path: 'a' } })
    )
    const done = projection.ingest(
      event(2, 'tool.complete', {
        tool_id: 't1',
        name: 'read_file',
        result_text: 'x'.repeat(200_000)
      })
    )
    const body = lastRow(done, 'mercury:tool:t1')
    expect(body).toMatchObject({
      state: 'completed',
      output: { truncated: true, byteLength: 200_000 }
    })
    projection.ingest(event(3, 'subagent.progress', {}))
    expect(projection.ignoredEvents).toBe(1)
  })
})
