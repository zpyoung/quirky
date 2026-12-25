import type {
  ApprovedRequirement,
  ObjectiveRequirementsStatus,
  RequirementObjective
} from '@quirky/plugin-sdk'
import type { IndexContext } from '../refresh/index-context'

/** Host pages one question reads: 2 MB of requirement text, or 4,000 objectives. */
const MAX_PAGES = 40
/** Tries at reading one revision whole while the owner approves newer ones. */
const MAX_READS = 3

export type ApprovedScope = ObjectiveRequirementsStatus & {
  objectiveId: string
  /** False when the owner has approved a newer revision than this one. */
  current: boolean
  requirements: Omit<ApprovedRequirement, 'offset' | 'more'>[]
  /** False when there was more than one question reads. */
  complete: boolean
}

type Host = Pick<IndexContext, 'approvedRequirements'>

/** Every objective of the project, or null while Heimdall isn't running on this host. */
export async function listObjectives(
  { approvedRequirements }: Host,
  projectKey: string
): Promise<{ objectives: RequirementObjective[]; complete: boolean } | null> {
  const objectives: RequirementObjective[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await approvedRequirements.list({
      projectKey,
      ...(cursor === undefined ? {} : { cursor })
    })
    if (answer.state === 'unavailable') {
      return null
    }
    objectives.push(...answer.objectives)
    if (answer.cursor === null) {
      return { objectives, complete: true }
    }
    cursor = answer.cursor
  }
  return { objectives, complete: false }
}

/** What the owner approved, read live and never stored. Null while Heimdall isn't running here. */
export async function readApprovedScope(
  host: Host,
  projectKey: string,
  objectiveId: string,
  revision?: number
): Promise<ApprovedScope | null> {
  for (let left = MAX_READS; ; left -= 1) {
    const scope = await readScope(host, { projectKey, objectiveId, revision })
    // Pages of a revision that was replaced meanwhile still belong together, so the last try counts.
    if (scope === null || scope.current || revision !== undefined || left === 1) {
      return scope
    }
  }
}

async function readScope(
  { approvedRequirements }: Host,
  {
    projectKey,
    objectiveId,
    revision
  }: { projectKey: string; objectiveId: string; revision: number | undefined }
): Promise<ApprovedScope | null> {
  const requirements: ApprovedScope['requirements'] = []
  let cursor: string | null = null
  let cut = false
  for (let page = 1; ; page += 1) {
    const answer: Awaited<ReturnType<typeof approvedRequirements.read>> =
      await approvedRequirements.read({
        projectKey,
        objectiveId,
        ...(revision === undefined ? {} : { revision }),
        ...(cursor === null ? {} : { cursor })
      })
    if (answer.state === 'unavailable') {
      return null
    }
    for (const { offset, more, ...part } of answer.requirements) {
      const begun = offset > 0 ? requirements.pop() : undefined
      requirements.push(begun ? { ...begun, text: begun.text + part.text } : part)
      cut = more
    }
    cursor = answer.cursor
    if (cursor === null || page === MAX_PAGES) {
      const { status, unsupportedReason, sourceDigest, changePending, sourceChanged } = answer
      return {
        objectiveId,
        status,
        ...(unsupportedReason ? { unsupportedReason } : {}),
        revision: answer.revision,
        sourceDigest,
        changePending,
        sourceChanged,
        current: answer.current,
        // Half a text would read as other scenarios than the owner approved.
        requirements: cut ? requirements.slice(0, -1) : requirements,
        complete: cursor === null
      }
    }
  }
}

/** Why nothing can be linked to an objective yet. None of these means that something failed. */
export function approvalGap(scope: ApprovedScope | null): string | null {
  if (scope === null) {
    return 'requirements_unavailable'
  }
  const { status } = scope
  switch (status) {
    case 'approved':
      return null
    case 'not-tracked':
      return 'not_tracked'
    case 'awaiting-approval':
      return 'awaiting_approval'
    case 'unsupported':
    case 'unreadable':
      return status
  }
}

/** Whether the owner's approval is still the one an answer was made from. */
export async function isStillApproved(
  { approvedRequirements }: Host,
  projectKey: string,
  { objectiveId, revision }: Pick<ApprovedScope, 'objectiveId' | 'revision'>
): Promise<boolean> {
  const now = await approvedRequirements.read({ projectKey, objectiveId })
  return now.state === 'ok' && now.status === 'approved' && now.revision === revision
}
