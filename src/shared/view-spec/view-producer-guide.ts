import type { ViewInteractionSupport } from '../agent-session-view-reply-capabilities'
import { CHOICE_REVISION, VIEW_PRODUCER_EXAMPLES } from './view-producer-examples'
import { catalogGuide } from './view-spec-catalog'

const REVISIONS = [
  `  Change it: quirky view patch --id <viewId> --expected-version <n> --patch '${JSON.stringify(CHOICE_REVISION)}'`,
  '  stale-version: nothing changed. Run quirky view get --id <viewId> --json, then decide again from that version.',
  '  agent_session_operation_unknown: run the same command again with --operation-id <operationId>. It cannot write twice.'
]

const UNGUARDED_REVISIONS = [
  '  Change it: quirky view patch --id <viewId> --patch <@file|json>. This host takes no --expected-version or --operation-id.'
]

function answerLines(support: ViewInteractionSupport): string[] {
  return support === 'reply'
    ? [
        '  An answer arrives as an ordinary user message that starts with My answer to. Finish your turn; no view command waits for it.',
        '  To wait for an answer inside the turn, use quirky ask instead.'
      ]
    : [
        '  This host takes no answer from a card. Ask in your message, and read the reply as an ordinary user message.'
      ]
}

/** What `quirky view guide` prints: the producer's steps, then the catalog of components. */
export function viewProducerGuide(support: ViewInteractionSupport): string {
  return [
    'Show a view',
    '  Start from an example: quirky view guide --example <name> > view.json',
    ...Object.entries(VIEW_PRODUCER_EXAMPLES).flatMap(([name, { summary, text }]) => [
      `    ${name}: ${summary}`,
      `      In the message beside it: ${text}`
    ]),
    '  Open it: quirky view open --spec @view.json --json. Keep viewId and version from the result.',
    ...(support === 'none' ? UNGUARDED_REVISIONS : REVISIONS),
    '  Close it when it no longer applies: quirky view close --id <viewId>',
    '  Always say the gist in your message too: a card can be read-only, or missing, where the user reads it.',
    ...answerLines(support),
    '  An answer never approves a tool, a command or a permission. Those keep their own prompts.',
    '',
    catalogGuide(support)
  ].join('\n')
}
