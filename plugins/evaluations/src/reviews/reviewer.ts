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
  limits: { activeMs: number; costMicros: number | null }
}
export type ReviewStart =
  /** With a `problem`, a reviewer started but can't be used. `startedAt` is null if nobody knows. */
  | { sessionId: string; problem: string | null; startedAt: number | null }
  /** Nothing started, unless an earlier request did. */
  | { refused: string }
  /** It may have started. Ask again later in exactly the same way. */
  | { isUnknown: true }
export type ReviewProgress =
  | { state: 'running' }
  /** It left a report. A null duration was in time, but nobody knows how long it was. */
  | { state: 'ended'; durationMs: number | null }
  | { state: 'incomplete'; reason: string; durationMs: number | null }
/** What a review used. Null means that nobody reported it. */
export type ReviewUse = { spend: Spend; tokens: Tokens }

/** Whatever does the reviews. Only `start` may begin one, and only with what the request holds. */
export type Reviewer = {
  start(request: ReviewRequest): Promise<ReviewStart>
  poll(
    sessionId: string,
    look: {
      /** What it was started with. */
      operationId: string
      arm: ReviewerArm
      /** Null once the folder is gone. */
      directory: string | null
      /** Nothing more is waited for after this. */
      isLastLook: boolean
    }
  ): Promise<ReviewProgress>
  /** Ends it for good, and says what it used. */
  stop(sessionId: string, operationId: string): Promise<ReviewUse>
}
