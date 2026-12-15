import { normalizeSupportedUiLocale } from '../ui-locale'
import { z } from 'zod'
import {
  chatEvent,
  type ChatContribution,
  type ChatValues,
  type ChatView
} from '../plugins/chat-workflow'
import { pluginIdSchema } from '../plugins/plugin-manifest-fields'
import { SessionId } from './structured-agent-session-identifiers'
import { MutationEnvelope } from './structured-agent-session-params'

const route = {
  pluginKey: z.string().min(1).max(160),
  workflowId: pluginIdSchema,
  generation: z.string().min(1).max(256)
}
export const WorkflowActParams = z
  .object({
    ...route,
    envelope: MutationEnvelope,
    expectedRevision: z.number().int().nonnegative(),
    stepId: z.string().nullable(),
    event: z.union([
      chatEvent,
      z.strictObject({ kind: z.literal('reconcile'), operationId: z.string().min(1).max(256) })
    ]),
    confirmed: z.boolean().optional(),
    instanceId: z.uuid().optional(),
    panelRevision: z.string().min(1).max(256).optional()
  })
  .refine((params) => (params.instanceId === undefined) === (params.panelRevision === undefined), {
    message: 'A workflow panel request requires both instanceId and panelRevision'
  })
export const WorkflowExitParams = z.object({
  envelope: MutationEnvelope,
  instanceId: z.uuid(),
  expectedRevision: z.number().int().positive()
})
export const WorkflowReadParams = z.object({
  sessionId: SessionId,
  includePanel: z.boolean().optional()
})
export const WorkflowArtifactParams = z.object({
  sessionId: SessionId,
  instanceId: z.uuid(),
  revision: z.number().int(),
  id: pluginIdSchema
})
export const WorkflowToolParams = z.object({
  envelope: MutationEnvelope,
  tool: pluginIdSchema,
  file: z.string().min(1).max(4096).optional()
})
export const WorkflowPreferencesParams = z.object({
  ...route,
  values: z.record(pluginIdSchema, z.string().max(8192)).optional()
})
export type WorkflowRoute = {
  pluginKey: string
  generation: string
  revision: string
  workflow: ChatContribution
}
export function localizedWorkflowRoute(route: WorkflowRoute, language: string): WorkflowRoute {
  const locale = normalizeSupportedUiLocale(language)
  const { workflow } = route
  return {
    ...route,
    workflow: {
      ...workflow,
      title: workflow.translations?.[locale] ?? workflow.title,
      preferences: workflow.preferences?.map((p) => ({
        ...p,
        label: p.translations?.[locale] ?? p.label
      }))
    }
  }
}

export type WorkflowSnapshot = { instanceId: string; revision: number; active: boolean } & (
  | { suspended: true }
  | {
      suspended: false
      route: WorkflowRoute
      view: ChatView
      draft: ChatValues
      paused: boolean
      pendingOperation?: string
      panel?: { html: string }
    }
)
