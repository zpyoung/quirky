import { z } from 'zod'
import { AgentTargetSchema } from '../avatar/avatar-agent-contract'
import { PromptArg } from '../avatar/avatar-verb-arg-schemas'

const NonEmpty = z.string().trim().min(1)

export const AvatarAgentMessageParams = z
  .object({ sessionId: NonEmpty, text: z.string().min(1), operationId: NonEmpty })
  .strict()

export const AvatarLiaisonMessageArgs = z
  .object({ workstreamId: NonEmpty, text: PromptArg })
  .strict()
export const AvatarAgentLiaisonMessageParams = AvatarLiaisonMessageArgs.extend({
  operationId: NonEmpty
})

export const AvatarAgentPresenceParams = z.object({ target: AgentTargetSchema }).strict()

export const ClientReportFocusParams = z.object({ target: AgentTargetSchema.nullable() }).strict()
