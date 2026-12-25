import type { ReviewerArm, Spend, Tokens } from './review-plan'

export type ReviewRequest = {
  /** The same each time one review is asked for, so asking twice never starts two. */
  operationId: string
  arm: ReviewerArm
  repeat: number
  inputDigest: string
  brief: string
  /** Holds `repository`, and takes the report. */
  directory: string
  hostWorkspaceId: string | null
}
export type ReviewProgress =
  | { state: 'running' }
  | { state: 'ended'; durationMs: number }
  | { state: 'incomplete'; reason: string; durationMs: number | null }
/** What a review used. Null means that nobody reported it. */
export type ReviewUse = { spend: Spend; tokens: Tokens }

/** Whatever does the reviews. Only `start` may begin one, and only with what the request holds. */
export type Reviewer = {
  /** `refused` means that nothing started. With a `problem`, one did but can't be used. */
  start(
    request: ReviewRequest
  ): Promise<{ sessionId: string; problem: string | null } | { refused: string }>
  poll(
    sessionId: string,
    { directory, startedAt }: { directory: string; startedAt: number }
  ): Promise<ReviewProgress>
  /** Ends it for good, and says what it used. */
  stop(sessionId: string, operationId: string): Promise<ReviewUse>
}
