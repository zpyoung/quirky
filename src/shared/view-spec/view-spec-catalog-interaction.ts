import type { ViewInteractionSupport } from '../agent-session-view-reply-capabilities'
import {
  MAX_VIEW_INTERACTION_TEXT_BYTES,
  MAX_VIEW_REPLY_BYTES,
  MAX_VIEW_REPLY_FIELDS,
  type ViewDecisionMode
} from './view-interaction-types'
import { MAX_OPTIONS, type ViewSpec } from './view-spec-types'

/** One valid spec per decision mode, printed in the guide. */
export const INTERACTIVE_VIEW_EXAMPLES: Record<ViewDecisionMode, ViewSpec> = {
  action: {
    title: 'Shrink the login bundle',
    interaction: {
      version: 1,
      mode: 'action',
      text: 'Shrink the login bundle: lazy-load zxcvbn, or keep it as it is?'
    },
    root: {
      type: 'stack',
      children: [
        { type: 'markdown', props: { text: 'Lazy-loading saves **14 KB** on first paint.' } },
        {
          type: 'button',
          props: { label: 'Lazy-load zxcvbn', action: 'lazy-load', variant: 'primary' }
        },
        { type: 'button', props: { label: 'Keep it', action: 'keep' } }
      ]
    }
  },
  form: {
    title: 'Release settings',
    interaction: {
      version: 1,
      mode: 'form',
      text: 'Which channel should this release use, and how many days should it bake?'
    },
    root: {
      type: 'stack',
      children: [
        {
          type: 'field',
          props: {
            question: {
              id: 'channel',
              type: 'select',
              question: 'Which channel?',
              required: true,
              options: [
                { value: 'beta', label: 'Beta' },
                { value: 'stable', label: 'Stable' }
              ]
            }
          }
        },
        {
          type: 'field',
          props: {
            question: {
              id: 'bake-days',
              type: 'number',
              question: 'Days to bake?',
              integer: true,
              min: 0,
              default: 2
            }
          }
        },
        { type: 'button', props: { label: 'Use these settings', action: 'submit' } }
      ]
    }
  }
}

/** The guide's lines on replies, for what the host negotiated; none when views are passive. */
export function interactionGuide(support: ViewInteractionSupport): string[] {
  if (support === 'none') {
    return []
  }
  return [
    '',
    'Replies',
    '  Add "interaction": {"version": 1, "mode": "action"|"form", "text": string} beside title and root to ask for one decision.',
    `  text: the decision in plain text for a reader without the controls, at most ${MAX_VIEW_INTERACTION_TEXT_BYTES / 1024} KiB.`,
    `  action: 1 to ${MAX_OPTIONS} buttons and no fields; the user picks one.`,
    `  form: 1 to ${MAX_VIEW_REPLY_FIELDS} fields, then exactly one button after them that submits. Answers total at most ${MAX_VIEW_REPLY_BYTES / 1024} KiB.`,
    '  Button actions and field ids share one id space and must be unique. Option values must be unique within a field. html, live-preview and links in markdown are refused.',
    support === 'reply'
      ? '  The user can answer once. The answer arrives as a user message in this chat; no command waits for it. It is not an approval of any tool or permission.'
      : '  This host shows the decision but cannot accept an answer, so also ask in your message.',
    `  action example: ${JSON.stringify(INTERACTIVE_VIEW_EXAMPLES.action)}`,
    `  form example: ${JSON.stringify(INTERACTIVE_VIEW_EXAMPLES.form)}`
  ]
}
