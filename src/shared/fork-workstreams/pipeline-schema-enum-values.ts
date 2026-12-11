export const MODEL_FAMILY_VALUES = [
  'claude',
  'openai',
  'gemini',
  'grok',
  'deepseek',
  'qwen',
  'mistral',
  'kimi',
  'unknown'
] as const

export const CAST_RULE_VALUES = ['different-family', 'cheap-tier', 'strong-tier', 'any'] as const
export const EVIDENCE_GATE_CHECK_VALUES = [
  'test-fails-now',
  'fails-at-base-passes-now',
  'tests-pass',
  'draft-pr-open',
  'shell'
] as const
export const PIPELINE_RUN_STATUS_VALUES = ['running', 'completed', 'stopped'] as const
export const STAGE_STATUS_VALUES = [
  'waiting',
  'open',
  'in-round',
  'checking-gate',
  'waiting-on-you',
  'passed',
  'skipped'
] as const
export const STAGE_SESSION_ROLE_VALUES = ['work', 'check', 'fix'] as const
export const STAGE_PASSED_BY_VALUES = ['gate', 'approved', 'accepted'] as const
export const STAGE_SKIPPED_BY_VALUES = ['condition', 'liaison', 'user'] as const
export const STAGE_DECISION_KIND_VALUES = [
  'stage-approval',
  'handoff-approval',
  'round-cap',
  'attempts-exhausted',
  'check-errors',
  'relaunches-exhausted',
  'stage-skip',
  'cast-fallback',
  'missing-skill',
  'stuck-hard-limit',
  'unanswered-question',
  'graph-approval',
  'stage-stalled'
] as const
export const STAGE_DECISION_DEGRADED_REASON_VALUES = [
  'folder',
  'remote-host-unsupported',
  'remote-check'
] as const
export const MEMBER_GATE_CHECK_STATUS_VALUES = [
  'passed',
  'failed',
  'check-error',
  'commit-first',
  'member-busy',
  'not-applicable'
] as const
export const MEMBER_GATE_CHECK_REASON_VALUES = [
  'member-changed',
  'interrupted-by-restart',
  'peer-unreachable',
  'test-too-large',
  'locked-test-corrupt',
  'folder-workspace',
  'remote-host-unsupported'
] as const
export const PIPELINE_VALIDATION_TAB_VALUES = [
  'instructions',
  'gate',
  'rounds',
  'io',
  'handoff',
  'skip',
  'limits',
  'meta',
  'tasks',
  'checkpoints',
  'lenses',
  'exit'
] as const
export const PIPELINE_STARTER_VALUES = ['feature', 'bug-fix', 'blank'] as const
