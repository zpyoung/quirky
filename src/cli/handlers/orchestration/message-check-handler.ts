import type { CommandHandler } from '../../dispatch'
import { printResult } from '../../format'
import { getOptionalStringFlag } from '../../flags'
import { RuntimeClientError } from '../../runtime-client'
import type { RuntimeRpcSuccess } from '../../runtime-client'
import {
  formatOrchestrationCheckText,
  prepareOrchestrationCheckOutput,
  type OrchestrationCheckOutput
} from '../../../shared/orchestration-check-output'
import { ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY } from '../../../shared/orchestration-runtime-capabilities'
import type { RuntimeStatus } from '../../../shared/runtime-types'
import { startCheckKeepalive } from './check-keepalive'
import { callOrchestrationMutation } from './mutation-request'
import { getOptionalPositiveIntegerValueFlag } from './numeric-flags'
import { flushOrchestrationStdout, resolveCompatibilityCliCommand } from './runtime-compatibility'
import { orchestrationCallerLabel, resolveOrchestrationTerminalHandle } from './terminal-identity'

type CheckResult = OrchestrationCheckOutput & { runId?: string }

export const ORCHESTRATION_CHECK_HANDLER: Record<string, CommandHandler> = {
  'orchestration check': async ({ flags, client, cwd, json }) => {
    const wait = flags.has('wait')
    const peek = flags.has('peek')
    const ack = getOptionalStringFlag(flags, 'ack')
    const acknowledgeOnly = !!ack && !wait && !peek && !flags.has('unread') && !flags.has('all')
    // Why: older runtimes strip unknown peek and run --unread --peek as destructive mark-read.
    if ([flags.has('unread'), peek, flags.has('all')].filter(Boolean).length > 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Choose at most one message read mode: --unread, --peek, or --all.'
      )
    }
    const timeoutMs = getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms')
    const explicitTerminal = getOptionalStringFlag(flags, 'terminal')
    const terminal = await resolveOrchestrationTerminalHandle(flags, cwd, client, 'terminal')
    // Why: a session names itself by its id alone; a pane key it inherited is not its identity.
    const paneKey =
      explicitTerminal || terminal === undefined ? undefined : process.env.QUIRKY_PANE_KEY
    const mailbox = {
      terminal,
      terminalPaneKey: paneKey || undefined,
      compatibilityCliCommand: resolveCompatibilityCliCommand(),
      run: getOptionalStringFlag(flags, 'run')
    }
    const callerLabel = orchestrationCallerLabel(terminal)
    const stopKeepalive = wait ? startCheckKeepalive(timeoutMs) : null
    let result: Awaited<ReturnType<typeof client.call<CheckResult>>>
    try {
      result = await callOrchestrationMutation<CheckResult>(client, flags, 'orchestration.check', {
        ...mailbox,
        // Old runtimes strip ackOnly; peek/unread:false still prevents them from taking new mail.
        unread: flags.has('unread') ? true : peek || acknowledgeOnly ? false : undefined,
        peek: peek || acknowledgeOnly ? true : undefined,
        all: flags.has('all') ? true : undefined,
        ...(ack ? { ackOnly: acknowledgeOnly } : {}),
        types: getOptionalStringFlag(flags, 'types'),
        format: flags.has('format') ? true : undefined,
        inject: flags.has('inject') ? true : undefined,
        ack,
        wait: wait ? true : undefined,
        timeoutMs
      })
    } finally {
      stopKeepalive?.()
    }
    if (peek) {
      result = filterLegacyPeekResult(result, wait)
    }
    if (acknowledgeOnly && result.result.acknowledged === ack) {
      // An older host may include the (unconsumed) peek rows in its acknowledgment.
      result = {
        ...result,
        result: { ...result.result, count: 0, messages: [], formatted: undefined }
      }
    }
    result = {
      ...result,
      result: prepareOrchestrationCheckOutput(result.result, callerLabel, flags.has('format'))
    }
    const deliveryId = result.result.deliveryId
    let legacyDeliveryAck: string | undefined
    if (
      deliveryId &&
      !result.result.deliveryAcknowledged &&
      result.result.count > 0 &&
      !peek &&
      !flags.has('all') &&
      !acknowledgeOnly
    ) {
      const status = await client.call<RuntimeStatus>('status.get').catch(() => undefined)
      if (
        status &&
        !status.result.capabilities?.includes(
          ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY
        )
      ) {
        legacyDeliveryAck = deliveryId
      }
    }
    printResult(result, json, (value) => {
      const text = formatOrchestrationCheckText(value, callerLabel, legacyDeliveryAck !== undefined)
      return value.next ? `${text}\n${value.next}` : text
    })
    if (legacyDeliveryAck) {
      await flushOrchestrationStdout()
      // Preserve old Peek's unread:false encoding and never consume a second batch.
      const confirmed = await client.call<CheckResult>('orchestration.check', {
        ...mailbox,
        ack: legacyDeliveryAck,
        ackOnly: true,
        peek: true,
        unread: false
      })
      if (confirmed.result.acknowledged !== legacyDeliveryAck) {
        throw new RuntimeClientError(
          'stale_delivery',
          `The runtime did not confirm acknowledgment of ${legacyDeliveryAck}. The batch may replay.`
        )
      }
    }
    const compatibilityAck = result.result.legacyCompatibility?.ackMessageIds
    if (compatibilityAck && compatibilityAck.length > 0) {
      await flushOrchestrationStdout()
      await client.call('orchestration.check', {
        terminal,
        compatibilityAck: JSON.stringify({
          messageIds: compatibilityAck,
          types: getOptionalStringFlag(flags, 'types')
            ?.split(',')
            .map((type) => type.trim())
            .filter(Boolean)
        })
      })
    }
  }
}

function filterLegacyPeekResult(
  result: RuntimeRpcSuccess<CheckResult>,
  wait: boolean
): RuntimeRpcSuccess<CheckResult> {
  const rawRowCount = result.result.messages.length
  const unreadOnly = result.result.messages.filter((message) => message.read !== 1)
  const removedReadRows = unreadOnly.length !== rawRowCount
  // Why: read rows prove a pre-peek runtime cannot honor wait, so fail instead of returning early.
  if (wait && removedReadRows && unreadOnly.length === 0) {
    throw new RuntimeClientError(
      'peek_wait_unsupported',
      'The connected runtime does not support --peek with --wait; upgrade the runtime or use --wait without --peek.'
    )
  }
  if (removedReadRows && rawRowCount >= 100) {
    console.error(
      'Warning: this runtime returned only its newest 100 messages for --peek; older unread messages may be missing. Upgrade the runtime for exact peek results.'
    )
  }
  return {
    ...result,
    result: {
      ...result.result,
      // Why: a pre-peek runtime formats all rows, which no longer matches the filtered set.
      ...(removedReadRows ? { formatted: undefined } : {}),
      messages: unreadOnly,
      count: unreadOnly.length
    }
  }
}
