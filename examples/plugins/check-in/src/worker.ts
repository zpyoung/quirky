import { definePlugin, type ChatInput, type ChatTransition } from '@quirky/plugin-sdk'

export function update({ event, preferences, state }: ChatInput): ChatTransition {
  const previous = typeof state === 'string' ? state : ''
  const note =
    event.kind === 'tool' && event.id === 'note' && typeof event.input === 'string'
      ? event.input
      : previous
  const done = event.kind === 'action' && event.id === 'send'
  const title = preferences.team || 'Check in'
  return {
    version: 1,
    state: note,
    policy: 'restricted',
    instructions: { version: 'v1', text: 'Use note to share a concise status update.' },
    effects: done
      ? [{ kind: 'turn', text: JSON.stringify(event.values) }]
      : event.kind === 'start'
        ? [{ kind: 'turn', text: 'Request a status update.' }]
        : [],
    view: {
      version: 1,
      title,
      stepId: done ? null : 'status',
      blocks: [
        {
          id: 'report',
          body: note,
          fields: done ? [] : [{ id: 'status', kind: 'text', label: 'Update', required: true }],
          actions: done ? [] : [{ id: 'send', label: 'Send', submit: true }]
        }
      ],
      rail: [{ id: 'team', title }],
      progress: [{ id: 'reporting', label: 'Report', state: done ? 'past' : 'current' }]
    }
  }
}
export default definePlugin({
  prepare(registry) {
    registry.workflow('pulse.update', update)
  }
})
