import { z } from 'zod'
import { OptionalPlainString, OptionalString } from './rpc-param-primitives'

// Why: repo-selector and slug-addressed issue updates must accept the identical field set.
export const IssueUpdate = z.object({
  state: z.enum(['open', 'closed']).optional(),
  title: OptionalString,
  // an empty body clears the description
  body: OptionalPlainString,
  stateReason: z.enum(['completed', 'not_planned', 'duplicate']).optional(),
  duplicateOf: z.number().int().positive().optional(),
  addLabels: z.array(z.string()).optional(),
  removeLabels: z.array(z.string()).optional(),
  addAssignees: z.array(z.string()).optional(),
  removeAssignees: z.array(z.string()).optional()
})
