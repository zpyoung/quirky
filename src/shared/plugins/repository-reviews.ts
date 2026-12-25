import { z } from 'zod'
import { executionSnapshotStateParams } from './execution-snapshots'
import { projectScope } from './project-catalog'

const branch = z
  .string()
  .max(512)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u)
  .refine(
    (name) =>
      !name.includes('..') &&
      !name.includes('//') &&
      !name.endsWith('/') &&
      !name.endsWith('.') &&
      !name.split('/').some((s) => s.startsWith('.') || s.endsWith('.lock'))
  )
const hash = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const provider = z.enum(['github', 'gitlab'])
const identity = z.strictObject({
  provider,
  repo: z.string().min(1).max(1024),
  number: z.number().int().positive()
})
const source = {
  projectKey: projectScope,
  repoId: z.string().min(1).max(4096),
  scope: executionSnapshotStateParams.omit({ projectKey: true }).optional()
}
export const repositoryQuery = z.discriminatedUnion('kind', [
  z.strictObject({
    ...source,
    kind: z.literal('review'),
    branch,
    headCommit: hash.nullable(),
    known: identity.nullish()
  }),
  z.strictObject({ ...source, kind: z.literal('head'), branch }),
  z.strictObject({ ...source, kind: z.literal('contains'), commit: hash, baseRef: branch }),
  z.strictObject({ ...source, kind: z.literal('default-base') })
])
export const repositoryResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.enum(['open', 'closed', 'merged', 'draft']),
    identity,
    headSha: hash.nullable()
  }),
  z.strictObject({ state: z.literal('head'), head: hash }),
  z.strictObject({ state: z.literal('base'), baseRef: branch }),
  z.strictObject({ state: z.enum(['missing', 'none', 'yes', 'no', 'unknown']) })
])
export type RepositoryQuery = z.infer<typeof repositoryQuery>
export type RepositoryResult = z.infer<typeof repositoryResult>
