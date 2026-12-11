import { z } from 'zod'

export const botReviewSourceSchema = z.object({
  repoId: z.string().min(1),
  remoteRevision: z.string().regex(/^[a-f0-9]{64}$/)
})
export type BotReviewSource = z.infer<typeof botReviewSourceSchema>

export type BotReviewRepository = BotReviewSource & { label: string; remote: string }

export function isSameBotReviewSource(
  left: BotReviewSource | null | undefined,
  right: BotReviewSource | null | undefined
): boolean {
  return (
    left != null &&
    right != null &&
    left.repoId === right.repoId &&
    left.remoteRevision === right.remoteRevision
  )
}

const headSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)
const reviewState = z.enum(['draft', 'open', 'closed', 'merged'])
const resolvedChecks = z.enum(['red', 'green'])
export const botReviewSnapshotSchema = z.object({
  state: reviewState,
  head: headSchema.nullable(),
  checksSeen: z.array(resolvedChecks).max(2),
  conflict: z.boolean().nullable(),
  changesRequested: z.boolean().nullable()
})
export type BotReviewSnapshot = z.infer<typeof botReviewSnapshotSchema>
export type BotReviewObservation = Omit<BotReviewSnapshot, 'checksSeen'> & {
  checks: z.infer<typeof resolvedChecks> | null
}
export type BotReviewEvent =
  | 'opened'
  | 'reopened'
  | 'closed'
  | 'merged'
  | 'left-draft'
  | 'became-draft'
  | 'conflict'
  | 'changes-requested'
  | 'checks-red'
  | 'checks-green'

export function isTerminalReview(state: BotReviewSnapshot['state']): state is 'closed' | 'merged' {
  return state === 'closed' || state === 'merged'
}

export function observeBotReview(
  previous: BotReviewSnapshot | undefined,
  observation: BotReviewObservation
): { snapshot: BotReviewSnapshot; events: BotReviewEvent[] } {
  const { state } = observation
  const head = observation.head ?? previous?.head ?? null
  const checksSeen = previous && head === previous.head ? previous.checksSeen : []
  const snapshot: BotReviewSnapshot = {
    state,
    head,
    checksSeen,
    conflict: observation.conflict ?? previous?.conflict ?? null,
    changesRequested: observation.changesRequested ?? previous?.changesRequested ?? null
  }
  if (isTerminalReview(state)) {
    return { snapshot, events: previous && previous.state !== state ? [state] : [] }
  }
  const events: BotReviewEvent[] = []
  if (previous === undefined) {
    events.push('opened')
  } else if (isTerminalReview(previous.state)) {
    events.push('reopened')
  } else if (state !== previous.state) {
    events.push(state === 'draft' ? 'became-draft' : 'left-draft')
  }
  if (snapshot.conflict === true && previous?.conflict !== true) {
    events.push('conflict')
  }
  if (snapshot.changesRequested === true && previous?.changesRequested !== true) {
    events.push('changes-requested')
  }
  const { checks } = observation
  if (observation.head !== null && checks !== null && !checksSeen.includes(checks)) {
    events.push(checks === 'red' ? 'checks-red' : 'checks-green')
    snapshot.checksSeen = [...checksSeen, checks]
  }
  return { snapshot, events }
}
