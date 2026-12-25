import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  createPipelineRunClient,
  ProviderUnavailable,
  RunDetailUnavailable
} from '../pipeline-run-client'
import { BEHAVIOR_CASES } from '../seeds/behavior-cases'
import { SEED_CASES } from '../seeds/seed-cases'
import type { EvaluationsDb } from '../store/evaluations-db'
import { caseDocuments } from './case-documents'
import { areNearDuplicates, caseFingerprint } from './case-similarity'
import { CaseStore, DatasetProblem, holdsSealedCases, type StoredCase } from './case-store'
import { CaseUploads } from './case-uploads'
import { verifyCase } from './case-verification'
import { DatasetExperiments, forgetRunningTests } from './dataset-experiments'
import { evaluationAnswersSchema, evaluationCaseSchema } from './evaluation-case'
import { EvaluationWorkspaces, type HostFolders } from './evaluation-workspaces'
import { EvaluatorVault, VaultUnavailable } from './evaluator-vault'
import { FamilyPartitions, partitionSchema } from './family-partitions'
import { releaseBlockers } from './release-claim'
import { readBaseTree, snapshotBases, withStoredBase } from './repository-bases'
import { curateRunOutput, listRunOutputs } from './run-curation'
import { deleteUnreadableCases } from './unreadable-case-deletion'

const CASE_PAGE = 30
const OUTPUT_LIMIT = 50
const FAMILY_LIMIT = 150
const HISTORY_SHOWN = 20
// Panel messages are capped at 64 KiB, and a character can take several bytes.
const TEXT_PART = 12_000
const DETAIL_SHOWN = 1500
const PIPELINES_BUDGET_MS = 10_000
const VERIFY_WAIT_MS = 20_000

const projectKey = z.string().min(1)
const caseKey = z.string().min(1).max(64)
const revision = z.number().int().positive()
const uploadId = z.string().min(1).max(64)
const runId = z.string().min(1).max(128)
const note = z.string().trim().min(1).max(2000)

const BUILT_IN = { pipeline: SEED_CASES, behavior: BEHAVIOR_CASES }

const readInput = z.discriminatedUnion('view', [
  z.strictObject({
    projectKey,
    view: z.literal('list'),
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({ projectKey, view: z.literal('case'), caseKey }),
  z.strictObject({
    projectKey,
    view: z.literal('text'),
    caseKey,
    revision,
    document: z.string().max(32),
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({ projectKey, view: z.literal('run-outputs'), runId })
])
const uploadInput = z.strictObject({
  projectKey,
  uploadId,
  index: z.number().int().nonnegative(),
  text: z.string().min(1).max(TEXT_PART)
})
const actInput = z.discriminatedUnion('action', [
  z.strictObject({
    projectKey,
    action: z.literal('add-seeds'),
    /** An older panel names none and means the first. */
    set: z.enum(['pipeline', 'behavior']).optional()
  }),
  z.strictObject({
    projectKey,
    action: z.literal('import'),
    uploadId,
    /** Adds a revision to this case instead of a new case. */
    caseKey: caseKey.optional()
  }),
  z.strictObject({
    projectKey,
    action: z.literal('curate'),
    uploadId,
    runId,
    outputKey: z.string().min(1).max(128)
  }),
  z.strictObject({ projectKey, action: z.literal('verify'), caseKey, revision }),
  z.strictObject({ projectKey, action: z.enum(['admitted', 'rejected']), caseKey, revision, note }),
  z.strictObject({ projectKey, action: z.enum(['withdraw', 'expose']), caseKey, note }),
  z.strictObject({
    projectKey,
    action: z.literal('redact'),
    caseKey,
    texts: z.array(z.string().min(1).max(4000)).min(1).max(20),
    note
  }),
  z.strictObject({
    projectKey,
    action: z.literal('freeze'),
    partitions: z.record(z.string().max(64), partitionSchema)
  }),
  z.strictObject({ projectKey, action: z.literal('delete-unreadable') })
])

export type DatasetContext = Pick<
  Context,
  | 'secrets'
  | 'executionSnapshots'
  | 'projects'
  | 'requests'
  | 'invocation'
  | 'contracts'
  | 'sessions'
  | 'workspaces'
>
/** Opens the database for one project, after checking that the caller may use it. */
export type WithProjectDb = <T>(
  projectKey: string,
  work: (db: EvaluationsDb) => T | Promise<T>
) => Promise<T>

export const uploads = new CaseUploads()
const verifying = new Map<string, Promise<unknown>>()
let checkedForLeftovers = false

export function resetDatasets(): void {
  uploads.clear()
  forgetRunningTests()
  checkedForLeftovers = false
}

export function isEvaluator(context: DatasetContext): boolean {
  return context.invocation?.kind === 'desktop'
}

export function requireEvaluator(context: DatasetContext): string {
  if (!isEvaluator(context) || !context.invocation) {
    throw new Error('scope_denied')
  }
  return context.invocation.subject
}

/** One project's datasets, for these commands and for the experiments that use them. */
export async function openDatasets(
  context: DatasetContext,
  db: EvaluationsDb,
  project: string,
  {
    createKey = false,
    hostFolders = null
  }: { createKey?: boolean; hostFolders?: HostFolders | null } = {}
) {
  const vault = await (createKey
    ? EvaluatorVault.create(context.secrets, holdsSealedCases(db))
    : EvaluatorVault.open(context.secrets, holdsSealedCases(db)))
  const bases = snapshotBases(context, project)
  const cases = new CaseStore(db, vault, project)
  const partitions = new FamilyPartitions(cases, vault)
  const workspaces = new EvaluationWorkspaces(db, project, bases, hostFolders)
  const experiments = new DatasetExperiments(cases, partitions, vault, workspaces, bases)
  if (!checkedForLeftovers) {
    checkedForLeftovers = true
    await workspaces.removeAbandoned()
  }
  return { bases, cases, partitions, workspaces, experiments, vault }
}
export type Datasets = Awaited<ReturnType<typeof openDatasets>>

/** Reasons the panel can explain. Anything else is an error. */
export async function answer<T extends object>(
  work: () => Promise<T>
): Promise<T | { problem: string; detail: string | null }> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof DatasetProblem) {
      return { problem: error.reason, detail: error.detail?.slice(0, DETAIL_SHOWN) ?? null }
    }
    if (error instanceof VaultUnavailable) {
      return { problem: error.reason, detail: null }
    }
    if (error instanceof ProviderUnavailable) {
      return { problem: `provider.${error.problem}`, detail: null }
    }
    if (error instanceof RunDetailUnavailable) {
      return { problem: 'output_not_found', detail: null }
    }
    if (error instanceof z.ZodError) {
      return { problem: 'invalid_case', detail: z.prettifyError(error).slice(0, DETAIL_SHOWN) }
    }
    throw error
  }
}

function summarize({ facts, ...item }: StoredCase) {
  return {
    caseKey: item.caseKey,
    revision: item.revision,
    status: item.status,
    verified: item.verified,
    exposures: [...new Set(item.exposures.map(({ kind }) => kind))],
    title: facts.title,
    family: facts.family,
    label: facts.label,
    origin: facts.provenance.origin,
    risk: facts.risk,
    difficulty: facts.difficulty
  }
}

function readList({ cases, partitions, experiments, vault }: Datasets, offset: number) {
  const all = cases.list()
  const freezes = partitions.list()
  const [latest] = freezes
  const families = [
    ...new Set(
      all
        .filter(({ status, verified }) => status === 'admitted' && verified === 'passed')
        .map(({ facts }) => facts.family)
    )
  ]
  const familyOf = new Map(all.map(({ caseKey: key, facts }) => [key, facts.family]))
  const placed = new Map(latest?.members.map((member) => [member.caseKey, member.partition]))
  return {
    /** Also when nothing in this project is sealed: no private case can be added to it. */
    keyIsLost: vault.keyIsLost,
    counts: cases.statusCounts(),
    total: all.length,
    offset,
    pageSize: CASE_PAGE,
    cases: all.slice(offset, offset + CASE_PAGE).map((item) => ({
      ...summarize(item),
      partition: placed.get(item.caseKey) ?? null
    })),
    familyCount: families.length,
    families: families.slice(0, FAMILY_LIMIT).map((family) => ({
      family,
      partition:
        latest?.members.find((member) => familyOf.get(member.caseKey) === family)?.partition ?? null
    })),
    freeze: latest
      ? {
          number: latest.number,
          at: latest.at,
          by: latest.by,
          shortfalls: latest.shortfalls.slice(0, FAMILY_LIMIT)
        }
      : null,
    experiments: experiments.list().length,
    unreplayable: experiments.list().filter((item) => item.unreplayableReason !== null).length,
    blockers: releaseBlockers(cases, partitions, experiments)
  }
}

const verifyId = (project: string, key: string, wanted: number) => `${project}/${key}/${wanted}`

function readCase({ cases }: Datasets, key: string) {
  const found = cases.get(key)
  const { facts, body } = found
  const history = cases.history(key)
  return {
    ...summarize(found),
    digest: found.digest,
    participantDigest: found.participantDigest,
    taskClass: facts.taskClass,
    repository: facts.repository,
    answersPublishedAt: facts.answersPublishedAt,
    provenance: {
      ...facts.provenance,
      sources: facts.provenance.sources.map(({ kind, id }) => ({ kind, id }))
    },
    checks: cases
      .checks(key, found.revision)
      .map((check) => ({ ...check, detail: check.detail.slice(0, DETAIL_SHOWN) })),
    history: history
      .slice(-HISTORY_SHOWN)
      .map((event) => ({ ...event, note: event.note?.slice(0, 300) ?? null })),
    earlierEvents: Math.max(0, history.length - HISTORY_SHOWN),
    documents: body
      ? caseDocuments(body).map(({ id, audience, text }) => ({ id, audience, size: text.length }))
      : [],
    verifying: verifying.has(verifyId(cases.projectKey, key, found.revision))
  }
}

export function readDatasets(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = readInput.parse(rawInput)
  return withProjectDb(input.projectKey, (db) =>
    answer(async () => {
      const datasets = await openDatasets(context, db, input.projectKey)
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        // A paired device gets counts only: no titles, labels, families or answers.
        return { counts: datasets.cases.statusCounts() }
      }
      if (input.view === 'list') {
        return readList(datasets, input.offset)
      }
      if (input.view === 'case') {
        return readCase(datasets, input.caseKey)
      }
      if (input.view === 'text') {
        const { body } = datasets.cases.get(input.caseKey, input.revision)
        const found = body && caseDocuments(body).find(({ id }) => id === input.document)
        if (!found) {
          throw new DatasetProblem('case_withdrawn')
        }
        const end = input.offset + TEXT_PART
        return {
          text: found.text.slice(input.offset, end),
          nextOffset: end < found.text.length ? end : null
        }
      }
      return {
        outputs: (await listRunOutputs(pipelines(context), input.projectKey, input.runId)).slice(
          0,
          OUTPUT_LIMIT
        )
      }
    })
  )
}

function pipelines(context: DatasetContext) {
  return createPipelineRunClient(context.requests, Date.now() + PIPELINES_BUDGET_MS)
}

export function uploadCasePart(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = uploadInput.parse(rawInput)
  requireEvaluator(context)
  return withProjectDb(input.projectKey, () =>
    answer(async () => {
      uploads.add(`${input.projectKey}/${input.uploadId}`, input.index, input.text)
      return { received: input.index + 1 }
    })
  )
}

/** A published seed stays published when somebody imports it as their own. */
function noteCopiedSeed(cases: CaseStore, key: string): void {
  const { body, exposures } = cases.get(key)
  const print = body && caseFingerprint(body)
  const seed =
    print &&
    Object.values(BUILT_IN)
      .flat()
      .find((item) => areNearDuplicates(caseFingerprint(item), print))
  if (seed?.facts.answersPublishedAt && exposures.length === 0) {
    cases.expose(key, 'published', seed.facts.answersPublishedAt)
  }
}

async function verifyStored(datasets: Datasets, key: string, wanted: number, by: string) {
  const { facts, body } = datasets.cases.get(key, wanted)
  if (!body) {
    throw new DatasetProblem('case_withdrawn')
  }
  const { base } = body.participant
  const checks = await withStoredBase(
    datasets.bases,
    base.kind === 'repository' ? base : null,
    (bases) => verifyCase({ facts, body }, datasets.workspaces, bases)
  ).catch((error: unknown) => {
    if (error instanceof DatasetProblem && error.reason !== 'participant_at_work') {
      return [{ part: 'base', passed: false, detail: error.message }]
    }
    throw error
  })
  datasets.cases.saveChecks(key, wanted, checks, by)
}

export async function changeDatasets(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  const by = requireEvaluator(context)
  const { projectKey: project } = input
  if (input.action === 'verify') {
    const id = verifyId(project, input.caseKey, input.revision)
    const work =
      verifying.get(id) ??
      withProjectDb(project, async (db) =>
        verifyStored(await openDatasets(context, db, project), input.caseKey, input.revision, by)
      ).finally(() => verifying.delete(id))
    verifying.set(id, work)
    // Tests may outlast this call. They go on, and the panel asks again.
    work.catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    const waited = new Promise<{ running: true }>((resolve) => {
      timer = setTimeout(() => resolve({ running: true }), VERIFY_WAIT_MS)
    })
    return answer(() => Promise.race([work.then(() => ({ running: false })), waited])).finally(() =>
      clearTimeout(timer)
    )
  }
  return withProjectDb(project, (db) =>
    answer(async () => {
      const createKey = input.action === 'import' || input.action === 'curate'
      const { cases, partitions, workspaces } = await openDatasets(context, db, project, {
        createKey
      })
      switch (input.action) {
        case 'add-seeds': {
          const added = BUILT_IN[input.set ?? 'pipeline'].map((seed) => cases.add(seed, { by }))
          return { added: added.filter((item) => item.added).length }
        }
        case 'import': {
          const value = evaluationCaseSchema.parse(uploads.take(`${project}/${input.uploadId}`))
          const added = cases.add(value, { by, caseKey: input.caseKey })
          noteCopiedSeed(cases, added.caseKey)
          return added
        }
        case 'curate': {
          const answers = evaluationAnswersSchema.parse(
            uploads.take(`${project}/${input.uploadId}`)
          )
          const value = await curateRunOutput(
            pipelines(context),
            project,
            input,
            answers,
            (repoId, commit) => readBaseTree(context, project, repoId, commit)
          )
          const added = cases.add(value, { by })
          noteCopiedSeed(cases, added.caseKey)
          return added
        }
        case 'admitted':
        case 'rejected':
          cases.review(input.caseKey, input.revision, input.action, by, input.note)
          return { ok: true }
        case 'withdraw':
          cases.withdraw(input.caseKey, by, input.note)
          await workspaces.closeEndedAttempts()
          return { ok: true }
        case 'expose':
          cases.reportExposure(input.caseKey, by, input.note)
          return { ok: true }
        case 'redact': {
          const revision = cases.redact(input.caseKey, input.texts, by, input.note)
          await workspaces.closeEndedAttempts()
          return { revision }
        }
        case 'freeze':
          return { number: partitions.freeze(input.partitions, by).number }
        case 'delete-unreadable': {
          // Asked again with nothing to wait for in between, because the key may be back.
          const lostVault = await EvaluatorVault.open(context.secrets, holdsSealedCases(db))
          if (!lostVault.keyIsLost) {
            throw new DatasetProblem('key_not_lost')
          }
          // Its comparison would be gone, and with it the only way to stop it.
          if (workspaces.mayHaveReviewer()) {
            throw new DatasetProblem('reviewer_at_work')
          }
          for (const id of deleteUnreadableCases(db, lostVault)) {
            await workspaces.close(id)
          }
          return { ok: true }
        }
      }
    })
  )
}
