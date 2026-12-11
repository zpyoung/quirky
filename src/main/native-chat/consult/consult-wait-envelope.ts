// What the lead reads back from a consult: the `wait` envelope `quirky consult` prints, and the
// replies in the words a lead turn carries them.

import { ASK_DEFAULT_CHUNK_MS } from '../../../shared/fork-ask-question-tool/ask-question-schema'
import { formatUsageLimitResetClock } from '../../../shared/agent-session-usage-limit'
import type { AgentJournalPeerCardItem } from '../../../shared/consult/consult-journal-items'
import {
  consultWaitInstruction,
  type ConsultEnvelope
} from '../../../shared/rpc-contract/consult-params'
import type { Consult } from './consult-model'

function settled(consult: Consult): boolean {
  return consult.status === 'done' || consult.status === 'declined'
}

/** The envelope once the consult settles, or `pending` when `chunkMs` passes first. */
export async function waitForConsultEnvelope(
  consult: Consult,
  chunkMs: number | undefined,
  now: () => number
): Promise<ConsultEnvelope> {
  if (!settled(consult)) {
    await new Promise<void>((resolve) => {
      const listener = (): void => {
        if (settled(consult)) {
          done()
        }
      }
      const timer = setTimeout(done, chunkMs ?? ASK_DEFAULT_CHUNK_MS)
      consult.changed.add(listener)
      function done(): void {
        clearTimeout(timer)
        consult.changed.delete(listener)
        resolve()
      }
    })
  }
  switch (consult.status) {
    case 'declined':
      consult.reported = true
      consult.handedAt = now()
      return { status: 'declined', consultId: consult.consultId, reason: 'budget-declined' }
    case 'done':
      consult.reported = true
      consult.handedAt = now()
      return {
        status: 'done',
        consultId: consult.consultId,
        replies: envelopeReplies(consult, now)
      }
    case 'asking':
    case 'running':
      return {
        status: 'pending',
        consultId: consult.consultId,
        instruction: consultWaitInstruction(consult.consultId)
      }
  }
}

/** A failure as the lead and the owner read it: "rate limited, resets 14:20". */
export function failureWords(
  failure: NonNullable<AgentJournalPeerCardItem['failure']>,
  now: () => number
): string {
  switch (failure.reason) {
    case 'rate-limited':
      return failure.resetsAt === null
        ? 'rate limited'
        : `rate limited, resets ${formatUsageLimitResetClock(failure.resetsAt, now())}`
    case 'crashed':
      return `crashed (${failure.detail})`
    case 'timed-out':
      return 'timed out'
    case 'context-limit':
      return 'hit its context limit; start fresh to retry'
    case 'unavailable':
      return `unavailable (${failure.detail})`
    case 'stopped':
      return 'stopped'
    case 'no-reply':
      return 'no reply'
  }
}

function settledCards(consult: Consult): AgentJournalPeerCardItem[] {
  return [...consult.runs.values()]
    .flatMap(({ card }) => (card && card.state !== 'running' ? [card] : []))
    .toSorted((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
}

function envelopeReplies(
  consult: Consult,
  now: () => number
): Extract<ConsultEnvelope, { status: 'done' }>['replies'] {
  return settledCards(consult).flatMap((card) =>
    card.state === 'running'
      ? []
      : [
          {
            peer: card.peer.name,
            state: card.state,
            reply: card.reply,
            failure: card.failure
              ? `${card.peer.name} failed: ${failureWords(card.failure, now)}`
              : null
          }
        ]
  )
}

/** The replies as a lead turn carries them, in finish order. A failure is never an answer. */
export function repliesText(consult: Consult, now: () => number): string {
  const lines = settledCards(consult).map((card) => {
    const who = `${card.peer.name} (a peer, ${card.peer.agent}/${card.peer.model})`
    switch (card.state) {
      case 'replied':
        return `${who} replied:\n${card.reply ?? ''}`
      case 'incomplete':
        return `${who} was stopped; its reply is incomplete:\n${card.reply ?? ''}`
      case 'failed':
      case 'running':
        return `${card.peer.name} failed: ${card.failure ? failureWords(card.failure, now) : 'no reply'}. This is not an answer.`
    }
  })
  const heading =
    consult.askedBy === 'owner'
      ? "Peer replies to the owner's message below:"
      : `Peer replies to your consult ${consult.consultId}:`
  return [heading, ...lines].join('\n\n')
}
