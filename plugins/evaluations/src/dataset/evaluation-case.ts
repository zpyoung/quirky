import { createHash } from 'node:crypto'
import { z } from 'zod'

const MAX_TEXT = 256 * 1024
const label = z.string().trim().min(1).max(200)
const prose = z.string().trim().min(1).max(32_000)
const gitOid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
export const severitySchema = z.enum(['low', 'medium', 'high', 'critical'])
const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)

/** Plain names only, so no path can reach Git's own files on a disk that ignores case. */
const filePath = z
  .string()
  .max(300)
  .refine(
    (path) =>
      path
        .split('/')
        .every(
          (part) =>
            /^[\w@+=,()[\].][\w@+=,()[\]. -]*$/.test(part) &&
            !/^\.git$/i.test(part) &&
            !/[. ]$/.test(part)
        ),
    'must be a relative path outside .git'
  )
const caseFile = z.strictObject({ path: filePath, text: z.string().max(MAX_TEXT) })
const caseFiles = z
  .array(caseFile)
  .max(200)
  .refine(
    (files) => new Set(files.map(({ path }) => path.toLowerCase())).size === files.length,
    'must name each file once'
  )

/** Work on top of a base: the change under review, a reference solution or a participant's own. */
export const caseChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('files'),
    files: z
      .array(z.strictObject({ path: filePath, text: z.string().max(MAX_TEXT).nullable() }))
      .min(1)
      .max(200)
  }),
  z.strictObject({ kind: z.literal('patch'), patch: z.string().min(1).max(MAX_TEXT) })
])

const caseBaseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('files'), files: caseFiles.min(1) }),
  z.strictObject({
    kind: z.literal('repository'),
    repoId: z.string().min(1).max(256),
    commit: gitOid,
    /** Proves that a rebuilt base has the same files. */
    tree: gitOid
  })
])

/** Everything a participant may be given. It says nothing about the case itself. */
export const participantInputsSchema = z.strictObject({
  requirements: prose,
  base: caseBaseSchema,
  change: caseChangeSchema.nullable(),
  environment: z.strictObject({
    runtime: z.enum(['node', 'other']),
    minimumMajor: z.number().int().positive().max(999).nullable(),
    notes: z.string().max(2000).nullable()
  })
})

export const caseFactsSchema = z
  .strictObject({
    title: label,
    /** Related patches, variants and controls share one, and always stay in one partition. */
    family: identifier,
    label: z.enum(['defect', 'clean-control']),
    taskClass: z.enum(['review', 'bug-fix', 'feature', 'refactor', 'other']),
    risk: z.enum(['low', 'medium', 'high']),
    difficulty: z.enum(['easy', 'medium', 'hard']),
    repository: label,
    /** Set when the answers can be read by anyone, such as in a public repository. */
    answersPublishedAt: z.url().max(500).nullable(),
    provenance: z.strictObject({
      origin: z.enum(['historical', 'synthetic']),
      /** Issues, commits, pull requests and runs it came from. */
      sources: z
        .array(
          z.strictObject({
            kind: z.enum(['issue', 'commit', 'pull-request', 'run', 'artifact']),
            id: label,
            digest: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .nullable()
          })
        )
        .max(60),
      confirmation: z
        .strictObject({
          method: z.enum(['git-history', 'reproduction']),
          detail: z.string().trim().min(1).max(2000)
        })
        .nullable(),
      notes: z.string().max(4000).nullable()
    })
  })
  .refine(({ provenance }) => provenance.origin !== 'historical' || provenance.confirmation, {
    path: ['provenance', 'confirmation'],
    message: 'a historical case needs a confirmed defect or control; otherwise label it synthetic'
  })

export const caseAnswersSchema = z
  .strictObject({
    expected: prose,
    tests: caseFiles.min(1),
    /** Run in a private copy, with QUIRKY_CHECK_REPORT set to the file it must write. */
    command: z.array(z.string().min(1).max(500)).min(1).max(20),
    timeoutSeconds: z.number().int().min(1).max(600),
    /** Observable behaviours. A run that doesn't report every one has no result. */
    checks: z.array(identifier).min(1).max(100),
    defects: z
      .array(
        z.strictObject({
          id: identifier,
          path: filePath,
          line: z.number().int().positive().nullable(),
          severity: severitySchema,
          expected: z.string().min(1).max(4000),
          observed: z.string().min(1).max(4000),
          failsChecks: z.array(identifier).min(1).max(100)
        })
      )
      .max(20),
    /** Applied on top of the change. */
    reference: caseChangeSchema.nullable()
  })
  .refine(
    ({ checks, defects }) =>
      new Set(checks).size === checks.length &&
      defects.every(({ failsChecks }) => failsChecks.every((id) => checks.includes(id))),
    { path: ['checks'], message: 'must name each check once and every check a defect fails' }
  )

const evaluatorRecord = { facts: caseFactsSchema, answers: caseAnswersSchema }

function labelMatches({ facts, answers }: { facts: CaseFacts; answers: CaseAnswers }): boolean {
  return facts.label === 'defect'
    ? answers.defects.length > 0 && answers.reference !== null
    : answers.defects.length === 0 && answers.reference === null
}
const labelProblem =
  'a defect needs annotations and a reference solution, and a clean control has neither'

/** The file a reviewed fixture is imported from. */
export const evaluationCaseSchema = z
  .strictObject({
    format: z.literal('quirky.evaluation-case'),
    version: z.literal(1),
    participant: participantInputsSchema,
    ...evaluatorRecord
  })
  .refine(labelMatches, labelProblem)

/** What a person adds to a run's own inputs to make a case of it. */
export const evaluationAnswersSchema = z
  .strictObject({
    format: z.literal('quirky.evaluation-answers'),
    version: z.literal(1),
    environment: participantInputsSchema.shape.environment,
    ...evaluatorRecord
  })
  .refine(labelMatches, labelProblem)

export type CaseFile = z.infer<typeof caseFile>
export type CaseChange = z.infer<typeof caseChangeSchema>
export type CaseBase = z.infer<typeof caseBaseSchema>
export type ParticipantInputs = z.infer<typeof participantInputsSchema>
export type CaseFacts = z.infer<typeof caseFactsSchema>
export type CaseAnswers = z.infer<typeof caseAnswersSchema>
export type EvaluationCase = z.infer<typeof evaluationCaseSchema>
export type EvaluationAnswers = z.infer<typeof evaluationAnswersSchema>

export function contentDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** Parsing puts keys in schema order, so equal cases have equal digests. */
export function caseDigest({ participant, facts, answers }: EvaluationCase): string {
  return contentDigest([participant, facts, answers])
}
