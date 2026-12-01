import type { IssuesErrorCode } from './issue-types'

export class IssuesError extends Error {
  constructor(
    public readonly code: IssuesErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'IssuesError'
  }
}
