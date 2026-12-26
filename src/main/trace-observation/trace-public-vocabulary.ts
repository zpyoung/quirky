import { isTuiAgent } from '../../shared/tui-agent-config'

/** Words that name public things. Everything else a producer writes is replaced by a fingerprint. */

const TOOL_NAMES = new Set([
  'apply_patch',
  'ask_user',
  'bash',
  'edit',
  'exec',
  'fetch',
  'find',
  'glob',
  'grep',
  'ls',
  'multi_edit',
  'read',
  'shell',
  'subagent',
  'task',
  'todo_read',
  'todo_write',
  'web_fetch',
  'web_search',
  'write'
])

const CHECK_NAMES = new Set(['build', 'format', 'lint', 'test', 'tests', 'typecheck'])

const PROVIDERS = new Set([
  'amazon-bedrock',
  'anthropic',
  'azure',
  'cerebras',
  'cursor',
  'deepseek',
  'fireworks',
  'github-copilot',
  'google',
  'google-vertex',
  'groq',
  'huggingface',
  'mistral',
  'moonshotai',
  'openai',
  'openai-codex',
  'openrouter',
  'together',
  'xai',
  'zai'
])

const MODEL_WORDS = new Set(
  (
    'air chat claude code coder codex command deepseek devstral exp experimental fable fast flash ' +
    'gemini gemma glm gpt grok haiku high instant instruct kimi large latest lite llama low ' +
    'magistral max maverick medium mini minimax mistral nano nemotron non opus oss plus preview ' +
    'pro qwen r1 reasoner reasoning scout small sonnet think thinking turbo versatile vision'
  ).split(' ')
)
const MODEL_NUMBER = /^(?:[a-z]{0,2}\d{1,2}[a-z]?|\d{3}b?|\d{4}|20\d{6})$/

const REASONS = new Set([
  'cost_not_reported',
  'duration_not_reported',
  'exit_not_observed',
  'host_restart',
  'lease_lost',
  'missing_close',
  'missing_launch',
  'missing_parent',
  'missing_settlement',
  'new_or_modified',
  'not_observed',
  'not_reported',
  'not_supported',
  'peer_unsupported',
  'process_exited',
  'quota_exhausted',
  'queue_dropped',
  'receipt_pending',
  'redacted',
  'timeout',
  'tokens_not_reported',
  'unsupported_context_version',
  'unsupported_recovery_version',
  'user_stopped',
  // What Quirky's own capture says it could not see.
  'capture_started_late',
  'child_session_not_reported',
  'child_status_not_reported',
  'failure_unproven',
  'first_request',
  'harness_ending',
  'named_by_output',
  'never_ran',
  'no_verdict',
  'not_captured',
  'not_text',
  'parent_not_reported',
  'repeat_not_proven',
  'reported_per_request',
  'request_in_progress',
  'session_entry',
  'tool_not_registered',
  'tool_start',
  'turn_not_known',
  'unverifiable',
  'uncommitted_activity'
])

const CURRENCIES = new Set(['AUD', 'CAD', 'CHF', 'CNY', 'EUR', 'GBP', 'INR', 'JPY', 'KRW', 'USD'])

export const isPublicAgent = (value: string): boolean => value === 'pi-bolt' || isTuiAgent(value)
export const isPublicToolName = (value: string): boolean => TOOL_NAMES.has(value.toLowerCase())
export const isPublicCheckName = (value: string): boolean => CHECK_NAMES.has(value)
export const isPublicProvider = (value: string): boolean => PROVIDERS.has(value)
export const isPublicReason = (value: string): boolean => REASONS.has(value)
export const isPublicCurrency = (value: string): boolean => CURRENCIES.has(value)
export const isPublicVersion = (value: string): boolean => /^\d{1,3}(?:\.\d{1,3}){1,2}$/.test(value)

/** Every part must be a known word or a short number, so a private name or long number can't ride along. */
export function isPublicModelId(value: string): boolean {
  const parts = value.split(/[-._/]/)
  return (
    value.length <= 64 &&
    value.replace(/\D/g, '').length <= 12 &&
    parts.some((part) => MODEL_WORDS.has(part)) &&
    parts.every((part) => MODEL_WORDS.has(part) || MODEL_NUMBER.test(part))
  )
}
