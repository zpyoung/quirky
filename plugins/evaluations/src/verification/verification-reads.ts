import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { WithProjectDb } from '../dataset/dataset-commands'
import type { IssueOutcome } from '../outcomes/issue-outcomes'
import type { Cohort } from '../outcomes/outcome-report'
import { RISKS, TASK_CLASSES } from '../outcomes/outcome-rule'
import { reportFor } from '../outcomes/stored-outcome-report'
import { definitionKey } from '../overview/run-overview'
import {
  createPipelineRunClient,
  ProviderUnavailable,
  type ArtifactPointer,
  type ProviderStage
} from '../pipeline-run-client'
import type { EvaluationsDb } from '../store/evaluations-db'
import type { ConfirmedDefect, DefectAttribution, JudgedObjection } from './defect-attribution'
import { VerificationLedger } from './verification-ledger'
import { buildVerificationReport } from './verification-report'
import type { Detector, Visit } from './verification-visits'

const OBJECTION_PAGE = 25
const REVISION_LIMIT = 50
const DEFECT_LIMIT = 50
const LOOK_LIMIT = 40
const STATEMENTS_SHOWN = 30
const TEXT_WAIT_MS = 10_000

const projectKey = z.string().min(1)
const time = z.number().int().nonnegative()
export const verificationViews = [
  z.strictObject({
    projectKey,
    view: z.literal('verification'),
    from: time.nullable().default(null),
    to: time.nullable().default(null),
    definitionKey: z.string().max(400).nullable().default(null),
    taskClass: z.enum(TASK_CLASSES).nullable().default(null),
    risk: z.enum(RISKS).nullable().default(null),
    state: z
      .enum(['defect', 'false-alarm', 'disputed', 'flaky', 'unresolved'])
      .nullable()
      .default(null),
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({
    projectKey,
    view: z.literal('objection'),
    recordKey: z.string().min(1).max(128)
  })
] as const
const verificationInput = z.discriminatedUnion('view', verificationViews)
type VerificationInput = z.infer<typeof verificationInput>

const findingText = z.object({
  title: z.string().nullable(),
  expected: z.string().nullable(),
  observed: z.string().nullable(),
  reproduction: z.string().nullable(),
  evidence: z.string().nullable()
})
type FindingText = z.infer<typeof findingText> | { unavailable: string }

/** Computed from what is stored, for the issues the outcomes report would count. */
export function loadVerification(db: EvaluationsDb, project: string, cohort: Cohort, now: number) {
  const stored = reportFor(db, project, cohort, now)
  const stages = new Map<string, ProviderStage[]>()
  const stagesOf = (runId: string): ProviderStage[] => {
    const known = stages.get(runId) ?? stored.observations.stages(project, runId)
    stages.set(runId, known)
    return known
  }
  const records = new VerificationLedger(db, project).records()
  return {
    ...stored,
    stagesOf,
    statements: records.statements,
    verificationReads: records.reads,
    built: stored.built
      ? {
          issues: stored.built.issues,
          ...buildVerificationReport(stored.built.issues, stored.built.report, {
            records,
            observations: stored.records.observations,
            stagesOf
          })
        }
      : null
  }
}

/** Who raised it stays hidden until someone decides, so that it can't sway the decision. */
const shownDetector = ({ state, detector }: JudgedObjection): Detector | null =>
  state === 'unresolved' ? null : detector

function objectionRow(objection: JudgedObjection, ids: ReadonlyMap<string, string>) {
  return {
    key: objection.key,
    name: objection.name,
    kind: objection.detector.kind,
    detector: shownDetector(objection),
    state: objection.state,
    defectKey: objection.defectKey,
    dismissed: objection.dismissed,
    alsoPassed: objection.alsoPassed,
    criterion: objection.criterion,
    issues: objection.issues.map((key) => ({ key, id: ids.get(key) ?? key })),
    runId: objection.runId,
    stageId: objection.stageId,
    firstAt: objection.reports[0]?.at ?? null,
    reports: objection.reports.length
  }
}
const issueIds = (issues: readonly IssueOutcome[]) =>
  new Map(issues.map(({ key, id }) => [key, id]))

function readReport(
  db: EvaluationsDb,
  input: Extract<VerificationInput, { view: 'verification' }>,
  canManage: boolean
) {
  const { from, to, definitionKey: revision, taskClass, risk, state, offset } = input
  const { runs, tracking, built } = loadVerification(
    db,
    input.projectKey,
    {
      from,
      to,
      definitionKey: revision ?? undefined,
      taskClass: taskClass ?? undefined,
      risk: risk ?? undefined
    },
    Date.now()
  )
  const revisions = new Map(runs.map((run) => [definitionKey(run), run]))
  const objections = (built?.attribution.objections ?? [])
    .filter((objection) => state === null || objection.state === state)
    .sort((a, b) => (b.reports[0]?.at ?? 0) - (a.reports[0]?.at ?? 0))
  const ids = issueIds(built?.issues ?? [])
  return {
    canManage,
    tracking,
    report: built?.report ?? null,
    revisions: [...revisions].slice(0, REVISION_LIMIT).map(([key, run]) => ({
      key,
      pipelineName: run.pipelineName,
      revision: run.definition.revision,
      digest: run.definition.digest
    })),
    objections: objections
      .slice(offset, offset + OBJECTION_PAGE)
      .map((objection) => objectionRow(objection, ids)),
    matching: objections.length,
    pageSize: OBJECTION_PAGE,
    offset
  }
}

function visitRow({ key, runId, stageId, at, detector, outcome, input }: Visit) {
  return { key, runId, stageId, at, detector, outcome, input }
}

function defectDetail(defect: ConfirmedDefect, ids: ReadonlyMap<string, string>) {
  return {
    key: defect.key,
    name: defect.name,
    firstAt: defect.firstAt,
    firstBy: defect.firstBy,
    detectors: defect.detectors,
    objections: defect.objections.map((objection) => objectionRow(objection, ids)),
    earlier: defect.earlier
      .slice(0, LOOK_LIMIT)
      .map(({ visit, reason }) => ({ ...visitRow(visit), reason })),
    earlierCount: defect.earlier.length
  }
}

/** The defects someone could mean when they say this is the same one. */
function otherDefects({ defects }: DefectAttribution, objection: JudgedObjection) {
  return defects
    .filter(
      (defect) =>
        defect.key !== objection.key &&
        defect.objections.some((item) => item.issues.some((key) => objection.issues.includes(key)))
    )
    .slice(0, DEFECT_LIMIT)
    .map(({ key, name }) => ({ key, name, sameName: name === objection.name }))
}

/** What the check printed, as far as the run history kept it. */
function checkOutput(objection: JudgedObjection, stages: readonly ProviderStage[]): FindingText {
  if (objection.detector.kind === 'review') {
    return { unavailable: 'no_finding' }
  }
  const last = objection.reports.at(-1)
  const member = z.tuple([z.string(), z.string()]).safeParse(JSON.parse(objection.member ?? 'null'))
  const check = stages
    .find(({ stageId }) => stageId === objection.stageId)
    ?.checks.find(
      ({ memberKey, at }) => memberKey === member.data?.[0] && Date.parse(at) === last?.at
    )
  return check?.diagnostic
    ? {
        title: null,
        expected: null,
        observed: check.diagnostic,
        reproduction: null,
        evidence: null
      }
    : { unavailable: 'no_output' }
}

async function readFinding(
  context: Context,
  project: string,
  detail: ArtifactPointer
): Promise<FindingText> {
  const client = createPipelineRunClient(context.requests, Date.now() + TEXT_WAIT_MS)
  try {
    const body = await client.artifactText(project, detail)
    if ('unavailable' in body) {
      return body
    }
    const parsed = findingText.safeParse(JSON.parse(body.text))
    return parsed.success ? parsed.data : { unavailable: 'unreadable' }
  } catch (error) {
    // The decision can still be made from the rest, so a missing text is said and not thrown.
    return { unavailable: error instanceof ProviderUnavailable ? error.problem : 'unreadable' }
  }
}

async function readObjection(
  context: Context,
  db: EvaluationsDb,
  { projectKey: project, recordKey }: Extract<VerificationInput, { view: 'objection' }>,
  canManage: boolean
) {
  const { built, statements, stagesOf } = loadVerification(
    db,
    project,
    { from: null, to: null },
    Date.now()
  )
  const objection = built?.attribution.objections.find(({ reports }) =>
    reports.some((report) => report.recordKey === recordKey)
  )
  if (!built || !objection) {
    return { canManage, objection: null }
  }
  const ids = issueIds(built.issues)
  const defect = built.attribution.defects.find(({ key }) => key === objection.defectKey)
  const about = new Set(
    [objection, ...(defect?.objections ?? [])].flatMap(({ reports }) =>
      reports.map((report) => report.recordKey)
    )
  )
  const history = statements.filter((said) => about.has(said.recordKey))
  const text =
    objection.detail === null
      ? objection.runId === null
        ? null
        : checkOutput(objection, stagesOf(objection.runId))
      : canManage
        ? await readFinding(context, project, objection.detail)
        : { unavailable: 'desktop_only' }
  return {
    canManage,
    objection: {
      ...objectionRow(objection, ids),
      evidence: objection.evidence,
      looks: objection.reports.slice(-LOOK_LIMIT).map(({ recordKey: key, at, visit }) => ({
        key,
        at,
        runId: visit?.runId ?? null,
        stageId: visit?.stageId ?? null,
        input: visit?.input ?? null
      }))
    },
    text,
    defect: defect ? defectDetail(defect, ids) : null,
    otherDefects: otherDefects(built.attribution, objection),
    statements: history.slice(-STATEMENTS_SHOWN)
  }
}

export function readVerification(
  context: Context,
  input: VerificationInput,
  withProjectDb: WithProjectDb
) {
  const canManage = context.invocation?.kind === 'desktop'
  return withProjectDb(input.projectKey, async (db) =>
    input.view === 'verification'
      ? readReport(db, input, canManage)
      : readObjection(context, db, input, canManage)
  )
}
