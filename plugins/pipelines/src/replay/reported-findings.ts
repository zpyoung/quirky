import { z } from 'zod'
import { pipelineToken } from '../contracts/pipelines-exports-v1'
import { findingDetailSchema, type FindingDetail } from '../contracts/replay-records-v2'
import type { VerdictFinding } from '../engine/run-state'
import { sha256Hex } from '../store/pipelines-db'
import type { ArtifactStore } from './artifact-store'

const reported = findingDetailSchema.shape

/** A finding as a reviewer reports it: a short name, or its details under an ID of the reviewer's. */
export const reportedFindingSchema = z.union([
  z.string().min(1),
  z.strictObject({
    id: pipelineToken,
    title: reported.title.unwrap().optional(),
    expected: reported.expected.unwrap().optional(),
    observed: reported.observed.unwrap().optional(),
    reproduction: reported.reproduction.unwrap().optional(),
    evidence: reported.evidence.unwrap().optional(),
    criterion: pipelineToken.optional()
  })
])

export type ReportedFinding = z.infer<typeof reportedFindingSchema>

/** What the engine compares between rounds to see whether a fix made progress. */
export function findingName(finding: ReportedFinding): string {
  return typeof finding === 'string' ? finding : finding.id
}

/** The finding in full, for the agent that fixes it. */
export function findingText(finding: ReportedFinding): string {
  if (typeof finding === 'string') {
    return finding
  }
  const { id, criterion, title, ...details } = finding
  return [
    title ? `${id}: ${title}` : id,
    ...Object.entries({ ...details, requirement: criterion }).flatMap(([name, text]) =>
      text ? [`  ${name}: ${text}`] : []
    )
  ].join('\n')
}

/** Moves the reviewer's text into artifacts, so the saved verdict holds only IDs. */
export function storeFindings(
  artifacts: ArtifactStore,
  review: { projectKey: string; runId: string; key: string },
  reported: readonly ReportedFinding[]
): VerdictFinding[] {
  const byId = new Map<string, VerdictFinding>()
  for (const finding of reported) {
    // A name is the reviewer's own text, so only its digest may travel as an ID.
    const findingId =
      typeof finding === 'string' ? `name_${sha256Hex(finding).slice(0, 32)}` : finding.id
    if (byId.has(findingId) || byId.size === 500) {
      continue
    }
    const given: Exclude<ReportedFinding, string> =
      typeof finding === 'string' ? { id: findingId, title: finding.slice(0, 512) } : finding
    const detail = {
      title: given.title ?? null,
      expected: given.expected ?? null,
      observed: given.observed ?? null,
      reproduction: given.reproduction ?? null,
      evidence: given.evidence ?? null
    } satisfies FindingDetail
    byId.set(findingId, {
      findingId,
      criterion: given.criterion ?? null,
      detail: artifacts.put(
        {
          projectKey: review.projectKey,
          runId: review.runId,
          kind: 'finding',
          owner: `${review.key}:${findingId}:${sha256Hex(JSON.stringify(detail))}`,
          audience: 'audit'
        },
        detail
      )
    })
  }
  return [...byId.values()]
}
