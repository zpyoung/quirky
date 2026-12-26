import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY,
  LOOPS_HANDOFF_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_REFEREE_RUNTIME_CAPABILITY,
  LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_ASSESSOR_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import {
  missingLoopSettingCapability,
  type LoopSettingCapability,
  type LoopSettingsByCapability
} from '../../shared/fork-loops/loop-config-capabilities'
import { RuntimeClientError } from '../runtime/types'

const MISSING_SETTING_TEXT: Record<LoopSettingCapability, string> = {
  [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support Adaptive loops. Update Quirky on the host, or retry without --objective.",
  [LOOPS_BUDGET_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support loop budgets. Update Quirky on the host, or retry without the budget flags.",
  [LOOPS_RUBRIC_ASSESSOR_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't take a separate rubric judge. Update Quirky on the host, or retry without --rubric-assessor.",
  [LOOPS_RUBRIC_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't judge a rubric. Update Quirky on the host, or retry without --rubric-file.",
  [LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't judge screenshots. Update Quirky on the host, or remove the screenshot artifacts from the rubric.",
  [LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't keep loop checkpoints. Update Quirky on the host, or retry without --recovery, --tradeoffs-file and --keep-output.",
  [LOOPS_TRADEOFFS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't compare results on several numbers. Update Quirky on the host, or retry without --tradeoffs-file.",
  [LOOPS_HANDOFF_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support loop handoff policies. Update Quirky on the host, or retry without the --handoff flags.",
  [LOOPS_REFEREE_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support progress advice for loops. Update Quirky on the host, or retry without --referee.",
  [LOOPS_AGENTS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't change a loop's approach or run a critic. Update Quirky on the host, or retry without --exploration and --agents-file.",
  [LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't hand a loop to another agent. Update Quirky on the host, or retry without other agents in --exploration and --agents-file.",
  [LOOPS_RACES_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't race approaches. Update Quirky on the host, or retry without --race.",
  [LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY]:
    "The running Quirky runtime doesn't support --flow-queries. Update Quirky on the host, or leave it out.",
  [LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't ask before a fresh session. Update Quirky on the host, or retry without --ask-before-reset."
}

/** Refuses settings that the host would reject or drop. */
export function requireLoopSettingSupport(
  settings: LoopSettingsByCapability,
  capabilities: readonly string[]
): void {
  const missing = missingLoopSettingCapability(settings, capabilities)
  if (missing) {
    throw new RuntimeClientError('incompatible_runtime', MISSING_SETTING_TEXT[missing])
  }
}
