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
    stop: async () => {
      lane.flush()
      await rig.rows()
      lane.dispose()
    }
  }
}

/** The first worker shows more than it saves, then dies; the next one repeats what was saved. */
async function replayAfterDeath(frames: PiDurableChatEvent[][]) {
  const rig = await openProviderTimelineRig()
  const first = startWorker(rig, 'gen-first')
  first.show([RUN, answer('A long answer', false)])
  await first.stop()
  await settleStaleStructuredAgentSessionState({
    journal: rig.journal,
    sessionId: SESSION,
    fence: 1,
    acquisitionGeneration: 'gen-next',
    deathEvidence: null
  })
  const next = startWorker(rig, 'gen-next')
  frames.forEach((events, index) => next.show(events, index < frames.length - 1))
  await next.stop()
  return {
    texts: (await rig.rows()).flatMap(({ body }) => messageText(body) ?? []),
    outcomes: (await rig.turns()).map(({ outcome }) => outcome)
  }
}

it.each([
  ['one frame', [[RUN, answer('A long', true), ended('aborted')]]],
  ['two frames', [[RUN, answer('A long', true)], [ended('aborted')]]]
])('shows a stopped answer once when less of it was saved, told in %s', async (_name, frames) => {
  const { texts, outcomes } = await replayAfterDeath(frames)
  expect(texts).toEqual(['A long answer'])
  expect(outcomes).toHaveLength(1)
})

it('shows a finished answer that is shorter than what its dead worker had streamed', async () => {
  const { texts, outcomes } = await replayAfterDeath([[RUN, answer('A long', true), ended(null)]])
  expect(texts).toEqual(['A long answer', 'A long'])
  expect(outcomes.at(-1)).toBe('success')
})
