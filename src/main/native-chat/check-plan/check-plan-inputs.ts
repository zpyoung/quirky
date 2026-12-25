// What other parts of Quirky may add to a check plan. Every one is optional, and none can carry a
// command, a status or a permission: an unknown field is refused, not ignored.

import { z } from 'zod'
import { isCheckInput, type CheckInput } from '../../../packages/plugin-sdk/check-results'

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const line = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\r\n]+$/)
const workspacePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) => !path.startsWith('/') && !path.includes('\0') && !path.split('/').includes('..'),
    'must be a path inside the workspace'
  )

/** A proposal, such as an analyzer's linked test. It can add a permitted check or show a gap. */
export const checkSuggestionSchema = z
  .strictObject({
    id: token,
    source: token,
    kind: z.enum(['diagnostics', 'tests', 'ui', 'mobile', 'migration', 'performance']),
    /** What it is for, as one line. */
    title: line,
    checkId: token.nullable(),
    path: workspacePath.nullable(),
    /** The behavior under test, such as `permanent-error`. */
    condition: token.nullable(),
    /** It could only be shown by breaking something live, which Quirky never does. */
    needsLiveFailure: z.boolean(),
    /** What it was worked out from; null when unknown. */
    basis: z.strictObject({
      input: z.custom<CheckInput>(isCheckInput).nullable(),
      policyDigest: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .nullable()
    })
  })
  .refine(({ checkId, path }) => checkId !== null || path !== null, 'names no check and no path')
export type CheckSuggestion = z.infer<typeof checkSuggestionSchema>
export const CHECK_SUGGESTION_LIMIT = 32

/** The behaviors a person approved, at one revision of the scope. */
export const approvedRequirementsSchema = z.strictObject({
  revision: token,
  requirements: z
    .array(z.strictObject({ id: token, title: line, checks: z.array(token).max(16) }))
    .max(64)
})
export type ApprovedRequirements = z.infer<typeof approvedRequirementsSchema>
export type RequirementCoverage =
  | { coverage: 'none' }
  | ({ coverage: 'current' | 'last-known' } & ApprovedRequirements)
