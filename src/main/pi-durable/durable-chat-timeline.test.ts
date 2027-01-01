import { afterEach, expect, it } from 'vitest'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  closeProviderTimelineRigs,
  messageText,
  openProviderTimelineRig,
  SESSION,
  type ProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { settleStaleStructuredAgentSessionState } from '../native-chat/agent-session-wire/structured-agent-session-dead-generation-settlement'
import { PiDurableChatTimeline } from './durable-chat-timeline'
import type { PiDurableChatEvent } from './durable-worker-protocol'

const AGENT = 'pi-durable'
const RUN: PiDurableChatEvent = { kind: 'run', run: 1, requests: [] }
const answer = (text: string, done: boolean): PiDurableChatEvent => ({
  kind: 'answer',
  answer: 2,
  text,
  done
})
const cutOff = (text: string): PiDurableChatEvent => ({
  kind: 'answer',
  answer: 2,
  text,
  done: true,
  cut: true
})
const RETRY: PiDurableChatEvent = { kind: 'retry', attempt: 1 }
const ended = (reason: string | null): PiDurableChatEvent => ({
  kind: 'run-ended',
  run: 1,
  reason
})

afterEach(closeProviderTimelineRigs)

function startWorker(rig: ProviderTimelineRig, generation: string) {
  const lane = new JsonlRpcTimelineLane({
    sink: rig.sink,
    sessionId: SESSION,
    agent: AGENT,
    generation,
    namespace: SESSION,
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  const timeline = new PiDurableChatTimeline({
    lane,
    journal: rig.sink.journalItems,
    agent: AGENT,
    agentName: () => 'Practice agent',
    sessionId: SESSION,
    conversation: 'conversation',
    generation,
    requestedAt: () => undefined,
    modelFailure: () => null,
    onRunEnded: () => {}
  })
  return {
    show: (events: PiDurableChatEvent[], more?: boolean) =>
      timeline.apply({ type: 'chat', cursor: 0, events, ...(more ? { more } : {}) }),
    turnOfRun: () => timeline.turnIdOf(1),
    stop: async () => {
      lane.flush()
      await rig.rows()
      lane.dispose()
    }
  }
}

/** What each worker says, frame by frame. Every one but the last then dies. */
async function chatAfter(workers: PiDurableChatEvent[][][]) {
  const rig = await openProviderTimelineRig()
  const turnsOfRun: string[] = []
  for (const [index, frames] of workers.entries()) {
    const generation = `gen-${index + 1}`
    if (index > 0) {
      await settleStaleStructuredAgentSessionState({
        journal: rig.journal,
        sessionId: SESSION,
        fence: 1,
        acquisitionGeneration: generation,
        deathEvidence: null
      })
    }
    const worker = startWorker(rig, generation)
    frames.forEach((events, frame) => worker.show(events, frame < frames.length - 1))
    turnsOfRun.push(worker.turnOfRun())
    await worker.stop()
  }
  const rows = await rig.rows()
  return {
    texts: rows.flatMap(({ body }) => messageText(body) ?? []),
    notes: rows.flatMap(({ body }) => (body?.kind === 'status' ? [body.text] : [])),
    outcomes: (await rig.turns()).map(({ outcome }) => outcome),
    turnsOfRun,
    turnIds: (await rig.turns()).map(({ turnId }) => turnId)
  }
}

/** The first worker shows more than it saves, then dies; the next one repeats what was saved. */
const replayAfterDeath = (frames: PiDurableChatEvent[][]) =>
  chatAfter([[[RUN, answer('A long answer', false)]], frames])

it.each([
  ['one frame', [[RUN, answer('A long', true), ended('aborted')]]],
  ['two frames', [[RUN, answer('A long', true)], [ended('aborted')]]]
])('shows a stopped answer once when less of it was saved, told in %s', async (_name, frames) => {
  const { texts, outcomes } = await replayAfterDeath(frames)
  expect(texts).toEqual(['A long answer'])
  expect(outcomes).toHaveLength(1)
})

it('shows a finished answer that is shorter than what its dead worker had streamed', async () => {
  const { texts, notes, outcomes } = await replayAfterDeath([
    [RUN, answer('A long', true), ended(null)]
  ])
  expect(texts).toEqual(['A long'])
  expect(notes).toEqual([expect.stringContaining('The whole answer follows')])
  expect(outcomes.at(-1)).toBe('success')
})

it.each([
  ['says that it was cut', cutOff('A long ans')],
  ['is from before that was said', answer('A long ans', true)]
])('shows an answer once that two workers died on, when the third %s', async (_name, saved) => {
  const { texts, notes, outcomes } = await chatAfter([
    [[RUN, answer('A long', false)]],
    [[RUN, answer('A long answer', false)]],
    [[RUN, saved, ended('aborted')]]
  ])
  expect(texts).toEqual(['A long answer'])
  expect(notes).toEqual([expect.stringContaining('started it again')])
  expect(outcomes).toHaveLength(2)
})

const DIED_WHILE_STREAMING = [[RUN, answer('A long', false)]]
const WROTE_IT_AGAIN = [[answer('Another', false)], [answer('Another answer', true), ended(null)]]

it('keeps what a dead worker saved of an answer until all of it is there', async () => {
  const { texts, notes, outcomes } = await chatAfter([
    DIED_WHILE_STREAMING,
    [[RUN, cutOff('A long ans'), RETRY]]
  ])
  expect(texts).toEqual(['A long ans'])
  expect(notes).toEqual([])
  expect(outcomes).toHaveLength(2)
})

it.each([
  ['says that it was cut', cutOff('A long ans'), 1],
  ['is from before that was said', answer('A long ans', true), 2]
])(
  'shows the whole answer after the saved start of it, when the worker %s',
  async (_name, saved, cutOffs) => {
    const { texts, notes, outcomes } = await chatAfter([
      DIED_WHILE_STREAMING,
      [[RUN, saved, RETRY], ...WROTE_IT_AGAIN]
    ])
    expect(texts).toEqual(['Another answer'])
    expect(notes).toEqual(Array(cutOffs).fill(expect.stringContaining('The whole answer follows')))
    expect(outcomes.at(-1)).toBe('success')
  }
)

it('shows the whole answer when one worker wrote it twice, also after that is repeated', async () => {
  const saved = [[RUN, cutOff('A long ans'), answer('Another answer', true), ended(null)]]
  const { texts, notes, outcomes } = await chatAfter([
    [[RUN, answer('A long', false)], [cutOff('A long ans'), RETRY], ...WROTE_IT_AGAIN],
    saved,
    saved
  ])
  expect(texts).toEqual(['Another answer'])
  expect(notes).toEqual([expect.stringContaining('The whole answer follows')])
  expect(outcomes).toEqual(['success'])
})

it('names the turn that shows a run, also when the run went on under a later worker', async () => {
  const { turnsOfRun, turnIds } = await chatAfter([
    DIED_WHILE_STREAMING,
    [[RUN, answer('A long answer', true), ended(null)]]
  ])
  expect(turnIds).toHaveLength(2)
  expect(turnsOfRun).toEqual(turnIds)
})
