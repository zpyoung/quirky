// Work assigned to a bot through a reviewed proposal. This port is the seam durable assignments
// build on: one stable assignment id, opened at most once however often an apply is resumed, and
// one durable record behind it. It imports nothing at runtime so other work can depend on it.

export type MercuryAssignmentInput = {
  /** Stable: chosen when the proposal is planned, so a resumed apply names the same one. */
  assignmentId: string
  botId: string
  title: string
  workstreamId: string | null
  parentAssignmentId: string | null
  acceptance: string[]
}

export type MercuryAssignmentRecord = MercuryAssignmentInput & {
  itemId: string
  state: 'open' | 'done' | 'canceled'
  createdAt: number
}

export type MercuryAssignmentPort = {
  /**
   * Opens the assignment, or returns the one already opened under this id and opens nothing.
   * Throws `MercuryAssignmentConflict` when that id already names different content.
   */
  open(input: MercuryAssignmentInput): MercuryAssignmentRecord
  get(assignmentId: string): MercuryAssignmentRecord | null
  /** Cancels the assignment's work; false when it was already closed or never opened. */
  cancel(assignmentId: string): Promise<boolean>
}

/** A stable assignment id reused for different content: refused, never merged or duplicated. */
export class MercuryAssignmentConflict extends Error {
  constructor(readonly assignmentId: string) {
    super(`Assignment ${assignmentId} already exists with different content.`)
  }
}
