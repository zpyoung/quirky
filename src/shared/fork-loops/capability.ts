export const LOOPS_RUNTIME_CAPABILITY = 'loops.v1' as const
/** The host decides loops with `config.adaptive`; older hosts reject the key, so send it only here. */
export const LOOPS_ADAPTIVE_RUNTIME_CAPABILITY = 'loops.adaptive.v1' as const
/** Accepts `config.budget` and answers `loops:budget` and `loops:acceptUnmeasured`. */
export const LOOPS_BUDGET_RUNTIME_CAPABILITY = 'loops.budget.v1' as const
export const LOOPS_ATTEMPTS_RUNTIME_CAPABILITY = 'loops.attempts.v1' as const
/** Accepts a `rubric` probe on an acceptance signal. */
export const LOOPS_RUBRIC_RUNTIME_CAPABILITY = 'loops.rubric.v1' as const
/** Accepts `config.adaptive.assessor`, the explicitly selected separate rubric judge. */
export const LOOPS_RUBRIC_ASSESSOR_RUNTIME_CAPABILITY = 'loops.rubric-assessor.v1' as const
/** Judges a `screenshot` artifact of a rubric; an older host refuses the loop. */
export const LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY = 'loops.rubric-screenshots.v1' as const
/** Answers `loops:decide`, sends `revisions` and accepts `expectedRevision` on resume and edit. */
export const LOOPS_DECISIONS_RUNTIME_CAPABILITY = 'loops.decisions.v1' as const
export const LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY = 'loops.objective-draft.v1' as const
/** The host keeps checkpoints and serves `LOOP_CHECKPOINT_CHANNELS`; older hosts reject both. */
export const LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY = 'loops.checkpoints.v1' as const
/** The host decides what new workers inherit from `config.handoff`; older hosts reject the key. */
export const LOOPS_HANDOFF_RUNTIME_CAPABILITY = 'loops.handoff.v1' as const
/** The host asks for progress advice under `config.referee`; older hosts reject the key. */
export const LOOPS_REFEREE_RUNTIME_CAPABILITY = 'loops.referee.v1' as const
/** The host measures trade-offs, compares results and serves `loops:chooseCheckpoint`. */
export const LOOPS_TRADEOFFS_RUNTIME_CAPABILITY = 'loops.tradeoffs.v1' as const
/** The host knows `config.flowQueries`; older hosts reject the key, so send it only here. */
export const LOOPS_FLOW_QUERIES_RUNTIME_CAPABILITY = 'loops.flow-queries.v1' as const
/** Accepts `config.agents` with a critic and the levels that keep the loop's own agent. */
export const LOOPS_AGENTS_RUNTIME_CAPABILITY = 'loops.agents.v1' as const
/** Also accepts what hands work to another agent: a pool, `rotateEvery` and `other-agents`. */
export const LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY = 'loops.agent-rotation.v1' as const
/**
 * Accepts `config.race`. No host publishes it until it can also run a race, and an older host
 * rejects the key.
 */
export const LOOPS_RACES_RUNTIME_CAPABILITY = 'loops.races.v1' as const
/** The host asks before a fresh session under `config.resetApproval`; older hosts reject the key. */
export const LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY = 'loops.reset-approval.v1' as const
/** Sends `recovery` on an adaptive loop's snapshot and accepts `expectedRevision` on stop. */
export const LOOPS_RECOVERY_RUNTIME_CAPABILITY = 'loops.recovery.v1' as const
