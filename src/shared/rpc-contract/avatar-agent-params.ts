import { z } from 'zod'
import { AgentTargetSchema } from '../avatar/avatar-agent-contract'

const NonEmpty = z.string().trim().min(1)

export const AvatarAgentMessageParams = z.union([
  z.object({ sessionId: NonEmpty, text: z.string().min(1), operationId: NonEmpty }).strict(),
  z.object({ terminal: NonEmpty, text: z.string().min(1), operationId: NonEmpty }).strict()
])

export const AvatarAgentPresenceParams = z.object({ target: AgentTargetSchema }).strict()

export const ClientReportFocusParams = z.object({ target: AgentTargetSchema.nullable() }).strict()
