// What the extension and Quirky say about a project's knowledge. The extension proposes and says what
// the chat is working on; what is kept, believed and sent is Quirky's to decide.

import { z } from 'zod'
import {
  KNOWLEDGE_CHECK_BARS,
  KNOWLEDGE_REFUSALS,
  knowledgeProposalSchema
} from '../project-knowledge/project-knowledge'
import type { HarnessModuleContract } from './harness-module-contracts'

/** What the extension calls its tool. It changes no file of the workspace. */
export const PROJECT_KNOWLEDGE_TOOL_NAME = 'project_knowledge'

const word = z.string().min(1).max(64)
const count = z.number().int().nonnegative()

export const KNOWLEDGE_FOCUS_LIMITS = { files: 48, symbols: 96 } as const

/** Words of the last message, never the message; and what the agent's process changed so far. */
const knowledgeFocusSchema = z.strictObject({
  words: z.array(word).max(96),
  files: z.array(z.string().min(1).max(1024)).max(KNOWLEDGE_FOCUS_LIMITS.files),
  symbols: z.array(z.string().min(1).max(128)).max(KNOWLEDGE_FOCUS_LIMITS.symbols)
})
export type KnowledgeFocus = z.infer<typeof knowledgeFocusSchema>

export const PROJECT_KNOWLEDGE_CONTRACT = {
  id: 'project-knowledge',
  name: 'Project knowledge',
  // It gives the model a tool, and its entries go into the request beside the pins.
  access: 'write',
  needs: ['turn-context', 'request-options', 'extension-tools', 'tool-trace', 'turn-settlement'],
  requests: {
    /** `callId` is the tool call's, so the same proposal sent twice is made once. */
    propose: {
      params: z.strictObject({
        callId: z.string().min(1).max(1024),
        proposal: knowledgeProposalSchema
      }),
      result: z.discriminatedUnion('status', [
        z.object({
          status: z.literal('waiting'),
          id: z.string(),
          /** Why the check it names can't stand in for the person's approval. */
          checkBar: z.enum(KNOWLEDGE_CHECK_BARS).optional()
        }),
        z.object({ status: z.literal('refused'), reason: z.enum(KNOWLEDGE_REFUSALS) })
      ])
    },
    /** An entry goes against an instruction. Quirky looks for the quoted words itself. */
    'report-conflict': {
      params: z.strictObject({
        id: z.string().min(1).max(128),
        /** An instruction file of the workspace, or `pinned` for the person's pins and goal. */
        where: z.string().min(1).max(256),
        quote: z.string().trim().min(12).max(400)
      }),
      result: z.object({ status: z.enum(['held', 'not-found', 'unknown-entry', 'unavailable']) })
    },
    /** Looks at this chat's proposals again, now that its checks have ended. */
    review: { params: z.object({}), result: z.object({ waiting: count, verified: count }) }
  },
  events: { focus: knowledgeFocusSchema },
  keepLatest: { focus: 1 },
  commands: {
    /** A person decided about an entry. Only a chat that shows how many wait shows the new count. */
    'show-waiting': {
      params: z.object({ waiting: count }),
      result: z.object({ shown: z.boolean() }),
      repeat: 'safe'
    }
  }
} as const satisfies HarnessModuleContract
