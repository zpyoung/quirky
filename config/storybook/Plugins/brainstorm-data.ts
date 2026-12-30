import manifest from '../../../plugins/brainstorm/quirky-plugin.json'
import { snapshot as parseState } from '../../../plugins/brainstorm/src/model'
import { present } from '../../../plugins/brainstorm/src/view'
import type { WorkflowRoute } from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import {
  CHAT_WORKFLOW_CAPABILITY,
  chatContribution
} from '../../../src/shared/plugins/chat-workflow'
import { WorkflowPreferencesParams } from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import { installRuntimeStory, runtimeFailure, runtimeResult } from '../Agents/dashboard-data'

export const brainstormRoute: WorkflowRoute = {
  pluginKey: `${manifest.publisher}.${manifest.id}`,
  generation: 'storybook',
  revision: manifest.version,
  workflow: chatContribution.parse(manifest.contributes.chatWorkflows[0])
}

export const idea = 'Design an offline reading queue.'
export const spec =
  '# Reading queue\n\nKeep saved articles on this device and expose a clear offline state.'
const body = 'Save articles on this device so they remain accessible offline.'
const sections = [{ id: 'storage', title: 'Local storage', body_md: body }]
const choices = [
  {
    id: 'from-spec',
    label: 'Implement from the spec',
    description: 'Use the approved design.',
    recommended: true
  },
  {
    id: 'sdd',
    label: 'Subagent-driven development',
    description: 'Review each implementation task.',
    recommended: false
  }
]

export const steps = {
  Questions: {
    stage: 'questions',
    kind: 'questions',
    title: 'Storage questions',
    questions: [
      {
        id: 'retention',
        header: 'Retention',
        type: 'single',
        prompt: 'When should saved articles expire?',
        recommended: 'never',
        options: [
          { id: 'never', label: 'Only when removed' },
          { id: 'month', label: 'After 30 days' }
        ]
      }
    ]
  },
  Approaches: {
    stage: 'approaches',
    kind: 'approaches',
    title: 'Compare storage approaches',
    approaches: [
      { id: 'device', title: 'Device-first queue', summary_md: body, recommended: true },
      {
        id: 'sync',
        title: 'Synced queue',
        summary_md: 'Sync articles across devices when connected.',
        recommended: false
      }
    ]
  },
  MockReview: {
    stage: 'ux-review',
    kind: 'mock-review',
    title: 'Review the queue preview',
    version: 2
  },
  Design: {
    stage: 'design',
    kind: 'design-section',
    title: 'Review the storage design',
    index: 1,
    total: 1,
    sections
  },
  SpecReview: {
    stage: 'spec',
    kind: 'spec-review',
    title: 'Review the reading queue spec',
    format: 'markdown',
    sections
  },
  EditDecision: {
    stage: 'design',
    kind: 'edit-card',
    title: 'Revisit retention',
    decision_id: 'retention',
    from: 'Keep until removed',
    to: 'Expire after 30 days',
    invalidates: [{ label: 'Storage design' }],
    origin: 'rail'
  },
  Handoff: { stage: 'hand-off', kind: 'hand-off', title: 'Hand off the spec', choices },
  Done: {
    stage: 'hand-off',
    kind: 'done',
    title: 'Design ready',
    message_md: 'The reading queue design is complete.'
  }
}

export type BrainstormScene =
  | keyof typeof steps
  | 'Working'
  | 'Stalled'
  | 'Paused'
  | 'Pending'
  | 'Unavailable'
  | 'Complete'
  | 'Comments'
  | 'SidePanel'
  | 'SidePanelDraft'

export const initialRetention = steps.EditDecision.from

export function opensBrainstormRail(scene: BrainstormScene) {
  return scene === 'SidePanel' || scene === 'SidePanelDraft' || scene === 'EditDecision'
}

export function brainstormView(
  scene: BrainstormScene,
  workspace: 'git' | 'folder',
  comments: { pin?: string; reply?: string },
  retention: string,
  proposedRetention: string
) {
  const rail = opensBrainstormRail(scene)
  const selected =
    scene === 'Comments' ||
    scene === 'SidePanel' ||
    scene === 'SidePanelDraft' ||
    scene === 'Paused'
      ? 'Design'
      : scene
  const sceneSteps: Partial<Record<BrainstormScene, (typeof steps)[keyof typeof steps]>> = steps
  const step =
    scene === 'EditDecision'
      ? { ...steps.EditDecision, from: retention, to: proposedRetention }
      : sceneSteps[selected]
  const state = parseState.parse({
    v: 1,
    idea,
    stage: step?.stage ?? 'context',
    open: step && {
      key: 'reading-queue',
      step: { v: 1, ...step },
      ...(scene === 'Questions' && { layout: 'columns' })
    },
    history:
      scene === 'Questions' || scene === 'Working'
        ? []
        : [{ id: 'scope', title: 'Scope agreed', text: 'Start with a single-device queue.' }],
    decisions: rail
      ? [
          {
            id: 'retention',
            stage: 'questions',
            area: 'Storage',
            label: 'Retention',
            value: retention,
            status: 'confirmed'
          }
        ]
      : [],
    ...(rail && { research: 'skipped' }),
    ...(scene === 'EditDecision' && { edit: 'retention' }),
    threads:
      scene === 'Comments' || scene === 'SidePanelDraft' || comments.pin
        ? [
            {
              id: 'retention-thread',
              step: 'reading-queue',
              block: 'Local storage',
              resolved: false,
              messages: [
                {
                  id: 'feedback',
                  author: 'You',
                  text: comments.pin ?? 'How do readers remove a saved article?'
                },
                ...(comments.reply ? [{ id: 'reply', author: 'You', text: comments.reply }] : [])
              ]
            }
          ]
        : [],
    ...(scene === 'Working' && {
      status: {
        text: 'Reading project context',
        progress: 'Checking storage conventions.',
        interruptible: true
      }
    }),
    ...(scene === 'Stalled' && { stalls: 2 }),
    ...(scene === 'MockReview' && {
      mock: 2,
      inventory: {
        ui_layer: true,
        changed: ['remove'],
        screens: [
          {
            id: 'queue',
            title: 'Reading queue',
            purpose: 'Browse saved articles',
            states: ['offline', 'empty'],
            elements: [{ pin: 'remove', label: 'Remove article', component: null }]
          }
        ]
      }
    }),
    finished: scene === 'Complete'
  })
  return present(state, {
    version: 1,
    schemaVersion: brainstormRoute.workflow.schemaVersion,
    operationId: 'storybook-brainstorm',
    revision: 1,
    state,
    event: { kind: 'start', text: idea },
    preferences: {},
    locale: 'en',
    workspace,
    provider: 'codex',
    skills: brainstormRoute.workflow.skills ?? [],
    actionStyles: ['warning']
  })
}

export const initialInstructions = 'Call out offline and empty states.'

export function installBrainstormCatalog() {
  let instructions = initialInstructions
  return installRuntimeStory([CHAT_WORKFLOW_CAPABILITY], {
    call: async ({ method, params }) => {
      if (method === 'plugins.workflowCatalog') {
        return runtimeResult([brainstormRoute])
      }
      if (method === 'plugins.workflowPreferences') {
        const parsed = WorkflowPreferencesParams.safeParse(params)
        if (parsed.success && parsed.data.workflowId === brainstormRoute.workflow.id) {
          instructions = parsed.data.values?.instructions ?? instructions
          return runtimeResult({ instructions })
        }
      }
      return runtimeFailure('method_not_found', method)
    }
  })
}
