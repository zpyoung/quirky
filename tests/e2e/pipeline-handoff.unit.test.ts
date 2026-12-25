import { asSavedData, assessHandoffOperation, type HandoffPolicy } from '@quirky/plugin-sdk/handoff'
import { HANDOFF_INTERRUPTED_WRITE, HANDOFF_SCENARIO } from '@quirky/plugin-sdk/handoff-fixtures'
import { afterEach, describe, expect, it } from 'vitest'
import { syncScopeEvents } from '../../plugins/pipelines/src/worker-scope-events'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate
} from './helpers/one-off-pipeline-run'

const MARKER = /MARKER-[A-Z-]+/g

afterEach(closeOneOffPipelineRuns)

const markers = (text = '') => [...new Set(text.match(MARKER) ?? [])].sort()

/** Hands the stage over, and leaves its check running until it is told to finish. */
class HeldCheck {
  private release = (): void => undefined
  private result: ReturnType<OneOffPipelineRun['handOver']> | null = null

  constructor(private readonly run: OneOffPipelineRun) {}

  start(): Promise<void> {
    return new Promise((started) => {
      this.run.beforeCheck = () => {
        started()
        return new Promise<void>((resolve) => {
          this.release = resolve
        })
      }
      this.result = this.run.handOver(0)
    })
  }

  finish() {
    this.release()
    return this.result
  }
}

describe('pipeline handoffs', () => {
  it.each(['handoff', 'evidence-only', 'clean'] as const)(
    'gives a %s replacement only what the shared scenario allows',
    async (policy) => {
      const f = new OneOffPipelineRun()
      f.sources.readResource = async (ref) =>
        HANDOFF_SCENARIO.resources.find((entry) => entry.ref.id === ref.id)?.found ?? null
      const resources = HANDOFF_SCENARIO.resources.map(({ ref }) => ref)
      await f.start({ handoff: { policy, resources } })
      f.uncommitted = [HANDOFF_SCENARIO.scratch]
      f.output = HANDOFF_SCENARIO.failure
      await f.engine.recordVerdict(projectKey, {
        runId: f.runId,
        stageId: 'build',
        memberKey: f.starts[0]?.memberKey ?? '',
        bySessionId: 'evaluator',
        status: 'pass',
        reviewedHeadOid: null,
        findingKeys: [{ id: 'hidden', expected: HANDOFF_SCENARIO.evaluator }]
      })
      await f.handOver(0, HANDOFF_SCENARIO.notes)
      f.loseSession(HANDOFF_SCENARIO.transcript)
      await f.answer('keep-trying', HANDOFF_SCENARIO.steering)

      expect(f.starts).toHaveLength(2)
      expect(markers(f.starts[1]?.prompt)).toEqual([...HANDOFF_SCENARIO.reaches[policy]].sort())
      expect(f.starts[1]?.prompt).toContain(asSavedData(HANDOFF_SCENARIO.copiedClaims))
      expect(f.starts[1]?.prompt).not.toContain(HANDOFF_SCENARIO.copiedClaims)
      expect(f.starts[1]?.prompt).toContain('uncommitted changes no check has read')
      const [first, second] = f.attempts
      expect(second).toMatchObject({
        parent: first?.key,
        resetReason: 'owner-answered',
        policy: { requested: policy, effective: policy },
        handoff: {
          input: `commit:${'1'.padStart(40, 'a')}`,
          isolation: { gaps: ['workspace_shared', 'memory_not_verified'] },
          allowance: { attempts: { limit: 2, spent: 1 }, costUsd: { limit: null, spent: null } }
        }
      })
      const withheld = second?.handoff?.audit.withheld ?? []
      expect(
        withheld.filter(({ id }) => id.startsWith('resource-')).map(({ reason }) => reason)
      ).toEqual(HANDOFF_SCENARIO.withheldResources)
      expect(JSON.stringify(second)).not.toMatch(MARKER)

      await f.handOver(1)
      await f.answer('keep-trying')
      expect(f.starts).toHaveLength(3)
      expect(markers(f.starts[2]?.prompt)).toContain('MARKER-GOAL')
      expect(markers(f.starts[2]?.prompt)).not.toContain('MARKER-STEERING')
    }
  )

  it('leaves credentials an agent wrote in its note out of the next prompt', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'handoff' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    const token = `glpat-${'a1'.repeat(10)}`
    await f.handOver(0, `The lexer is fine. I logged in with ${token}`)
    await f.tick()

    expect(f.starts).toHaveLength(2)
    expect(f.starts[1]?.prompt).toContain('The lexer is fine.')
    expect(f.starts[1]?.prompt).not.toContain(token)
  })

  it('waits for the owner after a failed check when the stage has no handoff', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ continueSession: true })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()
    expect(f.starts).toHaveLength(1)
    await f.answer('keep-trying', 'Try the parser')
    expect(f.starts).toHaveLength(2)
    expect(f.starts[1]?.prompt).toContain('Try the parser')
    expect(f.starts.map(({ prompt }) => prompt).join()).not.toContain('handoffId')
    expect(f.run.handoffTask).toBeUndefined()
    expect(f.attempts[0]?.policy).toEqual({
      requested: 'continue',
      effective: 'fresh',
      reason: 'continue_not_supported',
      revision: 1
    })
  })

  it('finishes an interrupted replacement once, and ignores what the old agent reports later', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.workstreams.faults.failNextStartWorkerWithTimeout = true
    await f.tick()
    expect(f.stage.sessions).toHaveLength(1)

    f.output = ''
    expect((await f.handOver(0)).outcome).toBe('stale-discarded')
    await expect(f.reject(0, 'Late review')).rejects.toThrow()
    await f.tick()
    await f.tick()
    expect(new Set(f.starts.slice(1).map(({ operationId }) => operationId)).size).toBe(1)
    expect(f.stage.sessions).toHaveLength(2)
    expect(f.attempts).toHaveLength(2)
    expect(f.stage.attempts).toBe(1)
    expect((await f.handOver(f.starts.length - 1)).outcome).toBe('passed')
  })

  it('repeats an interrupted start word for word after its agent has begun to work', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.workstreams.faults.failNextStartWorkerWithTimeout = true
    await f.tick()
    f.commit += 1
    f.uncommitted = ['parser.ts']
    await f.tick()
    expect(f.starts).toHaveLength(3)
    expect(f.starts[2]).toEqual(f.starts[1])
    expect(f.stage.sessions).toHaveLength(2)
  })

  it('describes the files again when a start was refused', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.workstreams.faults.peerOfflineHostIds = new Set([f.starts[0]?.hostId ?? ''])
    await f.tick()
    f.uncommitted = ['parser.ts']
    await f.tick()
    expect(f.starts).toHaveLength(3)
    expect(f.starts[2]?.prompt).toContain('uncommitted changes no check has read')
  })

  it('gives an answered note to a new agent even when the last one could go on', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'continue' } })
    f.output = 'one failure'
    await f.handOver(0)
    await f.answer('keep-trying', 'Try the lexer first')
    await f.tick()
    expect(f.starts).toHaveLength(2)
    expect(f.starts[1]?.prompt).toContain('Try the lexer first')
  })

  it('does not count a send-back as an agent that was lost', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'clean' }, gate: { kind: 'approval' } })
    await f.handOver(0)
    f.loseSession()
    await f.answer('send-back', 'Rename the flag')
    expect(f.starts).toHaveLength(2)
    expect(f.stage.sessions.at(-1)?.relaunchOf).toBeNull()
    expect(f.stage.relaunches).toBe(0)
  })

  it('starts nothing when the run is stopped while the handoff is being prepared', async () => {
    const f = new OneOffPipelineRun()
    const [required] = HANDOFF_SCENARIO.resources
    f.sources.readResource = async () => required?.found ?? null
    await f.start({
      handoff: { policy: 'clean', resources: required ? [required.ref] : [] },
      gate: { ...shellGate, attempts: 5 }
    })
    f.output = 'one failure'
    await f.handOver(0)
    f.sources.readResource = async () => {
      await f.engine.stopRun(projectKey, f.runId)
      return required?.found ?? null
    }
    await f.tick()
    await f.tick()
    expect(f.run.status).toBe('stopped')
    expect(f.starts).toHaveLength(1)
  })

  it('keeps a check that started while the handoff was being prepared', async () => {
    const f = new OneOffPipelineRun()
    const [required] = HANDOFF_SCENARIO.resources
    f.sources.readResource = async () => required?.found ?? null
    await f.start({
      handoff: { policy: 'clean', resources: required ? [required.ref] : [] },
      gate: { ...shellGate, attempts: 5 }
    })
    f.output = 'one failure'
    await f.handOver(0)
    f.output = ''
    const check = new HeldCheck(f)
    f.sources.readResource = async () => {
      await check.start()
      return null
    }
    await f.tick()
    expect(await check.finish()).toMatchObject({ outcome: 'passed' })
    expect(f.pendingDecision).toBeUndefined()
  })

  it('keeps a check that started just before the next agent was chosen', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'adaptive' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.output = ''
    const check = new HeldCheck(f)
    const { get } = f.scope
    f.scope.get = async (project, scopeId) => {
      f.scope.get = get
      await check.start()
      return get(project, scopeId)
    }
    await f.tick()
    expect(await check.finish()).toMatchObject({ outcome: 'passed' })
  })

  it('waits for the owner when a required input is withdrawn, then starts once it is allowed', async () => {
    const f = new OneOffPipelineRun()
    const [required] = HANDOFF_SCENARIO.resources
    if (!required) {
      throw new Error('The scenario has a required input')
    }
    f.sources.readResource = async () => required.found
    await f.start({
      handoff: { policy: 'clean', resources: [required.ref] },
      gate: { ...shellGate, attempts: 5 }
    })
    f.output = 'one failure'
    await f.handOver(0)
    f.sources.readResource = async () => ({ ...required.found, grant: 'withdrawn' })
    await f.tick()
    await f.tick()
    expect(f.starts).toHaveLength(1)
    expect(f.pendingDecision).toMatchObject({
      kind: 'handoff-paused',
      degradedReasons: ['required_grant_withdrawn']
    })
    f.sources.readResource = async () => required.found
    await f.answer('try-again')
    expect(f.starts).toHaveLength(2)
  })

  it('keeps an agent that can continue, and replaces it with less context once it is lost', async () => {
    const f = new OneOffPipelineRun()
    await f.start({
      handoff: { policy: 'continue' },
      gate: { ...shellGate, attempts: 9 },
      limits: {
        softMinutes: 30,
        hardMinutes: 60,
        idleMinutes: 10,
        noProgressMinutes: 20,
        relaunches: 1
      }
    })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()
    await f.tick()
    expect(f.starts).toHaveLength(1)
    expect(f.stage.keptSession).toEqual({
      attempts: 1,
      requested: 'continue',
      reason: 'requested'
    })

    f.loseSession()
    await f.tick()
    expect(f.starts).toHaveLength(2)
    expect(f.attempts.at(-1)?.policy).toMatchObject({
      requested: 'continue',
      effective: 'handoff',
      reason: 'continue_not_supported'
    })
    f.loseSession()
    await f.tick()
    expect(f.starts).toHaveLength(3)
    f.loseSession()
    await f.tick()
    expect(f.starts).toHaveLength(3)
    expect(f.pendingDecision?.kind).toBe('relaunches-exhausted')
    await f.answer('allow-more')
    expect(f.starts).toHaveLength(4)
  })

  it.each(['scope', 'advice'] as const)(
    'replaces an agent that is lost while its %s is read before keeping it',
    async (read) => {
      const f = new OneOffPipelineRun()
      await f.start({ handoff: { policy: 'adaptive' }, gate: { ...shellGate, attempts: 9 } })
      f.output = 'one failure'
      await f.handOver(0)
      const { get } = f.scope
      let reads = 0
      const loseOnce = async (lastRead: number) => {
        reads += 1
        if (reads === lastRead) {
          f.loseSession()
          await syncScopeEvents(projectKey, f, Date.now() + 60_000)
        }
      }
      if (read === 'scope') {
        f.scope.get = async (project, scopeId) => {
          const found = await get(project, scopeId)
          await loseOnce(2)
          return found
        }
      } else {
        f.sources.advice = async () => {
          await loseOnce(1)
          return null
        }
      }
      await f.tick()
      expect(f.stage.sessions[0]?.endedAt).not.toBeNull()
      await f.tick()
      expect(f.starts).toHaveLength(2)
    }
  )

  it('passes a rejection on as evidence only when the reviewer it started wrote it', async () => {
    const rejected = async (byReviewer: boolean, policy: HandoffPolicy) => {
      const f = new OneOffPipelineRun()
      await f.start({ handoff: { policy }, gate: { kind: 'reviewer' } })
      await f.handOver(0)
      await f.tick()
      expect(f.starts[1]).toMatchObject({ role: 'check' })
      await f.reject(byReviewer ? 1 : null, 'Empty input still fails.')
      await f.handOver(1)
      await f.tick()
      expect(f.starts[2]).toMatchObject({ role: 'work' })
      return f.starts[2]?.prompt ?? ''
    }
    expect(await rejected(true, 'evidence-only')).toContain('Empty input still fails.')
    expect(await rejected(false, 'evidence-only')).not.toContain('Empty input still fails.')
    expect(await rejected(false, 'handoff')).toMatch(
      /not verified:\n[\s\S]*Empty input still fails\./
    )
  })

  it('still passes a rejection on as evidence when it is what confirmed the start', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { kind: 'reviewer' } })
    await f.handOver(0)
    f.workstreams.faults.failNextStartWorkerWithTimeout = true
    await f.tick()
    expect(f.stage.sessions).toHaveLength(1)
    await f.reject(1, 'Empty input still fails.')
    expect(f.stage.sessions).toHaveLength(2)
    await f.handOver(1)
    await f.tick()
    expect(f.starts.at(-1)?.role).toBe('work')
    expect(f.starts.at(-1)?.prompt).toContain('Empty input still fails.')
  })

  it('asks for each review without using up an attempt or taking a finished author for a lost one', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'adaptive' }, gate: { kind: 'reviewer' } })
    await f.handOver(0)
    f.loseSession()
    await f.tick()
    expect(f.stage).toMatchObject({ attempts: 0, relaunches: 0 })
    await f.reject(1, 'Empty input still fails.')
    f.loseSession()
    await f.tick()
    expect(f.attempts.at(-1)?.policy.reason).not.toMatch(/attempt_unfinished|no_progress/)
    await f.handOver(2)
    await f.tick()
    f.loseSession()
    await f.tick()
    expect(f.starts.map(({ role }) => role)).toEqual(['work', 'check', 'work', 'check', 'check'])
    expect(f.stage).toMatchObject({ attempts: 0, relaunches: 1 })
    await f.review(4, 'pass')
    expect((await f.handOver(4)).outcome).toBe('passed')
  })

  it.each(['answered', 'lost'] as const)(
    'starts the fixer, not another review, once a reviewer that rejected the work is %s',
    async (event) => {
      const f = new OneOffPipelineRun()
      await f.start({
        handoff: { policy: 'handoff' },
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: event === 'answered' ? 1 : 5,
          check: { prompt: 'Review it.' },
          fix: {}
        }
      })
      await f.reject(0, 'Empty input still fails.')
      if (event === 'answered') {
        expect((await f.handOver(0)).outcome).toBe('needs-approval')
        await f.answer('more-rounds', 'Try the lexer first')
        expect(f.starts[1]?.prompt).toContain('Try the lexer first')
      } else {
        await f.tick()
        expect(f.starts).toHaveLength(1)
        f.loseSession()
        await f.tick()
      }
      await f.tick()
      expect(f.starts.map(({ role }) => role)).toEqual(['check', 'fix'])
      expect(f.starts[1]?.prompt).toContain('Empty input still fails.')
      expect(f.stage.relaunches).toBe(0)

      await f.handOver(1)
      await f.tick()
      expect(f.starts.map(({ role }) => role)).toEqual(['check', 'fix', 'check'])
    }
  )

  it.each([
    { verdicts: ['fail', 'pass'], next: 'check' },
    { verdicts: ['pass', 'fail'], next: 'fix' }
  ] as const)(
    'starts a $next session after a lost reviewer whose verdicts were $verdicts',
    async ({ verdicts, next }) => {
      const f = new OneOffPipelineRun()
      await f.start({
        handoff: { policy: 'handoff' },
        gate: { kind: 'reviewer' },
        rounds: { mode: 'check-then-fix', max: 5, check: { prompt: 'Review it.' }, fix: {} }
      })
      for (const verdict of verdicts) {
        await f.review(0, verdict)
      }
      f.loseSession()
      await f.tick()
      await f.tick()
      expect(f.starts.map(({ role }) => role)).toEqual(['check', next])
    }
  )

  it.each(['open', 'ended'] as const)(
    'reviews again when the owner allows another round after a reviewer that is %s took its rejection back',
    async (session) => {
      const f = new OneOffPipelineRun()
      await f.start({
        handoff: { policy: 'continue' },
        gate: { kind: 'reviewer' },
        rounds: { mode: 'check-then-fix', max: 1, check: { prompt: 'Review it.' }, fix: {} }
      })
      await f.review(0, 'fail')
      await f.review(0, 'pass')
      expect((await f.handOver(0)).outcome).toBe('needs-approval')
      if (session === 'ended') {
        f.loseSession()
      }
      await f.answer('more-rounds')
      await f.tick()
      expect(f.starts.map(({ role }) => role)).toEqual(['check', 'check'])
      expect(f.stage.relaunches).toBe(0)
      await f.review(1, 'pass')
      expect((await f.handOver(1)).outcome).toBe('passed')
    }
  )

  it('ignores a reviewer that reports after its fixer started, when only the fixer has a handoff', async () => {
    const f = new OneOffPipelineRun()
    await f.start({
      gate: { kind: 'reviewer' },
      rounds: {
        mode: 'check-then-fix',
        max: 5,
        check: { prompt: 'Review it.' },
        fix: { handoff: { policy: 'handoff' } }
      }
    })
    expect(f.starts[0]?.prompt.match(/"handoffId":"rvr_/g)).toHaveLength(2)
    await f.reject(0, 'Empty input still fails.')
    await f.handOver(0)
    await f.tick()
    expect((await f.handOver(0)).outcome).toBe('stale-discarded')
    await expect(f.reject(0, 'Late review')).rejects.toThrow('session_replaced')
    await f.tick()
    expect(f.starts.map(({ role }) => role)).toEqual(['check', 'fix'])
    expect(f.stage.attempts).toBe(1)
    await f.handOver(1)
    await f.tick()
    await f.reject(2, 'Still fails.')
    expect((await f.handOver(2)).outcome).toBe('failed')
  })

  it('chooses less context when an adaptive stage stops making progress', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'adaptive' }, gate: { ...shellGate, attempts: 9 } })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()
    expect(f.stage.keptSession).toMatchObject({ requested: 'adaptive', reason: 'making_progress' })
    await f.handOver(0)
    await f.tick()
    f.commit += 1
    await f.handOver(1)
    await f.tick()
    f.sources.advice = async () => ({ policy: 'clean', reason: 'repeated_failure' })
    f.commit += 1
    await f.handOver(2)
    await f.tick()
    expect(f.attempts.map(({ policy }) => [policy.effective, policy.reason])).toEqual([
      ['clean', 'first_attempt'],
      ['evidence-only', 'no_progress'],
      ['handoff', 'check_failed_again'],
      ['clean', 'recommended']
    ])
  })

  it('shows a replacement an interrupted write and never clears it for another try', async () => {
    const f = new OneOffPipelineRun()
    f.sources.effects = async () => HANDOFF_INTERRUPTED_WRITE.request.effects
    await f.start({ handoff: { policy: 'clean' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()
    expect(f.starts[1]?.prompt).toMatch(
      /Do not issue them again[^\n]*\n- publish-7: MARKER-UNRESOLVED/
    )
    const manifest = f.attempts[1]?.handoff
    if (!manifest) {
      throw new Error('The replacement has no manifest')
    }
    for (const [operation, reason] of Object.entries(HANDOFF_INTERRUPTED_WRITE.expected)) {
      expect(assessHandoffOperation(manifest, operation).reason).toBe(reason)
    }
  })
})
