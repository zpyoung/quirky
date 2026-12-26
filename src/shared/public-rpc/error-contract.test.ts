import { describe, expect, it } from 'vitest'
import { EXIT_CODE, normalizeErrorCode, requiresNext, type StableErrorCode } from './error-contract'

describe('normalizeErrorCode', () => {
  const cases: [string, StableErrorCode, string][] = [
    ['invalid_argument', 'invalid_argument', 'invalid_argument'],
    ['selector_not_found', 'not_found', 'selector_not_found'],
    ['repo_not_found', 'not_found', 'repo_not_found'],
    ['run_not_found', 'not_found', 'run_not_found'],
    ['task_not_found', 'not_found', 'task_not_found'],
    ['terminal_not_found', 'not_found', 'terminal_not_found'],
    ['tab_not_found', 'not_found', 'tab_not_found'],
    ['method_not_found', 'unavailable', 'capability_missing'],
    ['capability_unsupported', 'unavailable', 'capability_missing'],
    ['method_not_supported', 'unavailable', 'capability_missing'],
    ['runtime_unavailable', 'unavailable', 'runtime_unavailable'],
    ['no_active_terminal', 'unavailable', 'no_active_terminal'],
    ['renderer_unavailable', 'unavailable', 'renderer_unavailable'],
    ['timeout', 'timeout', 'timeout'],
    ['runtime_timeout', 'timeout', 'runtime_timeout'],
    ['unauthorized', 'unauthorized', 'unauthorized'],
    ['forbidden', 'unauthorized', 'forbidden'],
    ['runtime_access_denied', 'unauthorized', 'runtime_access_denied'],
    ['confirmation_required', 'needs_confirmation', 'confirmation_required'],
    ['selector_ambiguous', 'conflict', 'selector_ambiguous'],
    ['terminal_handle_stale', 'conflict', 'terminal_handle_stale'],
    ['stale_delivery', 'conflict', 'stale_delivery'],
    ['conflict', 'conflict', 'conflict'],
    ['invalid_spec', 'invalid_argument', 'invalid_spec'],
    ['invalid_patch', 'invalid_argument', 'invalid_patch'],
    ['invalid-spec', 'invalid_argument', 'invalid-spec'],
    ['version-required', 'invalid_argument', 'version-required'],
    ['plugin_agent_chat_only', 'invalid_argument', 'plugin_agent_chat_only'],
    ['plugin_agent_busy', 'conflict', 'plugin_agent_busy'],
    ['plugin_approval_stale', 'conflict', 'plugin_approval_stale'],
    ['plugin_approval_unavailable', 'unavailable', 'plugin_approval_unavailable'],
    ['scope_denied', 'unauthorized', 'scope_denied'],
    ['loop_start_refused', 'unauthorized', 'loop_start_refused'],
    ['mention_handle_invalid', 'invalid_argument', 'mention_handle_invalid'],
    ['mention_handle_reserved', 'invalid_argument', 'mention_handle_reserved'],
    ['mention_self', 'invalid_argument', 'mention_self'],
    ['mention_text_empty', 'invalid_argument', 'mention_text_empty'],
    ['mention_sender_unknown', 'invalid_argument', 'mention_sender_unknown'],
    ['mention_handle_unknown', 'not_found', 'mention_handle_unknown'],
    ['mention_reply_unknown', 'not_found', 'mention_reply_unknown'],
    ['mention_handle_taken', 'conflict', 'mention_handle_taken'],
    ['mention_target_unreachable', 'unavailable', 'mention_target_unreachable'],
    ['mention_target_unsupported', 'unavailable', 'mention_target_unsupported'],
    ['mention_undelivered', 'unavailable', 'mention_undelivered'],
    ['mention_loop_guard', 'unauthorized', 'mention_loop_guard'],
    ['mention_rate_limited', 'unauthorized', 'mention_rate_limited'],
    ['internal', 'internal', 'internal'],
    ['needs_confirmation', 'needs_confirmation', 'needs_confirmation'],
    ['not_found', 'not_found', 'not_found'],
    ['unavailable', 'unavailable', 'unavailable'],
    ['something_unheard_of', 'internal', 'something_unheard_of'],
    ['toString', 'internal', 'toString'],
    ['constructor', 'internal', 'constructor'],
    ['__proto__', 'internal', '__proto__'],
    ['hasOwnProperty', 'internal', 'hasOwnProperty'],
    ['valueOf', 'internal', 'valueOf']
  ]

  it.each(cases)('%s -> %s (%s)', (input, code, reason) => {
    expect(normalizeErrorCode(input)).toEqual({ code, reason })
  })
})

describe('EXIT_CODE', () => {
  const expected: Record<StableErrorCode, number> = {
    internal: 1,
    invalid_argument: 2,
    not_found: 3,
    needs_confirmation: 4,
    conflict: 5,
    unavailable: 6,
    timeout: 6,
    unauthorized: 6
  }

  it.each(Object.entries(expected))('%s exits %i', (code, exit) => {
    expect(EXIT_CODE[code as StableErrorCode]).toBe(exit)
  })

  it('covers exactly the eight stable codes', () => {
    expect(Object.keys(EXIT_CODE).toSorted()).toEqual(Object.keys(expected).toSorted())
  })
})

describe('requiresNext', () => {
  it.each(['not_found', 'needs_confirmation', 'conflict', 'unavailable'] as const)(
    '%s requires a next step',
    (code) => {
      expect(requiresNext(code)).toBe(true)
    }
  )

  it.each(['internal', 'invalid_argument', 'timeout', 'unauthorized'] as const)(
    '%s does not',
    (code) => {
      expect(requiresNext(code)).toBe(false)
    }
  )
})
