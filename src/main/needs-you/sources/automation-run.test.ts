import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations-types'
import { AutomationRunSource } from './automation-run'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run_1',
    automationId: 'auto_1',
    title: 'Nightly dependency check',
    scheduledFor: 1,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: 'repo-1::/work/deps',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: null,
    dispatchedAt: null,
    createdAt: 1,
    ...overrides
  }
}

function setup(avatarStarted = false) {
  const { ledger, dispose } = sourceTestLedger(() => 9_000)
  const source = new AutomationRunSource({
    ledger: () => ledger,
    isAvatarStarted: () => avatarStarted
  })
  return { source, ledger, dispose }
}

describe('AutomationRunSource', () => {
  it('records a finished run as an update that counts for nothing', () => {
    const { source, ledger, dispose } = setup()

    source.recordEnd(run())

    expect(ledger.snapshot()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        group: 'update',
        counted: false,
        holdKey: 'automation:run_1',
        title: 'Nightly dependency check finished',
        origin: expect.objectContaining({
          worktreeId: 'repo-1::/work/deps',
          agentLabel: 'Automation'
        })
      })
    ])
    dispose()
  })

  it.each(['dispatch_failed', 'skipped_unavailable', 'skipped_needs_interactive_auth'] as const)(
    'records a %s run as a failed update with its error and no notice',
    (status) => {
      const { source, ledger, dispose } = setup()

      source.recordEnd(run({ status, error: 'no terminal available' }))

      expect(ledger.snapshot()).toEqual([
        expect.objectContaining({
          kind: 'failed',
          group: 'update',
          counted: false,
          directNotice: null,
          originalText: 'Nightly dependency check: no terminal available'
        })
      ])
      dispose()
    }
  )

  it.each(['pending', 'dispatching', 'dispatched', 'skipped_precheck', 'skipped_missed'] as const)(
    'records nothing for a run that is %s',
    (status) => {
      const { source, ledger, dispose } = setup()
      source.recordEnd(run({ status }))
      expect(ledger.snapshot()).toEqual([])
      dispose()
    }
  )

  it('leaves a run of an avatar-started automation to the avatar', () => {
    const { source, ledger, dispose } = setup(true)
    source.recordEnd(run())
    expect(ledger.snapshot()).toEqual([])
    dispose()
  })

  it('records a run once, even when it is reported again after you cleared it', () => {
    const { source, ledger, dispose } = setup()
    source.recordEnd(run())
    ledger.clearUpdates({ all: true }, 'you', 'desktop')

    source.recordEnd(run())

    expect(ledger.snapshot()).toEqual([])
    dispose()
  })
})
