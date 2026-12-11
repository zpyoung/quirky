// What each side of a debate is told at its turn: the lead's round and summary instructions and
// the peer's closing check.

import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import { markdownPromptSection } from '../../../shared/text-generation/markdown-prompt-section'

/** The debate as the instructions read it. */
export type DebateTurns = {
  peer: Pick<ResolvedPeer, 'name'>
  topic: string
  round: number
  rounds: number
  leadTurn: string | null
  peerTurn: string | null
}

const LEAD_TURN_DETAIL = 'no file edits while the debate runs'

export function ownerSection(owner: readonly string[]): string[] {
  return owner.length > 0
    ? [markdownPromptSection('user_guidance', `The owner added:\n${owner.join('\n\n')}`)]
    : []
}

export function debateRoundInstruction(debate: DebateTurns, owner: string[]): string {
  return [
    markdownPromptSection('context', `You are debating ${debate.peer.name} on: ${debate.topic}`),
    `This is round ${debate.round} of ${debate.rounds}.`,
    debate.peerTurn === null
      ? 'Open the debate with your position.'
      : markdownPromptSection('context', `${debate.peer.name}'s latest turn:\n${debate.peerTurn}`),
    ...ownerSection(owner),
    `Answer ${debate.peer.name} directly and cite evidence over agreement. Make ${LEAD_TURN_DETAIL}.`
  ].join('\n\n')
}

export function debateSummaryInstruction(debate: DebateTurns, owner: string[]): string {
  return [
    markdownPromptSection(
      'context',
      `The debate with ${debate.peer.name} on "${debate.topic}" is over.`
    ),
    ...(debate.peerTurn !== null && debate.leadTurn !== null
      ? [markdownPromptSection('context', `${debate.peer.name}'s last turn:\n${debate.peerTurn}`)]
      : []),
    ...ownerSection(owner),
    'Write a closing summary of what you agreed on and what is still open.',
    `Record each point still open with \`quirky consult open-point ${debate.peer.name} "<point>"\`. Make ${LEAD_TURN_DETAIL}.`
  ].join('\n\n')
}

/** The peer's closing check, in the fixed form `parseDebateCheckReply` reads. */
export function debateCheckBrief(topic: string, summary: string): string {
  return [
    markdownPromptSection(
      'context',
      `The debate on "${topic}" is over. This is the closing summary:\n\n${summary}`
    ),
    'Check that it represents your positions fairly. Answer in exactly one of two forms and nothing else:',
    'CONFIRM',
    'or one line for each point the summary misrepresents:',
    'DISPUTE: <the point as you see it>'
  ].join('\n\n')
}
