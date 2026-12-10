import type { McpServerTypedFailureCode } from './mcp-servers'

/** A refusal the RPC answers with its own code and the host's English message. */
export class McpServersError extends Error {
  constructor(
    readonly code: McpServerTypedFailureCode,
    message: string
  ) {
    super(message)
    this.name = 'McpServersError'
  }
}
