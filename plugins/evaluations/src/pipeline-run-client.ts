import { createHash } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'

const token = z.string().min(1).max(128)
const timestamp = z.string().max(64)

const costSchema = z.object({
  currency: z.string().min(1).max(16).nullable(),
  micros: z
    .string()
    .regex(/^-?\d+$/)
    .max(32)
    .nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})

// Only version 2 sends these, and only for runs whose caller gave them.
const lineageSchema = z.object({
  purpose: z.string().min(1).max(64).nullish(),
  parentRunId: token.nullish(),
  parentAttempt: z.object({ stageId: token, attempt: z.number().int().nonnegative() }).nullish()
})

const runSchema = lineageSchema.extend({
  runId: token,
  scopeId: token,
  pipelineId: token,
  pipelineName: z.string().max(256),
  oneOff: z.boolean(),
  status: z.enum(['running', 'completed', 'stopped']),
  currentStageId: token.nullable(),
  definition: z.object({
    kind: z.enum(['snapshot', 'revision']),
    id: token,
    revision: z.number().int().positive(),
    digest: z.string().regex(/^[0-9a-f]{64}$/)
  }),
  revision: z.number().int().positive(),
  startedAt: timestamp,
  updatedAt: timestamp,
  finishedAt: timestamp.nullable(),
  archivedAt: timestamp.nullable(),
  coverage: z.enum(['complete', 'partial']),
  cost: costSchema
})

export const stageSchema = z.object({
  stageId: token,
  name: z.string().max(256),
  status: z.string().max(64),
  attempts: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  openedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  cost: costSchema,
  gates: z.array(z.string().max(64)),
  moreGates: z.boolean(),
  checks: z.array(
    z.object({
      memberKey: z.string(),
      outcome: z.string().max(64),
      attempt: z.number().int().nonnegative(),
      round: z.number().int().nonnegative(),
      at: timestamp,
      diagnostic: z.string().max(1024)
    })
  ),
  sessions: z.array(
    z.object({
      sessionId: token,
      /** Version 2 only: what this session's use is charged under. */
      chargeId: token.optional(),
      memberKey: z.string().nullable(),
      role: z.string().max(64),
      attempt: z.number().int().nonnegative().nullable(),
      round: z.number().int().nonnegative().nullable(),
      agent: z.string().max(128),
      model: z.string().max(256).nullable(),
      startedAt: timestamp,
      endedAt: timestamp.nullable(),
      outcome: z.string().max(64),
      cost: costSchema
    })
  ),
  /** Set here, not by Pipelines: no record was left out. */
  allRecords: z.boolean().optional(),
  decisions: z.array(
    z.object({
      id: token,
      kind: z.string().max(64),
      state: z.string().max(64),
      by: z.string().max(256).nullable(),
      at: timestamp,
      round: z.number().int().nonnegative().nullable(),
      optionId: z.string().max(128).nullable()
    })
  )
})

const partStageSchema = stageSchema.extend({
  /** Version 2 only: the next records of the stage that ended the page before. */
  continued: z.boolean().optional()
})

const listSchema = z.object({ runs: z.array(runSchema), cursor: token.nullable() })
const detailSchema = z.object({
  run: runSchema,
  stages: z.array(partStageSchema),
  cursor: token.nullable()
})
const changesSchema = z.object({
  events: z.array(
    z.object({
      eventId: token,
      cursor: token,
      runId: token,
      revision: z.number().int().positive(),
      status: z.enum(['running', 'completed', 'stopped']),
      at: timestamp
    })
  ),
  cursor: token.nullable()
})

const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const unknownFact = z.object({ unknown: token })
/** Null when Pipelines never recorded it. */
const known = <T extends z.ZodType>(value: T) => z.union([value, unknownFact.transform(() => null)])
const artifactSchema = z.object({
  id: token,
  kind: token,
  audience: z.enum(['worker', 'audit']),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
})
const snapshotSchema = z.object({
  runId: token,
  snapshot: known(
    z.object({
      brief: artifactSchema.nullable(),
      acceptanceCriteria: artifactSchema.nullable(),
      /** The issue the run was started for. */
      tracker: z
        .object({
          namespace: token,
          id: z.string().min(1).max(256),
          uid: z.string().max(256).nullable()
        })
        .nullish(),
      definition: z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/) }),
      members: z.array(
        z.object({
          key: z.string(),
          host: z.string(),
          kind: z.enum(['git', 'folder']),
          repoId: z.string().nullable()
        })
      )
    })
  ),
  members: z
    .array(
      z.object({
        key: z.string(),
        finalCommit: known(oid),
        review: z
          .object({
            provider: z.enum(['github', 'gitlab']),
            repo: z.string().max(512),
            number: z.number().int().positive()
          })
          .nullable()
      })
    )
    .optional(),
  replay: z.object({
    exact: z.boolean(),
    missing: z.array(z.object({ part: z.string(), reason: z.string() }))
  })
})
const outputSchema = z.object({
  record: z.literal('output'),
  key: token,
  at: timestamp,
  stageId: z.string().max(64),
  attempt: known(z.number().int().nonnegative()),
  member: z.object({ key: z.string(), host: z.string() }),
  from: known(oid),
  head: known(oid),
  /** Null when nothing was committed. */
  diff: z.union([artifactSchema, unknownFact, z.null()])
})
const outputsSchema = z.object({ records: z.array(outputSchema), cursor: token.nullable() })
const reviewSchema = z.object({
  record: z.literal('review'),
  key: token,
  at: timestamp,
  stageId: z.string().max(64),
  round: known(z.number().int().nonnegative()),
  member: z.object({ key: z.string(), host: z.string() }),
  outcome: z.enum(['passed', 'failed']),
  /** `unchecked` when the reviewer could have been the author. */
  independence: z.enum(['checked', 'unchecked']),
  /** Someone else passed the verdict on, so Pipelines doesn't take it as a pass either. */
  relayed: z.boolean(),
  commit: known(oid),
  findings: known(z.array(token))
})
const reviewsSchema = z.object({
  records: z.array(
    z.union([reviewSchema, z.object({ record: z.literal('unreadable') }).transform(() => null)])
  ),
  cursor: token.nullable()
})
const artifactPageSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('available'),
    artifact: artifactSchema,
    offset: z.number().int().nonnegative(),
    base64: z.base64(),
    nextOffset: z.number().int().positive().nullable()
  }),
  z.object({ state: z.literal('unavailable'), reason: z.string().max(128) })
])

export type RunSnapshot = z.infer<typeof snapshotSchema>
export type RunOutput = z.infer<typeof outputSchema>
export type RunReview = z.infer<typeof reviewSchema>
export type ArtifactPointer = z.infer<typeof artifactSchema>
export type ArtifactText = { text: string; digest: string } | { unavailable: string }

export type ObservedCost = z.infer<typeof costSchema>
export type ProviderRun = z.infer<typeof runSchema>
export type ProviderStage = z.infer<typeof stageSchema>
export type ProviderEvent = z.infer<typeof changesSchema>['events'][number]
export type ProviderDetail = { run: ProviderRun; stages: ProviderStage[]; truncated: boolean }

export type ProviderProblem =
  | 'not_enabled'
  | 'incompatible'
  | 'access_denied'
  | 'unexpected_response'
  | 'unreachable'

export class ProviderUnavailable extends Error {
  constructor(readonly problem: ProviderProblem) {
    super(problem)
    this.name = 'ProviderUnavailable'
  }
}
export class ChangeCursorExpired extends Error {}
export class ObservationDeadline extends Error {}
export class RunDetailUnavailable extends Error {
  constructor(readonly reason: 'missing' | 'too_large' | 'changing') {
    super(reason)
    this.name = 'RunDetailUnavailable'
  }
}

export type PipelineRunClient = {
  list(projectKey: string, cursor: string | null): Promise<z.infer<typeof listSchema>>
  changes(projectKey: string, cursor: string | null): Promise<z.infer<typeof changesSchema>>
  detail(projectKey: string, runId: string): Promise<ProviderDetail>
  /** The rest needs version 2. An older Pipelines throws `incompatible`. */
  snapshot(projectKey: string, runId: string): Promise<RunSnapshot>
  outputs(projectKey: string, runId: string): Promise<RunOutput[]>
  /** Null when a review can't be read, because the others alone could look like a pass. */
  reviews(projectKey: string, runId: string): Promise<RunReview[] | null>
  artifactText(projectKey: string, artifact: ArtifactPointer): Promise<ArtifactText>
}

// Host requests are capped at 64 KiB, so a page of summaries stays well under the contract's 100.
const LIST_PAGE = 25
const CHANGES_PAGE = 100
const MAX_DETAIL_PAGES = 20
const MAX_DETAIL_RESTARTS = 3
const EVIDENCE_PAGE = 50
const MAX_EVIDENCE_PAGES = 40

function requestFailure(error: unknown): Error {
  if (error instanceof ObservationDeadline) {
    return error
  }
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('cursor_expired')) {
    return new ChangeCursorExpired('cursor_expired')
  }
  if (message.includes('not_found')) {
    return new RunDetailUnavailable('missing')
  }
  if (message.includes('payload_too_large')) {
    return new RunDetailUnavailable('too_large')
  }
  return new ProviderUnavailable(message.includes('scope_denied') ? 'access_denied' : 'unreachable')
}

function addStages(stages: ProviderStage[], page: z.infer<typeof partStageSchema>[]): void {
  for (const { continued, ...part } of page) {
    const open = continued ? stages.at(-1) : undefined
    if (!open) {
      stages.push(part)
      continue
    }
    if (open.stageId !== part.stageId) {
      throw new ProviderUnavailable('unexpected_response')
    }
    open.checks.push(...part.checks)
    open.sessions.push(...part.sessions)
    open.decisions.push(...part.decisions)
  }
}

/** The only module that knows the Pipelines run contract. */
export function createPipelineRunClient(
  requests: Pick<Context['requests'], 'send'>,
  deadline: number
): PipelineRunClient {
  let runsVersion: 1 | 2 = 2

  /** Asks for version 2, and for version 1 from a Pipelines that doesn't have it yet. */
  async function requestRuns<T>(
    projectKey: string,
    name: 'runs.list' | 'runs.get',
    input: Record<string, string | number>,
    schema: z.ZodType<T>
  ): Promise<T> {
    if (runsVersion === 2) {
      try {
        return await request(projectKey, name, 2, input, schema)
      } catch (error) {
        if (!(error instanceof ProviderUnavailable) || error.problem !== 'incompatible') {
          throw error
        }
        runsVersion = 1
      }
    }
    return request(projectKey, name, 1, input, schema)
  }

  async function request<T>(
    projectKey: string,
    name:
      | 'runs.list'
      | 'runs.get'
      | 'runs.changes'
      | 'runs.snapshot'
      | 'runs.evidence'
      | 'artifacts.get',
    version: 1 | 2,
    input: Record<string, string | number>,
    schema: z.ZodType<T>
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let response: Awaited<ReturnType<Context['requests']['send']>>
    try {
      response = await Promise.race([
        requests.send({ pluginKey: 'quirky.pipelines', name, version, projectKey, input }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new ObservationDeadline('observation_deadline')),
            Math.max(0, deadline - Date.now())
          )
        })
      ])
    } catch (error) {
      throw requestFailure(error)
    } finally {
      clearTimeout(timer)
    }
    if (!response.available) {
      throw new ProviderUnavailable(response.reason)
    }
    const parsed = schema.safeParse(response.result)
    if (!parsed.success) {
      throw new ProviderUnavailable('unexpected_response')
    }
    return parsed.data
  }

  const after = (cursor: string | null): Record<string, string> =>
    cursor === null ? {} : { cursor }

  async function readDetail(projectKey: string, runId: string): Promise<ProviderDetail | null> {
    const stages: ProviderStage[] = []
    let first: ProviderRun | undefined
    let cursor: string | null = null
    for (let page = 0; page < MAX_DETAIL_PAGES; page += 1) {
      const detail: z.infer<typeof detailSchema> = await requestRuns(
        projectKey,
        'runs.get',
        { runId, ...after(cursor) },
        detailSchema
      )
      if (detail.run.runId !== runId) {
        throw new ProviderUnavailable('unexpected_response')
      }
      first ??= detail.run
      if (detail.run.revision !== first.revision) {
        return null
      }
      addStages(stages, detail.stages)
      if (detail.cursor === null && runsVersion === 2) {
        const whole = stages.map((stage) => ({ ...stage, allRecords: true }))
        return { run: detail.run, stages: whole, truncated: false }
      }
      if (detail.cursor === null || detail.cursor === cursor) {
        return { run: detail.run, stages, truncated: detail.cursor !== null }
      }
      cursor = detail.cursor
    }
    return first ? { run: first, stages, truncated: true } : null
  }

  async function readEvidence<T>(
    projectKey: string,
    runId: string,
    record: 'output' | 'review',
    schema: z.ZodType<{ records: T[]; cursor: string | null }>
  ): Promise<T[]> {
    const records: T[] = []
    let cursor: string | null = null
    for (let page = 0; page < MAX_EVIDENCE_PAGES; page += 1) {
      const found: { records: T[]; cursor: string | null } = await request(
        projectKey,
        'runs.evidence',
        2,
        { runId, record, limit: EVIDENCE_PAGE, ...after(cursor) },
        schema
      )
      records.push(...found.records)
      if (found.cursor === null) {
        return records
      }
      cursor = found.cursor
    }
    throw new RunDetailUnavailable('too_large')
  }

  async function readArtifact(
    projectKey: string,
    { id, digest }: ArtifactPointer
  ): Promise<ArtifactText> {
    const parts: Buffer[] = []
    let offset: number | null = 0
    let promised = digest
    while (offset !== null) {
      const page: z.infer<typeof artifactPageSchema> = await request(
        projectKey,
        'artifacts.get',
        2,
        { artifactId: id, offset },
        artifactPageSchema
      )
      if (page.state === 'unavailable') {
        return { unavailable: page.reason }
      }
      if (page.nextOffset !== null && page.nextOffset <= offset) {
        throw new ProviderUnavailable('unexpected_response')
      }
      promised ??= page.artifact.digest
      parts.push(Buffer.from(page.base64, 'base64'))
      offset = page.nextOffset
    }
    const body = Buffer.concat(parts)
    const actual = createHash('sha256').update(body).digest('hex')
    if (actual !== promised) {
      return { unavailable: 'altered' }
    }
    return { text: body.toString('utf8'), digest: actual }
  }

  return {
    snapshot: (projectKey, runId) =>
      request(projectKey, 'runs.snapshot', 2, { runId }, snapshotSchema),
    outputs: (projectKey, runId) => readEvidence(projectKey, runId, 'output', outputsSchema),
    reviews: async (projectKey, runId) => {
      const records = await readEvidence(projectKey, runId, 'review', reviewsSchema)
      const reviews = records.filter((record) => record !== null)
      return reviews.length === records.length ? reviews : null
    },
    artifactText: readArtifact,
    list: (projectKey, cursor) =>
      requestRuns(projectKey, 'runs.list', { limit: LIST_PAGE, ...after(cursor) }, listSchema),
    changes: (projectKey, cursor) =>
      request(
        projectKey,
        'runs.changes',
        1,
        { limit: CHANGES_PAGE, ...after(cursor) },
        changesSchema
      ),
    detail: async (projectKey, runId) => {
      for (let restart = 0; restart < MAX_DETAIL_RESTARTS; restart += 1) {
        const detail = await readDetail(projectKey, runId)
        if (detail) {
          return detail
        }
      }
      throw new RunDetailUnavailable('changing')
    }
  }
}
