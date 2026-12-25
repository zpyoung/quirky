import { z } from 'zod'
import { commitHash, snapshotWorkspaceId } from './execution-snapshots'
import { projectScope } from './project-catalog'
import { sourceRelativePath } from './source-snapshots'

export const SOURCE_CITATION_LIMITS = { citations: 20 } as const

const line = z.number().int().min(1).max(100_000_000)
const revision = z.discriminatedUnion('tree', [
  z.strictObject({ tree: z.literal('working') }),
  z.strictObject({ tree: z.literal('commit'), commit: commitHash })
])

export const citedLines = z
  .strictObject({
    workspaceId: snapshotWorkspaceId,
    /** One line of a path is one line of the question that Git gets. */
    path: sourceRelativePath.refine((path) => !/[\r\n]/.test(path)),
    /** The file the lines were read from. Another text is `changed`, whatever its lines say. */
    contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
    lines: z
      .strictObject({ start: line, end: line })
      .refine(({ start, end }) => start <= end, 'empty line range'),
    /** Where the lines were read. */
    revision,
    /** Shows them on one side of a diff with another revision. */
    diff: z.strictObject({ side: z.enum(['original', 'modified']), other: revision }).optional()
  })
  .refine(({ revision: read, diff }) => {
    const original = diff?.side === 'original' ? read : diff?.other
    return original?.tree !== 'working'
  }, 'the original side of a diff is a commit')

const checkedCitation = z.strictObject({
  state: z.enum(['available', 'changed', 'missing', 'offline', 'unsupported']),
  reason: z
    .enum([
      /** The lines read differently now, or the file ends before them. */
      'lines',
      /** Something else stands where the file was. */
      'replaced',
      /** The path now leads out of the workspace. */
      'outside',
      /** The checkout itself is gone. */
      'workspace',
      /** The commit is gone, or has no such file. */
      'revision',
      /** The workspace is on another computer. */
      'remote',
      'too_large',
      /** Its name says it may hold secrets, whatever is there. */
      'secret',
      /** The editor has no diff of these two revisions. */
      'diff'
    ])
    .optional()
})
/** Sealed by the host for one plugin and one project. Nobody else can read or change it. */
const reference = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(8192)

export const sourceCiteParams = z.strictObject({
  projectKey: projectScope,
  citations: z.array(citedLines).min(1).max(SOURCE_CITATION_LIMITS.citations)
})
/** One result for each citation, in the same order. */
export const sourceCiteResult = z.strictObject({
  results: z
    .array(checkedCitation.extend({ reference: reference.optional() }))
    .max(SOURCE_CITATION_LIMITS.citations)
})
export const sourceOpenCitedParams = z.strictObject({ projectKey: projectScope, reference })
export const sourceOpenCitedResult = z.strictObject({
  opened: z.boolean(),
  result: checkedCitation
})

export type CitedLines = z.infer<typeof citedLines>
export type SourceRevision = z.infer<typeof revision>
export type CheckedCitation = z.infer<typeof checkedCitation>
export type SourceCiteResult = z.infer<typeof sourceCiteResult>
export type SourceOpenCitedResult = z.infer<typeof sourceOpenCitedResult>

/** A diff the editor already has: the index, or two commits. No parent means the first commit. */
export type CitedDiff =
  | { kind: 'unstaged' | 'staged' }
  | { kind: 'commit'; commit: string; parent: string | null }
  | { kind: 'range'; base: string; head: string }

export type CitedDiffTarget = {
  worktreeId: string
  worktreePath: string
  path: string
  diff: CitedDiff
  side: 'original' | 'modified'
  line: number
}
