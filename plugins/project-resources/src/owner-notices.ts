import type { ResourceContext } from './approved-projects'
import { WORKSTREAMS } from './association'
import type { ResourceEntry } from './resource-entry'
import type { Stores } from './scoped-command'
import type { Health } from './source-health'

/** One check can find a whole folder gone. The rest are told after the next one. */
const MAX_NOTICES = 20
const ALL_NOTICES_MS = 4000
const MAX_WORKSTREAMS = 100

const TOLD_STATES = ['changed', 'missing', 'superseded', 'inaccessible']

export type OwnerNotice = {
  resourceId: string
  /** Names one change, so its owner records it once however often it is sent. */
  noticeId: string
  workstreamIds: string[]
  input: Record<string, unknown>
}

/** What the owners of linked work haven't been told yet, or null. */
export function noticeOf(
  { uses, health: checks }: Stores,
  { id, user, source, binding }: ResourceEntry,
  { state, reason, observedRevision }: Health
): OwnerNotice | null {
  const change =
    TOLD_STATES.includes(state) && reason !== 'remote' && reason !== 'provider_off'
      ? state
      : state === 'current' && binding.revision > 1
        ? 'relinked'
        : null
  if (!change) {
    return null
  }
  // The first check after a rename gives a reason that the next one no longer has.
  const noticeId =
    change === 'relinked'
      ? `${binding.revision}/relinked`
      : [binding.revision, change, reason ?? '', observedRevision ?? ''].join('/')
  if (checks.noticeOf(id) === noticeId) {
    return null
  }
  return {
    resourceId: id,
    noticeId,
    workstreamIds: uses.workstreams(id),
    input: {
      resource: { id, name: user.label ?? source.name },
      change,
      reason,
      bindingRevision: binding.revision,
      sourceRevision: binding.sourceRevision,
      observedRevision
    }
  }
}

/**
 * Tells Workstreams what changed and leaves it to decide what that means. Returns the notices it
 * took, so one it couldn't take is sent again after a later check.
 */
export async function tellOwners(
  { requests }: ResourceContext,
  projectKey: string,
  notices: OwnerNotice[]
): Promise<OwnerNotice[]> {
  const taken = notices.filter(({ workstreamIds }) => workstreamIds.length === 0)
  const deadline = Date.now() + ALL_NOTICES_MS
  const linked = notices.filter(({ workstreamIds }) => workstreamIds.length > 0)
  for (const notice of linked.slice(0, MAX_NOTICES)) {
    const { noticeId, workstreamIds, input } = notice
    for (let index = 0; index < workstreamIds.length; index += MAX_WORKSTREAMS) {
      const answer = await beforeDeadline(
        requests
          .send({
            pluginKey: WORKSTREAMS,
            projectKey,
            name: 'resources.changed',
            version: 1,
            input: {
              noticeId,
              workstreamIds: workstreamIds.slice(index, index + MAX_WORKSTREAMS),
              ...input
            }
          })
          .catch(() => null),
        deadline
      )
      if (!answer?.available) {
        return taken
      }
    }
    taken.push(notice)
  }
  return taken
}

async function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()))
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}
