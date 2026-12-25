import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import {
  missingLoopSettingCapability,
  type LoopSettingCapability
} from '../../shared/fork-loops/loop-config-capabilities'
import { RuntimeClientError } from '../runtime/types'

const MISSING_SETTING_TEXT: Record<LoopSettingCapability, string> = {
  [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support Adaptive loops. Update Quirky on the host, or retry without --objective.",
  [LOOPS_BUDGET_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support loop budgets. Update Quirky on the host, or retry without the budget flags.",
  [LOOPS_RUBRIC_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't judge a rubric. Update Quirky on the host, or retry without --rubric-file.",
  [LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support --flow-queries. Update Quirky on the host, or leave it out."
}

/** Refuses settings here that the host would reject or drop. */
export function assertLoopSettingsSupported(
  settings: Parameters<typeof missingLoopSettingCapability>[0],
  capabilities: readonly string[]
): void {
  const missing = missingLoopSettingCapability(settings, capabilities)
  if (missing) {
    throw new RuntimeClientError('incompatible_runtime', MISSING_SETTING_TEXT[missing])
  }
}
