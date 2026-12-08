// What a pinged agent reads. The message's `from` never reaches the provider, so the turn text
// itself names the sender and the exact command that answers it.

import type { AgentMentionOrigin } from './agent-mention-types'

export type AgentMentionTurnSender = {
  handle: string
  agent: string | null
  name: string | null
  kind: 'structured' | 'terminal'
}

export type AgentMentionTurn = {
  /** The command that runs the host's CLI: `quirky`, or `quirky-dev` in a dev build. */
  cliCommand?: string
  sender: AgentMentionTurnSender
  origin: AgentMentionOrigin
  pingId: string
  /** Set when this turn is a reply: the ping it answers. */
  replyTo: string | null
  text: string
}

function describeSender(sender: AgentMentionTurnSender): string {
  const surface = sender.kind === 'terminal' ? 'terminal' : 'chat'
  const what = sender.agent ? `${sender.agent} ${surface}` : surface
  const label = sender.name ? `${what} ${JSON.stringify(sender.name)}` : what
  return `@${sender.handle} (${label})`
}

export function agentMentionReplyCommand(
  handle: string,
  pingId: string,
  placeholder: string,
  cliCommand = 'quirky'
) {
  return `${cliCommand} chat ping @${handle} --reply-to ${pingId} --text "<${placeholder}>"`
}

export function formatAgentMentionTurn(turn: AgentMentionTurn): string {
  const who = describeSender(turn.sender)
  const reply = agentMentionReplyCommand(
    turn.sender.handle,
    turn.pingId,
    'your reply',
    turn.cliCommand
  )
  if (turn.replyTo) {
    const answer = agentMentionReplyCommand(
      turn.sender.handle,
      turn.pingId,
      'your message',
      turn.cliCommand
    )
    return `[Quirky reply from ${who} to your ping ${turn.replyTo}]\n\n${turn.text}\n\nTo answer: ${answer}`
  }
  if (turn.origin === 'user') {
    return `[Quirky ping from the user, sent from ${who}]\n\n${turn.text}\n\nYour reply is shown to the user in that chat. Reply with: ${reply}`
  }
  return `[Quirky ping from ${who}]\n\n${turn.text}\n\nReply with: ${reply}`
}

const HEADER = /^\[Quirky (?:ping|reply) from [^\n]*\]\n\n/
const FOOTER =
  /\n\n(?:Your reply is shown to the user in that chat\. )?(?:Reply with|To answer): \S+ chat ping [^\n]*$/

/** The sender's own words from a turn `formatAgentMentionTurn` wrote; other text comes back as is. */
export function unwrapAgentMentionTurnText(text: string): string {
  return text.replace(HEADER, '').replace(FOOTER, '')
}
