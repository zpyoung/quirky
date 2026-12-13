import { z } from 'zod'
import { ISSUE_KINDS, ISSUE_PRIORITIES, ISSUE_RELATION_KINDS, ISSUE_STATUSES } from '../issue-types'
import {
  WORKFLOW_MAX_ACTIVE_LIMIT,
  WORKFLOW_NOTIFY_TARGETS,
  WORKFLOW_TIME_CONDITION_MAX_DAYS,
  WORKFLOW_TIMEOUT_PATTERN,
  WORKFLOW_WAIT_KINDS
} from './workflow-types'

export type YamlPath = (string | number)[]
export type ProblemReporter = (
  code: 'schema' | 'unknown_action',
  message: string,
  path: YamlPath
) => void

const MAX_NAME_LENGTH = 120

export const nonEmpty = z.string().min(1)
export const approvalSchema = z.enum(['ask', 'auto'])
export const timeDays = z.number().int().min(1).max(WORKFLOW_TIME_CONDITION_MAX_DAYS)
export const stringList = z.array(nonEmpty).min(1)

export const criteriaSchema = z.strictObject({
  kind: z.array(z.enum(ISSUE_KINDS)).min(1).optional(),
  priority: z.array(z.enum(ISSUE_PRIORITIES)).min(1).optional(),
  status: z.array(z.enum(ISSUE_STATUSES)).min(1).optional(),
  labels_any: stringList.optional(),
  labels_all: stringList.optional(),
  labels_none: stringList.optional(),
  filed_by: z
    .array(z.enum(['human', 'agent']))
    .min(1)
    .optional(),
  location: nonEmpty.optional()
})

export const triggerSchema = z.strictObject({
  type: z.literal('issue'),
  match: criteriaSchema.optional(),
  untouched_days: timeDays.optional(),
  in_status_days: timeDays.optional(),
  accept_automation_filed: z.boolean().optional()
})

export const rootSchema = z.strictObject({
  id: nonEmpty.optional(),
  name: z.string().min(1).max(MAX_NAME_LENGTH).regex(/\S/, 'name is required'),
  claims_issue: z.boolean().optional(),
  approval: approvalSchema.optional(),
  max_active: z.number().int().min(1).max(WORKFLOW_MAX_ACTIVE_LIMIT).optional(),
  trigger: triggerSchema,
  start: nonEmpty,
  steps: z.record(z.string(), z.unknown())
})

export const launchShape = {
  pipeline: nonEmpty.optional(),
  repo: nonEmpty.optional(),
  base: nonEmpty.optional(),
  orchestrator: nonEmpty.optional(),
  approval: approvalSchema.optional(),
  done: nonEmpty,
  failed: nonEmpty.optional()
}

export const conditionSchema = z.strictObject({
  condition: criteriaSchema,
  yes: nonEmpty,
  no: nonEmpty
})
export const worktreeRunSchema = z.strictObject({
  action: z.literal('worktree_run'),
  ...launchShape
})
export const newWorkstreamSchema = z.strictObject({
  action: z.literal('new_workstream'),
  ...launchShape
})
export const feedWorkstreamSchema = z.strictObject({
  action: z.literal('feed_workstream'),
  workstream: nonEmpty,
  done: nonEmpty,
  failed: nonEmpty.optional()
})
export const handToBotSchema = z.strictObject({
  action: z.literal('hand_to_bot'),
  bot: nonEmpty,
  approval: approvalSchema.optional(),
  done: nonEmpty,
  failed: nonEmpty.optional()
})
export const waitSchema = z.strictObject({
  wait: z.strictObject({
    for: z.enum(WORKFLOW_WAIT_KINDS),
    days: timeDays.optional(),
    timeout: z
      .string()
      .regex(
        WORKFLOW_TIMEOUT_PATTERN,
        'timeout must be a whole number of days or hours, like 7d or 12h'
      )
      .optional()
  }),
  met: nonEmpty,
  not_met: nonEmpty.optional()
})
export const issueActionSchema = z.strictObject({
  issue_action: z.strictObject({
    comment: nonEmpty.optional(),
    set: z
      .strictObject({
        status: z.enum(ISSUE_STATUSES).optional(),
        priority: z.enum(ISSUE_PRIORITIES).optional(),
        kind: z.enum(ISSUE_KINDS).optional(),
        add_labels: stringList.optional(),
        remove_labels: stringList.optional()
      })
      .optional(),
    file: z
      .strictObject({
        kind: z.enum(ISSUE_KINDS),
        title: nonEmpty,
        description: z.string().optional(),
        priority: z.enum(ISSUE_PRIORITIES).optional(),
        labels: stringList.optional()
      })
      .optional(),
    relate: z
      .strictObject({ relation: z.enum(ISSUE_RELATION_KINDS), to: z.literal('filed') })
      .optional()
  }),
  next: nonEmpty,
  failed: nonEmpty.optional()
})
export const notifySchema = z.strictObject({
  notify: z.strictObject({
    to: z.array(z.enum(WORKFLOW_NOTIFY_TARGETS)).min(1),
    text: z.string().optional()
  }),
  next: nonEmpty
})

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function reportZodIssues(
  error: { issues: readonly z.core.$ZodIssue[] },
  prefix: YamlPath,
  report: ProblemReporter
): void {
  for (const issue of error.issues) {
    const path: YamlPath = [...prefix]
    for (const segment of issue.path) {
      if (typeof segment === 'string' || typeof segment === 'number') {
        path.push(segment)
      }
    }
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        report('schema', `Unknown field "${key}"`, [...path, key])
      }
      continue
    }
    const leaf = path.at(-1)
    const label = typeof leaf === 'string' && path.length > prefix.length ? `${leaf}: ` : ''
    report('schema', `${label}${issue.message}`, path)
  }
}
