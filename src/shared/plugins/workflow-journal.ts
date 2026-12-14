import { z } from 'zod'
export const workflowItem = z.strictObject({
  kind: z.literal('plugin-workflow'),
  version: z.literal(1),
  sessionId: z.string(),
  provider: z.string(),
  pluginKey: z.string(),
  workflowId: z.string(),
  instanceId: z.string(),
  revision: z.number().int().positive(),
  attention: z.string().optional(),
  payload: z.json()
})
export type AgentJournalWorkflowItem = z.infer<typeof workflowItem>
export function isWorkflowItemKind(kind: string): kind is 'plugin-workflow' {
  return kind === 'plugin-workflow'
}
