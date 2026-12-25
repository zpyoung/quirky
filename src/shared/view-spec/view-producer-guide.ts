import type { ViewInteractionSupport } from '../agent-session-view-reply-capabilities'
import {
  CHOICE_REVISION,
  DEFINITION_EXAMPLE_NAME,
  VIEW_DEFINITION_EXAMPLE,
  VIEW_PRODUCER_EXAMPLES
} from './view-producer-examples'
import { catalogGuide } from './view-spec-catalog'

const REVISIONS = [
  `  Change it: quirky view patch --id <viewId> --expected-version <n> --patch '${JSON.stringify(CHOICE_REVISION)}'`,
  '  stale-version: nothing changed. Run quirky view get --id <viewId> --json, then decide again from that version.',
  '  agent_session_operation_unknown: run the same command again with --operation-id <operationId>. It cannot write twice.',
  '  Close it when it no longer applies: quirky view close --id <viewId> --expected-version <n>'
]

const UNGUARDED_REVISIONS = [
  '  Change it: quirky view patch --id <viewId> --patch <@file|json>. This host takes no --expected-version or --operation-id.',
  '  Close it when it no longer applies: quirky view close --id <viewId>'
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

const SAVED_VIEWS = [
  '',
  'Propose a view to keep',
  '  A card stays in its chat. A project can also keep a read-only view, which reads its values again each time it opens.',
  '  Propose one with resource_view_preview, a tool of any plugin that offers it: quirky plugin tools <plugin> --project <project>',
  `    quirky plugin call <plugin> resource_view_preview --project <project> --input '{"definition": <definition>}'`,
  `  Start from quirky view guide --example ${DEFINITION_EXAMPLE_NAME}: ${VIEW_DEFINITION_EXAMPLE.summary}`,
  `    In the message beside it: ${VIEW_DEFINITION_EXAMPLE.text}`,
  "  Take types, fields and record IDs from the plugin's other tools. A definition holds no values, code or links.",
  '  A preview saves nothing. Only the user can save it, in its card or under Saved views, so never say that it was saved.'
]

/** What `quirky view guide` prints: the producer's steps, then the catalog of components. */
export function viewProducerGuide(support: ViewInteractionSupport, savesViews: boolean): string {
  return [
    'Show a view',
    '  Start from an example: quirky view guide --example <name> > "$QUIRKY_CHAT_SCRATCH_DIR/view.json"',
    '    That folder belongs to the chat. Where it is unset, use a temporary folder, never the project.',
    ...Object.entries(VIEW_PRODUCER_EXAMPLES).flatMap(([name, { summary, text }]) => [
      `    ${name}: ${summary}`,
      `      In the message beside it: ${text}`
    ]),
    '  Open it: quirky view open --spec "@$QUIRKY_CHAT_SCRATCH_DIR/view.json" --json. Keep viewId and version from the result.',
    ...(support === 'none' ? UNGUARDED_REVISIONS : REVISIONS),
    '  Always say the gist in your message too: a card can be read-only, or missing, where the user reads it.',
    ...answerLines(support),
    '  An answer never approves a tool, a command or a permission. Those keep their own prompts.',
    ...(savesViews ? SAVED_VIEWS : []),
    '',
    catalogGuide(support)
  ].join('\n')
}
