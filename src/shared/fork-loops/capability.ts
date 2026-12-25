export const LOOPS_RUNTIME_CAPABILITY = 'loops.v1' as const
/** The host decides loops with `config.adaptive`; older hosts reject the key, so send it only here. */
export const LOOPS_ADAPTIVE_RUNTIME_CAPABILITY = 'loops.adaptive.v1' as const
/** The host keeps checkpoints and serves `LOOP_CHECKPOINT_CHANNELS`; older hosts reject both. */
export const LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY = 'loops.checkpoints.v1' as const
/** The host decides what new workers inherit from `config.handoff`; older hosts reject the key. */
export const LOOPS_HANDOFF_RUNTIME_CAPABILITY = 'loops.handoff.v1' as const
/** The host asks for progress advice under `config.referee`; older hosts reject the key. */
export const LOOPS_REFEREE_RUNTIME_CAPABILITY = 'loops.referee.v1' as const
