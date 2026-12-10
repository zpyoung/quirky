import { describe, expect, it } from 'vitest'
import { QUIRKYD_MIGRATION_DEPENDENCY_KINDS } from '../../../../shared/quirkyd-migration/quirkyd-migration-preflight'
import { conversionBlockerLabel, managedServerOutcomeLabel } from './managed-server-copy'
import { dependencyKindLabel } from './managed-server-dependency-kinds'

describe('managed server blocker copy', () => {
  it('names dependent state in plain words, never the internal kind id', () => {
    expect(
      conversionBlockerLabel({
        code: 'quirkyd_migration_dependent_state',
        category: 'client-owned-state',
        dependencies: [{ kind: 'workspace-session', count: 1 }]
      })
    ).toBe('State that cannot move yet: open tabs and layout (1).')
    expect(
      conversionBlockerLabel({
        code: 'quirkyd_migration_dependency_unverifiable',
        category: 'live-or-unverifiable',
        sources: ['automation', 'ui-routing']
      })
    ).toContain('automations, sidebar and filter settings')
  })

  it('has a label for every dependency kind', () => {
    for (const kind of QUIRKYD_MIGRATION_DEPENDENCY_KINDS) {
      expect(dependencyKindLabel(kind)).not.toBe(kind)
    }
  })
})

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
