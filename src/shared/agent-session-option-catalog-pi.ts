import { removeAgentArgOption } from './agent-session-option-agent-args'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const PI_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

export const PI_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  models: [],
  modelApply: {
    launchArgs: (model) => ['--model', String(model)],
    removeAgentArgs: (tokens) => removeAgentArgOption('pi', tokens, ['--model'])
  },
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: PI_THINKING_LEVELS.map((value) => ({ value, label: value })),
        defaultValue: ''
      },
      apply: {
        launchArgs: (effort) => ['--thinking', String(effort)],
        removeAgentArgs: (tokens) => removeAgentArgOption('pi', tokens, ['--thinking'])
      }
    }
  ]
}
