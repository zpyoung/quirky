import {
  LoopBudgetConfigSchema,
  LoopRequiredLimitSchema,
  type LoopBudgetConfig,
  type LoopRequiredLimit
} from '../../shared/fork-loops/loop-budget-config'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalNumberFlag,
  getOptionalPositiveIntegerFlag,
  getRepeatedStringFlag
} from '../flags'
import { RuntimeClientError } from '../runtime/types'

type Flags = Map<string, string | boolean>

const BUDGET_VALUE_FLAGS = [
  'require-limit',
  'max-resets',
  'max-concurrency',
  'reserve-cost',
  'reserve-minutes'
]

/** `no-budget` is a switch, and `require-limit` may be repeated. */
export const LOOP_BUDGET_FLAGS: string[] = [...BUDGET_VALUE_FLAGS, 'no-budget']

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function readRequiredLimits(flags: Flags): LoopRequiredLimit[] {
  const limits = getRepeatedStringFlag(flags, 'require-limit').map((value) => {
    const parsed = LoopRequiredLimitSchema.safeParse(value)
    if (!parsed.success) {
      throw invalid(`--require-limit must be one of: ${LoopRequiredLimitSchema.options.join(', ')}`)
    }
    return parsed.data
  })
  return [...new Set(limits)]
}

function positive(flags: Flags, name: string): number | undefined {
  const value = getOptionalNumberFlag(flags, name)
  if (value !== undefined && value <= 0) {
    throw invalid(`--${name} must be greater than 0`)
  }
  return value
}

/** The budget to set, null to remove it, or undefined when no budget flag was passed. */
export function readBudgetOptions(
  flags: Flags,
  current: LoopBudgetConfig | undefined
): LoopBudgetConfig | null | undefined {
  const removes = flags.get('no-budget')
  if (removes !== undefined && removes !== true) {
    throw invalid('--no-budget is a switch and takes no value')
  }
  const passed = BUDGET_VALUE_FLAGS.filter((name) => flags.has(name))
  if (removes) {
    if (passed.length > 0) {
      throw invalid(`--no-budget cannot be combined with --${passed[0]}`)
    }
    return null
  }
  if (passed.length === 0) {
    return undefined
  }
  const required = readRequiredLimits(flags)
  const maxResets = getOptionalNonNegativeIntegerFlag(flags, 'max-resets')
  const maxConcurrency = getOptionalPositiveIntegerFlag(flags, 'max-concurrency')
  const costUsd = positive(flags, 'reserve-cost')
  const activeMinutes = positive(flags, 'reserve-minutes')
  const finalChecks = {
    ...current?.finalChecks,
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(activeMinutes === undefined ? {} : { activeMinutes })
  }
  return LoopBudgetConfigSchema.parse({
    ...current,
    ...(required.length === 0 ? {} : { required }),
    ...(maxResets === undefined ? {} : { maxResets }),
    ...(maxConcurrency === undefined ? {} : { maxConcurrency }),
    ...(Object.keys(finalChecks).length === 0 ? {} : { finalChecks })
  })
}
