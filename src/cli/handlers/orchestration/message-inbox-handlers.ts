import type { CommandHandler } from '../../dispatch'
import { printResult } from '../../format'
import { getOptionalStringFlag, getPresentStringFlag, getRequiredStringFlag } from '../../flags'
import { getOptionalPositiveIntegerValueFlag } from './numeric-flags'
import {
  formatMessageReadOnlyTag,
  type OrchestrationMessageSummary as MessageSummary
} from '../../../shared/orchestration-check-output'
import { callOrchestrationMutation } from './mutation-request'
import { resolveOrchestrationTerminalHandle } from './terminal-identity'
import { compactOrchestrationText } from './compact-output'

export const ORCHESTRATION_INBOX_HANDLERS: Record<string, CommandHandler> = {
  'orchestration reply': async ({ flags, client, cwd, json }) => {
    const from = await resolveOrchestrationTerminalHandle(flags, cwd, client, 'from')
    const result = await callOrchestrationMutation<{
      message: { id: string }
      next?: string
      warnings?: { message: string }[]
    }>(client, flags, 'orchestration.reply', {
      id: getRequiredStringFlag(flags, 'id'),
      body: getRequiredStringFlag(flags, 'body'),
      run: getPresentStringFlag(flags, 'run'),
      from
    })
    printResult(result, json, (value) =>
      [
        `Replied ${value.message.id}`,
        ...(value.warnings ?? []).map((warning) => `Warning: ${warning.message}`),
        value.next
      ]
        .filter(Boolean)
        .join('\n')
    )
  },

  'orchestration inbox': async ({ flags, client, json }) => {
    const full = flags.has('full')
    const result = await client.call<{
      messages: MessageSummary[]
      count: number
    }>('orchestration.inbox', {
      limit: getOptionalPositiveIntegerValueFlag(flags, 'limit'),
      terminal: getOptionalStringFlag(flags, 'terminal')
    })
    const shown = full
      ? result
      : {
          ...result,
          result: {
            ...result.result,
            messages: result.result.messages.map(
              ({ id, from_handle, to_handle, subject, type, run_id, delivery_contract, read }) => ({
                id,
                from_handle,
                to_handle,
                subject: compactOrchestrationText(subject ?? ''),
                type,
                run_id,
                delivery_contract,
                read
              })
            )
          }
        }
    printResult(shown, json, (value) => {
      if (value.count === 0) {
        return 'No messages.'
      }
      // Why: default output omits body/payload for at-a-glance sweeps; --full prints them for auditing.
      return value.messages
        .map((message) => {
          const head = `${message.id}${formatMessageReadOnlyTag(message)} ${message.from_handle} -> ${message.to_handle ?? '?'}: "${message.subject}"`
          if (!full) {
            return head
          }
          const parts = [head]
          if ('body' in message && typeof message.body === 'string' && message.body.length > 0) {
            parts.push(message.body)
          }
          if ('payload' in message && typeof message.payload === 'string' && message.payload) {
            parts.push(`[payload] ${message.payload}`)
          }
          return parts.join('\n')
        })
        .join(full ? '\n\n' : '\n')
    })
  }
}
