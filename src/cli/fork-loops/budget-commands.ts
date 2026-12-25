import {
  ADAPTIVE_LOOP_CHANNELS,
  type LoopAcceptUnmeasuredParams
} from '../../shared/fork-loops/adaptive-loop-api'
import {
  LOOP_ATTEMPT_REPORT_LIMIT,
  type LoopAttemptReport
} from '../../shared/fork-loops/loop-attempt-report'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import type { LoopBudgetReport } from '../../shared/fork-loops/loop-budget-report'
import {
  LOOPS_ATTEMPTS_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { GLOBAL_FLAGS, type CommandSpec } from '../args'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalNumberFlag,
  getOptionalPositiveIntegerFlag,
  getRequiredStringFlag
} from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { formatLoopChange } from './format'
import { formatLoopAttempts, formatLoopBudgetReport } from './budget-format'

async function requireCapability(
  context: HandlerContext,
  capability: string,
  feature: string
): Promise<void> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `The running Quirky runtime does not support ${feature}. Update or restart Quirky and try again.`
    )
  }
}

function optionalAmount(context: HandlerContext, name: string): number | undefined {
  const value = getOptionalNumberFlag(context.flags, name)
  if (value !== undefined && value < 0) {
    throw new RuntimeClientError('invalid_argument', `--${name} must not be negative`)
  }
  return value
}

export const LOOP_BUDGET_HANDLERS: Record<string, CommandHandler> = {
  'loop budget': async (context) => {
    await requireCapability(context, LOOPS_BUDGET_RUNTIME_CAPABILITY, 'loop budgets')
    const response = await context.client.call<LoopBudgetReport>(ADAPTIVE_LOOP_CHANNELS.budget, {
      loopId: getRequiredStringFlag(context.flags, 'loop-id')
    })
    printResult(response, context.json, formatLoopBudgetReport)
  },
  'loop accept-usage': async (context) => {
    await requireCapability(context, LOOPS_BUDGET_RUNTIME_CAPABILITY, 'loop budgets')
    const assumedCostUsd = optionalAmount(context, 'assume-cost')
    const assumedActiveMinutes = optionalAmount(context, 'assume-minutes')
    const params: LoopAcceptUnmeasuredParams = {
      loopId: getRequiredStringFlag(context.flags, 'loop-id'),
      operationId: getRequiredStringFlag(context.flags, 'operation'),
      ...(assumedCostUsd === undefined ? {} : { assumedCostUsd }),
      ...(assumedActiveMinutes === undefined ? {} : { assumedActiveMinutes })
    }
    const response = await context.client.call<LoopSnapshot>(
      ADAPTIVE_LOOP_CHANNELS.acceptUnmeasured,
      params
    )
    printResult(response, context.json, (loop) =>
      formatLoopChange('Accepted unmeasured usage for', loop)
    )
  },
  'loop attempts': async (context) => {
    await requireCapability(context, LOOPS_ATTEMPTS_RUNTIME_CAPABILITY, 'loop attempt history')
    const limit = getOptionalPositiveIntegerFlag(context.flags, 'limit')
    if (limit !== undefined && limit > LOOP_ATTEMPT_REPORT_LIMIT) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--limit must be at most ${LOOP_ATTEMPT_REPORT_LIMIT}`
      )
    }
    const loopId = getRequiredStringFlag(context.flags, 'loop-id')
    const response = await context.client.call<LoopAttemptReport>(ADAPTIVE_LOOP_CHANNELS.attempts, {
      loopId,
      ...(limit === undefined ? {} : { limit })
    })
    const loop =
      context.json || response.result.attempts.length === 0
        ? undefined
        : (await context.client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result
    printResult(response, context.json, (report) => formatLoopAttempts(report, loop))
  }
}

const EXAMPLE_LOOP = 'loop_01J000000000000000000000'

export const LOOP_BUDGET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['loop', 'budget'],
    summary: 'Show what an adaptive loop has spent, holds and has left',
    usage: 'quirky loop budget <loopId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id'],
    positionalArgs: ['loop-id'],
    notes: [
      'Costs are estimates. Usage nobody could measure is shown as unknown, never as zero.',
      'The operation ids listed here are what `quirky loop accept-usage` takes.'
    ],
    examples: [`quirky loop budget ${EXAMPLE_LOOP}`]
  },
  {
    path: ['loop', 'accept-usage'],
    summary: 'Let an adaptive loop continue after usage that could not be measured',
    usage:
      'quirky loop accept-usage <loopId> --operation <operationId> [--assume-cost <usd>] [--assume-minutes <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'operation', 'assume-cost', 'assume-minutes'],
    positionalArgs: ['loop-id'],
    notes: [
      'A loop with a cost cap needs --assume-cost, and one with a time cap needs --assume-minutes. The amount counts against the cap; it never raises it.',
      "A later real reading replaces the amount you entered. The loop's own agent cannot use this command."
    ],
    examples: [
      `quirky loop accept-usage ${EXAMPLE_LOOP} --operation loop:${EXAMPLE_LOOP}:i3:a0:worker:r0 --assume-cost 0.40`
    ]
  },
  {
    path: ['loop', 'attempts'],
    summary: 'Show what each attempt of an adaptive loop tried and what the host verified',
    usage: 'quirky loop attempts <loopId> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'limit'],
    positionalArgs: ['loop-id'],
    notes: [
      'What the agent says it tried is kept apart from what the host measured.',
      'Signs such as stagnation are advice. The loop never acts on them by itself.'
    ],
    examples: [`quirky loop attempts ${EXAMPLE_LOOP} --limit 20`]
  }
]
