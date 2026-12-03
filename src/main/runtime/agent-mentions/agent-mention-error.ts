import { LedgerError } from '../../../shared/ledger'
import type { AgentMentionErrorCode } from '../../../shared/agent-mention-types'

/** A refused `agentMention.*` call. A `LedgerError`, the one error the RPC dispatcher forwards
 *  with its own code instead of `runtime_error`. */
export class AgentMentionError extends LedgerError {
  constructor(code: AgentMentionErrorCode, message: string) {
    super(code, message)
    this.name = 'AgentMentionError'
  }
}
