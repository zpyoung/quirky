import { describe, expect, it } from 'vitest'
import { managedServerOutcomeLabel } from './managed-server-copy'

describe('managed server action refusals', () => {
  it('explains the active-server guard before interpreting its live verdict as terminals', () => {
    expect(
      managedServerOutcomeLabel({
        outcome: 'refused',
        code: 'quirkyd_stop_active_environment',
        verdict: 'live'
      })
    ).toBe(
      'Not done: this server is the default host for new projects. Choose another one under New projects open on before stopping it.'
    )
  })

  it.each([
    { outcome: 'refused', code: 'quirkyd_stop_still_running', verdict: 'live' },
    { outcome: 'deferred', code: 'quirkyd_update_terminals_running' },
    { outcome: 'refused', code: 'future_terminal_guard', verdict: 'live' }
  ])('keeps the running-terminal instruction for $code', (result) => {
    expect(managedServerOutcomeLabel(result)).toBe(
      'Not done: terminals on this server are still running. Close them and try again.'
    )
  })

  it.each([
    { outcome: 'deferred', code: 'quirkyd_update_chats_working' },
    { outcome: 'refused', code: 'quirkyd_rollback_chats_working' },
    { outcome: 'refused', code: 'quirkyd_decommission_chats_working', verdict: 'live' }
  ])('names working chats, not terminals, for $code', (result) => {
    expect(managedServerOutcomeLabel(result)).toContain('chats on this server are still working')
  })

  it('keeps an unanswered census unverifiable', () => {
    expect(managedServerOutcomeLabel({ outcome: 'refused', verdict: 'unverifiable' })).toContain(
      'couldn’t confirm what is running'
    )
  })

  it('names an interrupted activation before the held host reads as unverifiable', () => {
    expect(
      managedServerOutcomeLabel({
        outcome: 'refused',
        code: 'quirkyd_activation_recovery_required',
        verdict: 'unverifiable'
      })
    ).toContain('interrupted update or stop holds this host')
  })

  it.each([
    ['quirkyd_snapshot_space_insufficient', 'no room for the copy'],
    ['quirkyd_activation_policy_refused', 'won’t activate this build'],
    ['quirkyd_candidate_preflight_failed', 'failed its startup check']
  ])('names the blocker for %s', (code, text) => {
    expect(managedServerOutcomeLabel({ outcome: 'refused', code })).toContain(text)
  })

  it.each(['quirkyd_incumbent_identity_unverifiable', 'quirkyd_candidate_preflight_unanswered'])(
    'treats %s as unverifiable',
    (code) => {
      expect(managedServerOutcomeLabel({ outcome: 'refused', code })).toContain(
        'couldn’t confirm what is running'
      )
    }
  )
})
