// The `skill-use` journal item: one row each time a skill runs in a native chat, whether the owner
// picked it or the agent chose it. It is not a v1 chat item, so a client that predates it gets the
// status row `skillUseItemDowngradeText` words, not an unknown kind.

import { z } from 'zod'
import type { AgentJournalItemIdentity } from './agent-session-journal-types'
import type { SharedSkillSource } from './native-chat-shared-skills'

export type AgentJournalSkillUseItem = {
  kind: 'skill-use'
  name: string
  path: string
  source?: SharedSkillSource
  origin: 'picked' | 'agent'
}

export const AGENT_JOURNAL_SKILL_USE_ITEM_ARM = z.object({
  kind: z.literal('skill-use'),
  name: z.string().min(1),
  path: z.string().min(1),
  source: z
    .object({
      kind: z.enum(['personal', 'project', 'plugin', 'quirky']),
      label: z.string()
    })
    .optional(),
  origin: z.enum(['picked', 'agent'])
})

/** One row per skill use. `suffix` ties the row to what caused it, so a re-dispatch of the same
 *  submission or a repeated tool-call append lands on the same item. */
export function skillUseItemIdentity(suffix: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `skill-use:${suffix}` }
}

/** The status text an older client, and the phone's plain projection, draws for a skill use. */
export function skillUseItemDowngradeText(item: Pick<AgentJournalSkillUseItem, 'name'>): string {
  return `Used skill ${item.name}`
}
