import { INTERACTIVE_VIEW_EXAMPLES } from './view-spec-catalog-interaction'
import type { ViewPatch, ViewSpec } from './view-spec-types'

/** A spec a producer can copy, and the message that says the same to a reader without the card. */
export type ViewProducerExample = { summary: string; spec: ViewSpec; text: string }

/** What the producer guide teaches, in the order it teaches it. */
export const VIEW_PRODUCER_EXAMPLES = {
  comparison: {
    summary: 'A read-only comparison; the user reads it and replies as usual.',
    text: 'Queue options: Postgres keeps one store and handles our load; Redis is faster but adds a service to run. I recommend Postgres.',
    spec: {
      title: 'Queue options',
      root: {
        type: 'stack',
        children: [
          {
            type: 'matrix',
            id: 'options',
            props: {
              columns: ['Postgres', 'Redis'],
              rows: [
                { label: 'New service to run', cells: ['No', 'Yes'], highlight: ['Postgres'] },
                { label: 'Jobs per second', cells: ['2,000', '40,000'], highlight: ['Redis'] },
                { label: 'Survives a restart', cells: ['Yes', 'With AOF on'] }
              ]
            }
          },
          {
            type: 'callout',
            id: 'recommendation',
            props: { tone: 'info', text: 'Recommended: Postgres. Our peak is 300 jobs per second.' }
          }
        ]
      }
    }
  },
  choice: {
    summary: 'One explicit choice; each button is an answer.',
    text: 'Shrink the login bundle: lazy-load zxcvbn, or keep it as it is?',
    spec: INTERACTIVE_VIEW_EXAMPLES.action
  },
  form: {
    summary: 'Related questions grouped into sections and answered together.',
    text: 'Release plan: which channel (beta or stable), how many days to bake (0 to 30), and should we notify support?',
    spec: {
      title: 'Release plan',
      interaction: {
        version: 1,
        mode: 'form',
        text: 'Which channel, how many days to bake, and should we notify support?'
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
                    required: true,
                    integer: true,
                    min: 0,
                    max: 30
                  }
                }
              }
            ]
          },
          {
            type: 'section',
            props: { title: 'People' },
            children: [
              {
                type: 'field',
                props: {
                  question: {
                    id: 'notify-support',
                    type: 'confirm',
                    question: 'Notify support?',
                    required: true
                  }
                }
              }
            ]
          },
          { type: 'button', props: { label: 'Use this plan', action: 'use-plan' } }
        ]
      }
    }
  },
  resource: {
    summary: 'Values read from a provider, with where and when they were read.',
    text: 'Order 48 is packed and leaves on 3 March. Read from the orders provider at 09:30 UTC.',
    spec: {
      title: 'Order 48',
      root: {
        type: 'kv',
        props: {
          items: [
            { key: 'Status', value: 'Packed' },
            { key: 'Leaves', value: '3 March' },
            { key: 'Source', value: 'Orders provider' },
            { key: 'Read at', value: '09:30 UTC' }
          ]
        }
      }
    }
  },
  'resource-unavailable': {
    summary: 'The same card when the provider cannot be read: no values, and why.',
    text: 'I could not read order 48 because the orders provider is unavailable, so I have no current values.',
    spec: {
      title: 'Order 48',
      root: {
        type: 'callout',
        props: {
          tone: 'warn',
          text: 'The orders provider is unavailable, so there are no current values to show.'
        }
      }
    }
  }
} satisfies Record<string, ViewProducerExample>

/**
 * A read-only view that the owner may keep for a project. A plugin's agent tool takes it, and
 * `quirky view open` does not. Its description is the fallback for an app without saved views.
 */
export const VIEW_DEFINITION_EXAMPLE = {
  summary: 'A read-only view of live resources, for the owner to review and keep.',
  text: 'I propose a view of how far run run_7f3a is and what it cost. It waits for your review, and nothing is saved until you save it.',
  definition: {
    version: 1,
    title: 'Run progress',
    description: 'Shows how many stages of one pipeline run are done, and what it cost so far.',
    sources: [
      { id: 'run', provider: 'quirky.pipelines', type: 'run-delivery', key: 'run_7f3a', schema: 1 }
    ],
    blocks: [
      {
        template: 'progress',
        label: 'Stages done',
        done: { source: 'run', record: 'summary', field: 'progress.done' },
        total: { source: 'run', record: 'summary', field: 'progress.total' }
      },
      {
        template: 'metric',
        label: 'Cost so far',
        value: {
          source: 'run',
          record: 'summary',
          field: 'cost.micros',
          format: 'money',
          currency: 'cost.currency'
        }
      }
    ]
  }
}

export const DEFINITION_EXAMPLE_NAME = 'definition'

export const VIEW_GUIDE_EXAMPLE_NAMES = [
  ...Object.keys(VIEW_PRODUCER_EXAMPLES),
  DEFINITION_EXAMPLE_NAME
]

/** Revises the `choice` example while it is still unanswered. */
export const CHOICE_REVISION: ViewPatch = {
  ops: [
    {
      op: 'replace',
      path: '/root/children/0/props/text',
      value: 'Lazy-loading saves **16 KB** on first paint.'
    }
  ]
}

function isViewProducerExampleName(name: string): name is keyof typeof VIEW_PRODUCER_EXAMPLES {
  return Object.hasOwn(VIEW_PRODUCER_EXAMPLES, name)
}

/** What `quirky view guide --example` prints, or undefined for a name it does not know. */
export function viewGuideExample(name: string): object | undefined {
  return name === DEFINITION_EXAMPLE_NAME
    ? VIEW_DEFINITION_EXAMPLE.definition
    : isViewProducerExampleName(name)
      ? VIEW_PRODUCER_EXAMPLES[name].spec
      : undefined
}
