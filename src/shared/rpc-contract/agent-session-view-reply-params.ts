import { z } from 'zod'
import { MAX_VIEW_REPLY_FIELDS } from '../view-spec/view-interaction-types'
import { replySizeError } from '../view-spec/view-reply-validation'
import { ACTION_NAME_PATTERN, MAX_OPTIONS } from '../view-spec/view-spec-types'
import { Identifier } from './structured-agent-session-identifiers'
import { MutationEnvelope } from './structured-agent-session-params'

const ControlId = z.string().regex(ACTION_NAME_PATTERN, 'Invalid control id')

/** One user's answer to a view: ids and values only, so a client can never supply the wording. */
export const AgentSessionViewReplyParams = z
  .object({
    envelope: MutationEnvelope,
    viewId: Identifier('Invalid view id'),
    /** Compare-and-set: the version the user had on screen. */
    expectedVersion: z.number().int().positive(),
    actionId: ControlId,
    values: z
      .record(
        ControlId,
        z.union([z.string(), z.number(), z.boolean(), z.array(z.string()).max(MAX_OPTIONS)])
      )
      .refine((values) => Object.keys(values).length <= MAX_VIEW_REPLY_FIELDS, 'Too many answers')
      .refine((values) => replySizeError(values) === undefined, 'Answers are too large')
  })
  .strict()
