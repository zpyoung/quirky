import { z } from 'zod'
import type { AvatarCheckFacts } from '../../shared/avatar/avatar-types'

const ABSENT_REVIEW = z.looseObject({
  review: z.null(),
  reason: z.string()
})

const WORKTREE_SHOW = z.looseObject({
  worktree: z.looseObject({
    displayName: z.string().optional(),
    branch: z.string().optional(),
    removing: z.literal(true).optional(),
    removalError: z.unknown().optional(),
    isArchived: z.boolean().optional(),
    prunable: z.unknown().optional(),
    locked: z.unknown().optional(),
    workspaceStatus: z.string().optional()
  })
})

const WORKSTREAM_GET = z.looseObject({
  workstream: z.looseObject({
    name: z.string(),
    archivedAt: z.string().nullable(),
    orchestrator: z.looseObject({ state: z.string() })
  }),
  liveWorkerCount: z.number()
})

const LOOP_GET = z.looseObject({
  name: z.string(),
  state: z.string(),
  pauseReason: z.string().optional(),
  iterationsCompleted: z.number()
})

const HEIMDALL_DETAIL = z.looseObject({
  watcher: z.looseObject({
    entry: z.looseObject({
      name: z.string(),
      status: z.looseObject({ state: z.string() })
    }),
    contact: z.string()
  })
})

const REVIEW_SHOW = z.looseObject({
  review: z.looseObject({
    reviewNumber: z.number(),
    lifecycle: z.string(),
    draft: z.boolean()
  })
})

const REVIEW_FOR_BRANCH = z.looseObject({ number: z.number(), state: z.string() })

const REVIEW_CHECKS = z.looseObject({
  headSha: z.string(),
  checks: z.array(z.looseObject({ required: z.boolean(), state: z.string() })),
  checksComplete: z.boolean()
})

const AVATAR_RULES = z.looseObject({
  visible: z.array(z.looseObject({ inForce: z.boolean() }))
})

const REVIEW_FAILURES = z.looseObject({
  headSha: z.string(),
  jobs: z.array(z.looseObject({ name: z.string() }))
})

const NEEDS_YOU_LIST = z.looseObject({
  items: z.array(z.looseObject({ state: z.string() }))
})

function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false && value !== ''
}

function noReview(reason: string): AvatarCheckFacts {
  return { label: 'No review', state: 'none', detail: reason }
}

function worktreeFacts(result: unknown): AvatarCheckFacts | null {
  const parsed = WORKTREE_SHOW.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const worktree = parsed.data.worktree
  const label = present(worktree.displayName) ? worktree.displayName : worktree.branch
  if (label === undefined) {
    return null
  }
  const state =
    worktree.removing === true
      ? 'removing'
      : present(worktree.removalError)
        ? 'removal-failed'
        : worktree.isArchived === true
          ? 'archived'
          : present(worktree.prunable)
            ? 'prunable'
            : present(worktree.locked)
              ? 'locked'
              : 'active'
  return {
    label,
    state,
    ...(worktree.workspaceStatus === undefined ? {} : { detail: worktree.workspaceStatus })
  }
}

function workstreamFacts(result: unknown): AvatarCheckFacts | null {
  const parsed = WORKSTREAM_GET.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const { workstream, liveWorkerCount } = parsed.data
  return {
    label: workstream.name,
    state: workstream.archivedAt ? 'closed' : workstream.orchestrator.state,
    detail: `${liveWorkerCount} workers`
  }
}

function loopFacts(result: unknown): AvatarCheckFacts | null {
  const parsed = LOOP_GET.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const loop = parsed.data
  const iterations = `${loop.iterationsCompleted} iterations`
  return {
    label: loop.name,
    state: loop.state,
    detail: loop.pauseReason === undefined ? iterations : `${loop.pauseReason} · ${iterations}`
  }
}

function watcherFacts(result: unknown): AvatarCheckFacts | null {
  const parsed = HEIMDALL_DETAIL.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const { entry, contact } = parsed.data.watcher
  // a watcher whose host can't be reached reports a stale state, so it never reads as healthy
  return {
    label: entry.name,
    state: contact === 'live' ? entry.status.state : 'unverifiable',
    detail: contact
  }
}

function reviewShowFacts(result: unknown): AvatarCheckFacts | null {
  const absent = ABSENT_REVIEW.safeParse(result)
  if (absent.success) {
    return noReview(absent.data.reason)
  }
  const parsed = REVIEW_SHOW.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const { reviewNumber, lifecycle, draft } = parsed.data.review
  return {
    label: `PR #${reviewNumber}`,
    state: lifecycle === 'open' && draft ? 'draft' : lifecycle
  }
}

function reviewForBranchFacts(result: unknown): AvatarCheckFacts | null {
  if (result === null) {
    return noReview('no-review')
  }
  const parsed = REVIEW_FOR_BRANCH.safeParse(result)
  return parsed.success ? { label: `PR #${parsed.data.number}`, state: parsed.data.state } : null
}

const RED_CHECK_STATES: ReadonlySet<string> = new Set(['failed', 'cancelled'])
const PASSING_CHECK_STATES: ReadonlySet<string> = new Set(['passed', 'skipped'])

function reviewChecksFacts(result: unknown): AvatarCheckFacts | null {
  const absent = ABSENT_REVIEW.safeParse(result)
  if (absent.success) {
    return noReview(absent.data.reason)
  }
  const parsed = REVIEW_CHECKS.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const required = parsed.data.checks.filter((check) => check.required)
  const counts = new Map<string, number>()
  for (const check of required) {
    counts.set(check.state, (counts.get(check.state) ?? 0) + 1)
  }
  // a cancelled required check blocks like a failure, and an unknown one is still undecided
  const state = required.some((check) => RED_CHECK_STATES.has(check.state))
    ? 'red'
    : required.some((check) => !PASSING_CHECK_STATES.has(check.state))
      ? 'pending'
      : !parsed.data.checksComplete
        ? 'unknown'
        : 'green'
  const detail =
    counts.size === 0
      ? 'no required checks'
      : [...counts].map(([checkState, count]) => `${count} ${checkState}`).join(', ')
  return { label: `Checks on ${parsed.data.headSha.slice(0, 7)}`, state, detail }
}

function reviewFailuresFacts(result: unknown): AvatarCheckFacts | null {
  const absent = ABSENT_REVIEW.safeParse(result)
  if (absent.success) {
    return noReview(absent.data.reason)
  }
  const parsed = REVIEW_FAILURES.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const [first] = parsed.data.jobs
  return {
    label: 'CI failures',
    state: first === undefined ? 'none' : `${parsed.data.jobs.length} failed jobs`,
    ...(first === undefined ? {} : { detail: first.name })
  }
}

function rulesFacts(result: unknown): AvatarCheckFacts | null {
  const parsed = AVATAR_RULES.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const inForce = parsed.data.visible.filter((rule) => rule.inForce).length
  const proposed = parsed.data.visible.length - inForce
  return {
    label: 'Rules',
    state: `${inForce} in force`,
    ...(proposed === 0 ? {} : { detail: `${proposed} proposed` })
  }
}

function needsYouFacts(result: unknown): AvatarCheckFacts | null {
  const parsed = NEEDS_YOU_LIST.safeParse(result)
  if (!parsed.success) {
    return null
  }
  const counts: { state: string; count: number }[] = []
  for (const item of parsed.data.items) {
    const part = counts.find((candidate) => candidate.state === item.state)
    if (part === undefined) {
      counts.push({ state: item.state, count: 1 })
    } else {
      part.count += 1
    }
  }
  return {
    label: 'Needs you',
    state: `${parsed.data.items.length} open`,
    ...(counts.length === 0
      ? {}
      : { detail: counts.map((part) => `${part.count} ${part.state}`).join(', ') })
  }
}

const FACTS_BY_VERB: Record<string, (result: unknown) => AvatarCheckFacts | null> = {
  'worktree.show': worktreeFacts,
  'workstream.get': workstreamFacts,
  'loops:get': loopFacts,
  'heimdall:detail': watcherFacts,
  'hostedReview.forBranch': reviewForBranchFacts,
  'hostedReview.show': reviewShowFacts,
  'hostedReview.checks': reviewChecksFacts,
  'hostedReview.failures': reviewFailuresFacts,
  'avatar.rules': rulesFacts,
  'needsYou.list': needsYouFacts
}

/**
 * The facts Quirky itself takes from a checkable read's result, never from the avatar's words.
 * Null when the verb has no mapping or the result lacks a field the mapping needs, so no check is
 * stored.
 */
export function avatarCheckFacts(verb: string, result: unknown): AvatarCheckFacts | null {
  return FACTS_BY_VERB[verb]?.(result) ?? null
}
