import {
  definePlugin,
  type ChatInput,
  type ChatBlock,
  type ChatEffect,
  type ChatTransition
} from '@quirky/plugin-sdk'

export function update({ event, preferences, state }: ChatInput): ChatTransition {
  const previous = typeof state === 'string' ? state : ''
  const note =
    event.kind === 'tool' && event.id === 'note' && typeof event.input === 'string'
      ? event.input
      : previous
  const done = event.kind === 'action' && event.id === 'send'
  const title = preferences.team || 'Check in'
  const action = event.kind === 'action' ? event.id : ''
  const signed = action === 'accept'
  const launch = action === 'prepare'
  const review = action === 'review' || signed
  const effects: ChatEffect[] =
    action === 'review'
      ? [
          { kind: 'store', format: 'markdown', id: 'report', content: note || 'No blockers' },
          { kind: 'store', format: 'html', id: 'chart', content: '<button>Show trend</button>' }
        ]
      : launch
        ? [
            {
              kind: 'launch',
              target: 'current',
              artifact: 'report',
              prompt: 'Prepare the approved status summary from'
            }
          ]
        : event.kind === 'resume'
          ? [{ kind: 'restart' }, { kind: 'turn', text: 'Resume the daily check-in.' }]
          : done
            ? [{ kind: 'turn', text: JSON.stringify(event.values) }]
            : event.kind === 'start'
              ? [{ kind: 'turn', text: 'Request a status update.' }]
              : []
  const summary: ChatBlock[] = [
    {
      id: 'chart',
      artifact: { id: 'chart', format: 'html', pointField: 'point' },
      fields: [{ id: 'point', kind: 'text', label: 'Mark trend' }]
    },
    {
      id: 'summary',
      artifact: { id: 'report', format: 'markdown' },
      messages: [{ id: 'first', author: 'Team', text: note }],
      actions: signed
        ? [{ id: 'prepare', label: 'Prepare summary', confirm: 'launch' }]
        : [{ id: 'accept', label: 'Approve status', confirm: 'authorize' }]
    }
  ]
  return {
    version: 1,
    state: note,
    policy: launch ? 'finished' : action === 'pause' ? 'paused' : 'restricted',
    instructions: { version: 'v1', text: 'Use note to share a concise status update.' },
    effects,
    view: {
      version: 1,
      title,
      stepId: done || launch ? null : review ? 'review' : 'status',
      blocks: launch
        ? []
        : review
          ? summary
          : [
              {
                id: 'report',
                body: note,
                fields: done
                  ? []
                  : [{ id: 'status', kind: 'text', label: 'Update', required: true }],
                actions: done
                  ? [{ id: 'review', label: 'Review' }]
                  : [{ id: 'send', label: 'Send', submit: true }]
              }
            ],
      rail: launch ? [] : [{ id: 'team', title, actions: [{ id: 'pause', label: 'Pause' }] }],
      progress: [{ id: 'reporting', label: 'Report', state: done ? 'past' : 'current' }]
    }
  }
}
export default definePlugin({
  prepare(registry) {
    registry.workflow('pulse.update', update)
  }
})
