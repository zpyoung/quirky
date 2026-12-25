import { createHash } from 'node:crypto'
import { z } from 'zod'
import { recordedStatementSchema } from '../reviews/behavior-record'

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
              .nullable(),
            /** Of a pull request, when the case was made. Missing means that nobody said. */
            state: z.enum(['open', 'merged', 'closed']).optional()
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

/** What the change does to behaviour, wrong or not, for scoring what reviewers say about it. */
const caseBehaviorSchema = z.strictObject({
  category: z.enum([
    'retry-policy',
    'exception-handling',
    'ipc-dispatch',
    'clean-refactor',
    'false-objection',
    'other'
  ]),
  expected: z
    .array(
      z.strictObject({
        id: identifier,
        path: filePath,
        line: z.number().int().positive().nullable(),
        /** `conditional` when it depends on something that the code doesn't show. */
        basis: z.enum(['observed', 'conditional']),
        statement: z.string().trim().min(1).max(4000),
        /** The behaviour records that would state it. */
        recordedAs: z
          .array(
            z.strictObject({
              kind: recordedStatementSchema,
              path: filePath,
              symbol: z.string().min(1).max(1024).nullable()
            })
          )
          .max(20)
      })
    )
    .max(20)
    .refine(
      (changes) => new Set(changes.map(({ id }) => id)).size === changes.length,
      'must have different ids'
    )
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
    reference: caseChangeSchema.nullable(),
    behavior: caseBehaviorSchema.optional()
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

/** What an open or abandoned pull request says is wrong was never confirmed by its history. */
function pullRequestsSettled({ facts, answers }: { facts: CaseFacts; answers: CaseAnswers }) {
  const { sources, confirmation } = facts.provenance
  const states = sources
    .filter(({ kind }) => kind === 'pull-request')
    .map(({ state }) => state ?? 'unknown')
  const isUnconfirmed =
    facts.label === 'defect' &&
    confirmation?.method === 'git-history' &&
    states.some((state) => state === 'open' || state === 'closed')
  return !isUnconfirmed && !(answers.behavior && states.includes('unknown'))
}
const pullRequestProblem =
  'a defect confirmed by Git history needs merged pull requests, and a case with expected behaviour changes needs the state of every pull request'

/** The file a reviewed fixture is imported from. */
export const evaluationCaseSchema = z
  .strictObject({
    format: z.literal('quirky.evaluation-case'),
    version: z.literal(1),
    participant: participantInputsSchema,
    ...evaluatorRecord
  })
  .refine(labelMatches, labelProblem)
  .refine(pullRequestsSettled, pullRequestProblem)

/** What a person adds to a run's own inputs to make a case of it. */
export const evaluationAnswersSchema = z
  .strictObject({
    format: z.literal('quirky.evaluation-answers'),
    version: z.literal(1),
    environment: participantInputsSchema.shape.environment,
    ...evaluatorRecord
  })
  .refine(labelMatches, labelProblem)
  .refine(pullRequestsSettled, pullRequestProblem)

export type CaseFile = z.infer<typeof caseFile>
export type CaseChange = z.infer<typeof caseChangeSchema>
export type CaseBase = z.infer<typeof caseBaseSchema>
export type ParticipantInputs = z.infer<typeof participantInputsSchema>
export type CaseFacts = z.infer<typeof caseFactsSchema>
export type CaseAnswers = z.infer<typeof caseAnswersSchema>
export type CaseBehavior = z.infer<typeof caseBehaviorSchema>
export type ExpectedChange = CaseBehavior['expected'][number]
export type EvaluationCase = z.infer<typeof evaluationCaseSchema>
export type EvaluationAnswers = z.infer<typeof evaluationAnswersSchema>

export function contentDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** Parsing puts keys in schema order, so equal cases have equal digests. */
export function caseDigest({ participant, facts, answers }: EvaluationCase): string {
  return contentDigest([participant, facts, answers])
}
