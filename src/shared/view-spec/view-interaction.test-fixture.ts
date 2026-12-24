import type { AgentJournalVisualItem } from '../agent-session-journal-v1-items'
import { splitViewSpec } from './stored-view-spec'
import type { ResolvedViewReply, ViewDecisionMode } from './view-interaction-types'
import { INTERACTIVE_VIEW_EXAMPLES } from './view-spec-catalog-interaction'
import { utf8Length } from './view-spec-check-state'
import type { ViewSpec } from './view-spec-types'

/** A form with every field type, for the client and host sides of a reply. */
export const EVERY_FIELD_VIEW: ViewSpec = {
  title: 'Release plan',
  interaction: {
    version: 1,
    mode: 'form',
    text: 'Set the release channel, targets and bake time.'
  },
  root: {
    type: 'stack',
    children: [
      {
        type: 'section',
        props: { title: 'Rollout' },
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
                  { value: 'beta', label: 'Beta channel' },
                  { value: 'stable', label: 'Stable channel' }
                ]
              }
            }
          },
          {
            type: 'field',
            props: {
              question: {
                id: 'targets',
                type: 'multiselect',
                question: 'Which targets?',
                required: true,
                options: [
                  { value: 'mac', label: 'Mac' },
                  { value: 'ios', label: 'iPhone' }
                ],
                default: ['mac']
              }
            }
          }
        ]
      },
      {
        type: 'field',
        props: {
          question: {
            id: 'ticket',
            type: 'text',
            question: 'Which ticket?',
            required: true,
            pattern: '^FAB-[0-9]+$'
          }
        }
      },
      {
        type: 'field',
        props: {
          question: { id: 'contact', type: 'text', question: 'Who to email?', format: 'email' }
        }
      },
      {
        type: 'field',
        props: {
          question: { id: 'notes', type: 'text', question: 'Anything else?', multiline: true }
        }
      },
      {
        type: 'field',
        props: {
          question: {
            id: 'bake-days',
            type: 'number',
            question: 'Days to bake?',
            required: true,
            integer: true,
            min: 0,
            max: 30,
            default: 0
          }
        }
      },
      {
        type: 'field',
        props: {
          question: {
            id: 'notify',
            type: 'confirm',
            question: 'Notify users?',
            required: true,
            default: false
          }
        }
      },
      { type: 'button', props: { label: 'Use this plan', action: 'save' } }
    ]
  }
}

export const INTERACTIVE_VIEWS = [
  ['an action choice', INTERACTIVE_VIEW_EXAMPLES.action],
  ['a form with a submit', INTERACTIVE_VIEW_EXAMPLES.form],
  ['a form with every field type', EVERY_FIELD_VIEW]
] as const satisfies readonly (readonly [string, ViewSpec])[]

/** A spec payload as released builds stored it: legal then, but breaking every reply rule. */
export const HISTORICAL_PASSIVE_SPEC_TEXT =
  '{"title":"Old choices","root":{"type":"stack","children":[' +
  '{"type":"button","props":{"label":"Ship","action":"go"}},' +
  '{"type":"button","props":{"label":"Ship later","action":"go"}},' +
  '{"type":"field","props":{"question":{"id":"go","type":"select","question":"Which?","options":[{"value":"a","label":"A"},{"value":"a","label":"Again"}]}}},' +
  '{"type":"html","props":{"html":"<button>Go</button>","interactive":true}}]}}'

/** The journal body of a checked spec at version 3. */
export function storedVisual(spec: ViewSpec): AgentJournalVisualItem {
  const { content, interaction } = splitViewSpec(spec)
  const head = JSON.stringify(content)
  return {
    kind: 'visual',
    viewId: 'view-1',
    version: 3,
    placement: 'inline',
    spec: { head, byteLength: utf8Length(head), digest: 'digest', truncated: false },
    ...(interaction ? { interaction } : {})
  }
}

const button = (action: string) => ({ type: 'button', props: { label: 'Go', action } })
const field = (id: string, question: Record<string, unknown> = {}) => ({
  type: 'field',
  props: {
    question: {
      id,
      type: 'select',
      question: 'Which?',
      options: [{ value: 'a', label: 'A' }],
      ...question
    }
  }
})
const textField = (id: string, question: Record<string, unknown> = {}) => ({
  type: 'field',
  props: { question: { id, type: 'text', question: 'What?', ...question } }
})
const view = (
  mode: ViewDecisionMode,
  children: unknown[],
  interaction: Record<string, unknown> = {}
) => ({
  title: 'A decision',
  root: { type: 'stack', children },
  interaction: { version: 1, mode, text: 'Pick one.', ...interaction }
})
const html = { type: 'html', props: { html: '<b>x</b>', interactive: false } }
const preview = { type: 'live-preview', props: { url: 'http://localhost:3000' } }

/** Specs refused whole, with the path of every error. */
export const REFUSED_VIEWS: readonly (readonly [string, unknown, readonly string[]])[] = [
  [
    'two buttons with one action',
    view('action', [button('go'), button('go')]),
    ['root.children[1].props.action']
  ],
  [
    'a button named after a field',
    view('form', [field('go'), button('go')]),
    ['root.children[1].props.action']
  ],
  [
    'two fields with one id',
    view('form', [field('x'), field('x'), button('go')]),
    ['root.children[1].props.question.id']
  ],
  [
    'two options with one value',
    view('form', [
      field('x', {
        options: [
          { value: 'a', label: 'A' },
          { value: 'a', label: 'B' }
        ]
      }),
      button('go')
    ]),
    ['root.children[0].props.question.options[1].value']
  ],
  [
    'a default that could not be submitted',
    view('form', [field('x', { type: 'multiselect', default: ['a', 'a'] }), button('go')]),
    ['root.children[0].props.question.default']
  ],
  [
    'a non-finite default',
    view('form', [
      field('x', { type: 'number', options: undefined, default: Number.POSITIVE_INFINITY }),
      button('go')
    ]),
    ['root.children[0].props.question.default']
  ],
  [
    'nested html',
    view('action', [
      { type: 'section', props: { title: 'S' }, children: [{ type: 'columns', children: [html] }] },
      button('go')
    ]),
    ['root.children[0].children[0].children[0].type']
  ],
  [
    'a nested live preview',
    view('action', [{ type: 'stack', children: [preview] }, button('go')]),
    ['root.children[0].children[0].type']
  ],
  ...['[docs](https://example.com)', 'See www.example.com'].map(
    (text) =>
      [
        `the link in ${text}`,
        view('action', [{ type: 'markdown', props: { text } }, button('go')]),
        ['root.children[0].props.text']
      ] as const
  ),
  ['no version', view('action', [button('go')], { version: undefined }), ['interaction.version']],
  ['a newer version', view('action', [button('go')], { version: 2 }), ['interaction.version']],
  [
    'a version of another type',
    view('action', [button('go')], { version: '1' }),
    ['interaction.version']
  ],
  [
    'a mode outside the contract',
    view('action', [button('go')], { mode: 'wizard' }),
    ['interaction.mode']
  ],
  [
    'an answer supplied by the producer',
    view('action', [button('go')], { reply: { actionId: 'go' } }),
    ['interaction.reply']
  ],
  ['no plain text', view('action', [button('go')], { text: '  ' }), ['interaction.text']],
  [
    'plain text over the limit in bytes but not in characters',
    view('action', [button('go')], { text: '\u20ac'.repeat(1366) }),
    ['interaction.text']
  ],
  [
    'an interaction that is no object',
    { ...view('action', [button('go')]), interaction: true },
    ['interaction']
  ],
  ['an action view without a button', view('action', []), ['root']],
  ['a field in an action view', view('action', [field('x'), button('go')]), ['root.children[0]']],
  [
    'more buttons than one choice allows',
    view(
      'action',
      Array.from({ length: 13 }, (_, index) => button(`go-${index}`))
    ),
    ['root.children[12]']
  ],
  ['a form without a field', view('form', [button('go')]), ['root']],
  ['a form without a submit', view('form', [field('x')]), ['root']],
  [
    'a form with two submits',
    view('form', [field('x'), button('go'), button('stop')]),
    ['root.children[2]']
  ],
  ['a submit before its fields', view('form', [button('go'), field('x')]), ['root.children[0]']],
  [
    'more fields than a form allows',
    view('form', [...Array.from({ length: 21 }, (_, index) => field(`x-${index}`)), button('go')]),
    ['root.children[20]']
  ],
  [
    'a credential-shaped header',
    view('form', [textField('x', { header: 'API key' }), button('go')]),
    ['root.children[0].props.question.header']
  ],
  [
    'a heading that asks for a credential to be typed',
    view('form', [
      { type: 'section', props: { title: 'Database password' }, children: [textField('x')] },
      button('go')
    ]),
    ['root.children[0].props.title']
  ],
  [
    'plain text that asks for a credential to be typed',
    view('form', [textField('x'), button('go')], { text: 'Enter your password.' }),
    ['interaction.text']
  ],
  [
    'problems in the metadata and the tree together',
    view('action', [html, button('Go!')], { extra: 1 }),
    ['root.children[1].props.action', 'interaction.extra', 'root.children[0].type']
  ]
]

const PLAN_VALUES = {
  channel: 'beta',
  targets: ['mac', 'ios'],
  ticket: 'FAB-82',
  'bake-days': 0,
  notify: false
}
const planWith = (values: Record<string, unknown>) => ({
  actionId: 'save',
  values: { ...PLAN_VALUES, ...values }
})
const PLAN_REPLY: ResolvedViewReply = {
  actionId: 'save',
  actionLabel: 'Use this plan',
  fields: [
    { id: 'channel', question: 'Which channel?', value: 'beta', optionLabels: ['Beta channel'] },
    {
      id: 'targets',
      question: 'Which targets?',
      value: ['mac', 'ios'],
      optionLabels: ['Mac', 'iPhone']
    },
    { id: 'ticket', question: 'Which ticket?', value: 'FAB-82' },
    { id: 'bake-days', question: 'Days to bake?', value: 0 },
    { id: 'notify', question: 'Notify users?', value: false }
  ]
}

type SubmittedReply = { actionId: string; values: unknown }

export const ACCEPTED_REPLIES: readonly (readonly [
  string,
  ViewSpec,
  SubmittedReply,
  ResolvedViewReply
])[] = [
  [
    'one alternative',
    INTERACTIVE_VIEW_EXAMPLES.action,
    { actionId: 'keep', values: {} },
    { actionId: 'keep', actionLabel: 'Keep it', fields: [] }
  ],
  ['a form with false and zero', EVERY_FIELD_VIEW, planWith({}), PLAN_REPLY],
  [
    'an optional text box left blank',
    EVERY_FIELD_VIEW,
    planWith({ contact: '', notes: '' }),
    PLAN_REPLY
  ]
]

/** Replies to `EVERY_FIELD_VIEW` refused for their values, with the path of every error. */
export const REFUSED_REPLIES: readonly (readonly [string, SubmittedReply, readonly string[]])[] = [
  [
    'nothing for the required fields',
    { actionId: 'save', values: {} },
    ['values.channel', 'values.targets', 'values.ticket', 'values.bake-days', 'values.notify']
  ],
  ['values that are no object', { actionId: 'save', values: null }, ['values']],
  ['a field the view lacks', planWith({ prompt: 'x' }), ['values.prompt']],
  ['a value outside the options', planWith({ channel: 'nightly' }), ['values.channel']],
  ['a label instead of a value', planWith({ channel: 'Beta channel' }), ['values.channel']],
  ['a list for a single choice', planWith({ channel: ['beta'] }), ['values.channel']],
  ['a single value for a list', planWith({ targets: 'mac' }), ['values.targets']],
  ['a repeated option', planWith({ targets: ['mac', 'mac'] }), ['values.targets']],
  ['an empty required list', planWith({ targets: [] }), ['values.targets']],
  ['a blank required text', planWith({ ticket: '   ' }), ['values.ticket']],
  ['text that breaks the pattern', planWith({ ticket: 'ABC-1' }), ['values.ticket']],
  ['text that breaks the format', planWith({ contact: 'nobody' }), ['values.contact']],
  ['a number as text', planWith({ 'bake-days': '3' }), ['values.bake-days']],
  ['a fraction', planWith({ 'bake-days': 1.5 }), ['values.bake-days']],
  ['a number below the minimum', planWith({ 'bake-days': -1 }), ['values.bake-days']],
  ['a number above the maximum', planWith({ 'bake-days': 31 }), ['values.bake-days']],
  ['not a number', planWith({ 'bake-days': Number.NaN }), ['values.bake-days']],
  ['an infinite number', planWith({ 'bake-days': Number.POSITIVE_INFINITY }), ['values.bake-days']],
  ['a yes as text', planWith({ notify: 'true' }), ['values.notify']],
  ['a null', planWith({ notify: null }), ['values.notify']],
  [
    'text over the limit in bytes but not in characters',
    planWith({ notes: '\u20ac'.repeat(22_000) }),
    ['values']
  ]
]
