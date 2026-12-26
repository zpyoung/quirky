import { afterEach, describe, expect, it, vi } from 'vitest'
import { HANDOFF_SCENARIO } from '../../packages/plugin-sdk/handoff-fixtures'
import { asSavedData, type HandoffManifest } from '../../packages/plugin-sdk/handoff'
import type { LoopHandoffConfig } from '../../shared/fork-loops/loop-handoff'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { replaceAgent } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { sha256Of } from './loop-artifact-store'
import {
  createCheckpointHarness,
  createWorkspace,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import type { LoopDriverRuntime } from './loop-driver-types'

const NOTES_PATH = '/work/.quirky/loops/fix-tests-1/notes.md'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

type HarnessOptions = Parameters<typeof createHarness>[0]

/** The same files at every snapshot, so a failed check still describes them. */
function createHandoffHarness(
  handoff: Omit<LoopHandoffConfig, 'version'>,
  { config, ...options }: HarnessOptions = {}
) {
  return createHarness({
    tree: () => 'tree-same',
    ...options,
    config: {
      caps: { maxIterations: 2 },
      ...config,
      handoff: { version: 1, ...handoff }
    }
  })
}

function manifests(harness: Pick<ReturnType<typeof createHarness>, 'deps'>): HandoffManifest[] {
  return harness.deps.handoffs.records.list('loop-1').map(({ manifest }) => manifest)
}

function markersIn(text: string): string[] {
  return [...new Set(text.match(/MARKER-[A-Z-]+[A-Z]/g))].toSorted()
}

function readScenarioResource({ id }: { id: string }) {
  return Promise.resolve(HANDOFF_SCENARIO.resources.find(({ ref }) => ref.id === id)?.found ?? null)
}

const scenarioConfig: Partial<LoopConfig> = {
  promptSource: { kind: 'repeat', body: HANDOFF_SCENARIO.goal },
  protectedPaths: [HANDOFF_SCENARIO.constraint],
  done: {
    check: { command: 'pnpm test', timeoutSeconds: 60, runWhen: 'every-iteration' },
    evaluator: { condition: HANDOFF_SCENARIO.evaluator }
  }
}

describe('what a replacement worker is given', () => {
  it.each(['handoff', 'evidence-only', 'clean'] as const)(
    'passes only what %s allows to a new session',
    async (policy) => {
      const harness = createHandoffHarness(
        { policy, resources: HANDOFF_SCENARIO.resources.map(({ ref }) => ref) },
        {
          config: scenarioConfig,
          checks: [{ ...FAIL, stdoutTail: HANDOFF_SCENARIO.failure }]
        }
      )
      harness.deps.handoffs.readResource = readScenarioResource
      harness.runtime.readTerminal.mockResolvedValue({ tail: [HANDOFF_SCENARIO.transcript] })
      harness.logFiles.set('/work/scratch.txt', HANDOFF_SCENARIO.scratch)
      harness.steps.push(({ sentAt }) => {
        harness.logFiles.set(NOTES_PATH, HANDOFF_SCENARIO.notes)
        harness.store.addSteerNote('loop-1', HANDOFF_SCENARIO.steering)
        return { kind: 'settled', settledAt: sentAt }
      })

      await harness.run()

      expect(harness.prompts.map(({ handle }) => handle)).toEqual(['term-0', 'term-1'])
      expect(markersIn(harness.prompts[1]?.prompt ?? '')).toEqual(
        HANDOFF_SCENARIO.reaches[policy].toSorted()
      )
      expect(harness.prompts[1]?.prompt.includes('notes.md')).toBe(policy === 'handoff')
      const manifest = manifests(harness)[1]
      expect(manifest).toMatchObject({
        policy: { requested: policy, effective: policy, reason: 'requested' },
        isolation: { session: 'fresh', gaps: ['workspace_shared', 'memory_not_verified'] },
        parentAttempt: '1.0',
        allowance: { attempts: { limit: 2, spent: 1 } }
      })
      expect(
        manifest?.audit.withheld
          .filter(({ id }) => id.startsWith('resource-'))
          .map(({ reason }) => reason)
      ).toEqual(HANDOFF_SCENARIO.withheldResources)
      expect(harness.prompts[1]?.prompt).toContain(asSavedData(HANDOFF_SCENARIO.copiedClaims))
      expect(harness.prompts[1]?.prompt).not.toContain(HANDOFF_SCENARIO.copiedClaims)
      expect(JSON.stringify(manifest)).not.toContain('MARKER')
    }
  )

  it('leaves credentials in the notes file out of the prompt it sends and stores', async () => {
    const harness = createHandoffHarness({ policy: 'handoff' }, { checks: [FAIL, FAIL] })
    const providerKey = `glpat-${'a1'.repeat(10)}`
    harness.steps.push(({ sentAt }) => {
      harness.logFiles.set(
        NOTES_PATH,
        `The lexer is fine.\nRun with DEPLOY_TOKEN=hunter22\nor log in with ${providerKey}`
      )
      return { kind: 'settled', settledAt: sentAt }
    })

    await harness.run()

    const stored = harness.store.listIterations('loop-1').map(({ promptSent }) => promptSent)
    for (const prompt of [harness.prompts[1]?.prompt, stored[1]]) {
      expect(prompt).toContain('The lexer is fine.')
      expect(prompt).not.toContain('hunter22')
      expect(prompt).not.toContain(providerKey)
    }
  })

  it('keeps one session while it can, and says so when it is lost', async () => {
    const harness = createHandoffHarness(
      { policy: 'continue' },
      { config: { caps: { maxIterations: 3 } }, checks: [FAIL, FAIL, FAIL] }
    )
    harness.steps.push({ kind: 'settled', settledAt: 1 }, ({ sentAt }) => {
      harness.runtime.getTerminalHandleForPaneKey = (paneKey) =>
        paneKey === 'tab-0:leaf-0' ? null : 'term-1'
      return { kind: 'settled', settledAt: sentAt }
    })

    await harness.run()

    expect(harness.prompts.map(({ handle }) => handle)).toEqual(['term-0', 'term-0', 'term-1'])
    expect(manifests(harness).map(({ policy }) => [policy.effective, policy.reason])).toEqual([
      ['handoff', 'session_none'],
      ['continue', 'requested'],
      ['handoff', 'session_lost']
    ])
  })

  it('drops a failure measured on files that have since changed', async () => {
    let tree = 'tree-a'
    const harness = createHandoffHarness({ policy: 'evidence-only' }, { tree: () => tree })
    harness.tools.runCheck.mockImplementationOnce(async () => {
      tree = 'tree-edited-by-the-user'
      return { ...FAIL, stdoutTail: 'STALE-FAILURE' }
    })

    await harness.run()

    expect(harness.prompts[1]?.prompt).not.toContain('STALE-FAILURE')
    expect(manifests(harness)[1]?.audit.withheld).toContainEqual({
      id: 'failed-check',
      reason: 'input_changed'
    })
  })

  it('holds a folder failure as current only while the same run watched the folder', async () => {
    const first = createHandoffHarness(
      { policy: 'evidence-only' },
      {
        workspace: 'folder',
        config: { caps: { maxIterations: 3 } },
        checks: [{ ...FAIL, stdoutTail: 'WATCHED-FAILURE' }, FAIL]
      }
    )
    first.steps.push({ kind: 'settled', settledAt: 1 }, async () => {
      first.driver.requestPause()
      return { kind: 'settled', settledAt: 2 }
    })
    await first.run()
    expect(first.prompts[1]?.prompt).toContain('WATCHED-FAILURE')

    first.store.updateLoop('loop-1', { state: 'running' })
    first.driver.resume()
    await first.driver.whenIdle()
    expect(first.prompts[2]?.prompt).not.toContain('The done check failed')
  })

  it('withholds an approved file once its content is not the approved one', async () => {
    const harness = createHandoffHarness({
      policy: 'clean',
      artifacts: [{ path: 'docs/plan.md', digest: sha256Of('approved') }]
    })
    harness.logFiles.set('/work/docs/plan.md', 'approved')
    harness.steps.push(({ sentAt }) => {
      harness.logFiles.set('/work/docs/plan.md', 'rewritten')
      return { kind: 'settled', settledAt: sentAt }
    })
    harness.tools.runCheck.mockResolvedValue(FAIL)

    await harness.run()

    expect(harness.prompts[0]?.prompt).toContain('docs/plan.md')
    expect(harness.prompts[1]?.prompt).not.toContain('docs/plan.md')
    expect(manifests(harness)[1]?.audit.withheld).toContainEqual({
      id: 'artifact-0',
      reason: 'content_changed'
    })
  })

  it('never vouches for a file it can only read as text', async () => {
    const harness = createHandoffHarness(
      { policy: 'clean', artifacts: [{ path: 'docs/plan.pdf' }] },
      { config: { caps: { maxIterations: 1 } } }
    )
    harness.logFiles.set('/work/docs/plan.pdf', '%PDF \uFFFD')

    await harness.run()

    expect(manifests(harness)[0]?.audit.withheld).toContainEqual({
      id: 'artifact-0',
      reason: 'binary_not_checked'
    })
  })

  it('names and reads for the agent that took over, not the one the loop was made with', async () => {
    const [shared] = HANDOFF_SCENARIO.resources
    const harness = createHandoffHarness(
      { policy: 'clean', resources: shared ? [shared.ref] : [] },
      { config: { caps: { maxIterations: 1 }, agents: TWO_AGENTS } }
    )
    const readResource = vi.fn(readScenarioResource)
    harness.deps.handoffs.readResource = readResource
    await replaceAgent(harness)

    await harness.run()

    const launch = { model: 'gpt-5.5-codex', optionValues: { permissionMode: 'ask' } }
    expect(manifests(harness)[0]?.authority.permissions).toEqual([
      'agent:codex',
      `launch-options:${sha256Of(JSON.stringify(launch)).slice(0, 16)}`
    ])
    expect(readResource).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agent: 'codex' })
    )
  })

  it('pauses with a reason before opening a session when a required resource is withdrawn', async () => {
    const [required] = HANDOFF_SCENARIO.resources
    const harness = createHandoffHarness(
      { policy: 'clean', resources: required ? [required.ref] : [] },
      { checks: [FAIL, FAIL] }
    )
    let withdrawn = false
    harness.deps.handoffs.readResource = async (ref) =>
      withdrawn ? null : readScenarioResource(ref)
    harness.steps.push(({ sentAt }) => {
      withdrawn = true
      return { kind: 'settled', settledAt: sentAt }
    })

    await harness.run()

    expect(harness.state.launches).toBe(0)
    expect(harness.prompts).toHaveLength(1)
    expect(harness.row()).toMatchObject({ state: 'paused', pauseReason: 'handoff' })
    expect(harness.row().pauseDetail).toContain(
      "Quirky couldn't confirm that exact copy 1 is allowed"
    )
  })
})

describe('a named checkpoint', () => {
  it('is passed while it is current and pauses the loop once it is withdrawn', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n', 'valid.txt': 'yes\n' })
    const harness = createCheckpointHarness({
      workspace,
      work: [
        () => workspace.write('score.txt', '80\n'),
        () => workspace.write('score.txt', '60\n')
      ],
      config: { caps: { maxIterations: 1 } }
    })
    await harness.run()
    const { checkpoints } = await harness.checkpoints.list('loop-1')
    const reference = checkpoints.find(({ roles }) => roles.includes('best'))?.reference
    if (!reference) {
      throw new Error('no checkpoint is the best')
    }
    const continueUntil = async (maxIterations: number): Promise<void> => {
      await harness.service.edit('loop-1', {
        caps: { maxIterations },
        handoff: { version: 1, policy: 'evidence-only', checkpoint: reference }
      })
      await harness.run()
    }

    await continueUntil(2)
    expect(manifests(harness)[0]?.checkpoint).toMatchObject({ id: String(reference.checkpoint) })
    expect(harness.prompts).toHaveLength(2)

    harness.recording.checkpoints.withdraw('loop-1', reference.checkpoint, 'approval was revoked')
    await continueUntil(3)
    expect(harness.prompts).toHaveLength(2)
    expect(harness.row()).toMatchObject({ pauseReason: 'handoff', iterationsCompleted: 2 })
    expect(harness.row().pauseDetail).toContain('approval was revoked')
  })
})

describe('one replacement at a time', () => {
  it('keeps the claimed queue item for the attempt that follows a pause', async () => {
    const [required] = HANDOFF_SCENARIO.resources
    const harness = createHandoffHarness(
      { policy: 'clean', resources: required ? [required.ref] : [] },
      {
        config: { promptSource: { kind: 'queue', repeatQueue: false }, done: {} },
        queue: ['first item', 'second item']
      }
    )
    let granted = false
    harness.deps.handoffs.readResource = async (ref) => (granted ? readScenarioResource(ref) : null)

    await harness.run()
    expect(harness.prompts).toEqual([])
    expect(harness.store.listQueue('loop-1').map(({ state }) => state)).toEqual([
      'in-flight',
      'pending'
    ])

    granted = true
    harness.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    harness.driver.resume()
    await harness.driver.whenIdle()
    expect(harness.prompts.map(({ prompt }) => /(first|second) item/.exec(prompt)?.[0])).toEqual([
      'first item',
      'second item'
    ])
  })

  it('reuses the session opened before a crash instead of opening another', async () => {
    const first = createHandoffHarness({ policy: 'clean' }, { checks: [FAIL] })
    first.store.addSteerNote('loop-1', 'steer once')
    const waitForTerminal = first.runtime.waitForTerminal
    first.runtime.waitForTerminal = async (handle) => {
      if (handle === 'term-1') {
        void first.driver.shutdown()
      }
      return waitForTerminal(handle)
    }
    await first.run()
    expect(first.state.launches).toBe(1)
    expect(first.prompts).toHaveLength(1)

    const second = createHandoffHarness({ policy: 'clean' }, { database: first.database })
    second.runtime.getTerminalHandleForPaneKey = (paneKey) =>
      paneKey === 'tab-1:leaf-1' ? 'term-1' : null
    second.runtime.getTerminalPtyIdForHandle = () => 'pty-1'
    second.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    await second.run()

    expect(second.state.launches).toBe(0)
    expect(second.prompts.map(({ handle }) => handle)).toEqual(['term-1'])
    expect(second.row().iterationsCompleted).toBe(2)
  })

  it.each(['never gets ready', 'refuses every write'])(
    'leaves a new session that %s for another one, also after a resume',
    async (fault) => {
      const harness = createHandoffHarness({ policy: 'clean' }, { checks: [FAIL] })
      const { waitForTerminal } = harness.runtime
      const send = harness.runtime.sendTerminalAgentPrompt.getMockImplementation() ?? vi.fn()
      const tried: string[] = []
      const isBroken = (handle: string) => handle === 'term-1' || handle === 'term-2'
      harness.runtime.waitForTerminal = async (handle) => {
        tried.push(handle)
        if (fault === 'never gets ready' && isBroken(handle)) {
          harness.state.clock += 60_000
          throw new Error('timeout')
        }
        return waitForTerminal(handle)
      }
      const runtime: LoopDriverRuntime = harness.runtime
      runtime.readLaunchedAgentForeground = async (ptyId) =>
        ptyId === 'pty-1' || ptyId === 'pty-2' ? 'shell' : 'agent'
      harness.runtime.sendTerminalAgentPrompt.mockImplementation(async (handle, ...rest) => {
        if (fault === 'refuses every write' && isBroken(handle)) {
          throw new Error('terminal_not_writable')
        }
        return send(handle, ...rest)
      })

      await harness.run()
      expect(harness.row()).toMatchObject({ state: 'paused', pauseReason: 'crashed' })
      harness.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
      harness.driver.resume()
      await harness.driver.whenIdle()

      expect([...new Set(tried)]).toEqual(['term-1', 'term-2', 'term-3'])
      expect(harness.prompts.map(({ handle }) => handle)).toEqual(['term-0', 'term-3'])
      expect(harness.row().state).toBe('completed')
    }
  )

  it('keeps a session that failed to start once it has worked without a policy', async () => {
    const harness = createHandoffHarness(
      { policy: 'clean' },
      { config: { caps: { maxIterations: 4 } }, checks: [FAIL, FAIL, PASS] }
    )
    const send = harness.runtime.sendTerminalAgentPrompt.getMockImplementation() ?? vi.fn()
    harness.steps.push(({ sentAt }) => {
      harness.runtime.sendTerminalAgentPrompt.mockRejectedValue(new Error('terminal_not_writable'))
      return { kind: 'settled', settledAt: sentAt }
    })
    await harness.run()
    expect(harness.row().pauseReason).toBe('crashed')
    const { paneKey } = harness.row()
    harness.runtime.sendTerminalAgentPrompt.mockImplementation(send)

    const resume = async (handoff: LoopConfig['handoff']): Promise<void> => {
      const { config } = harness.row()
      harness.store.updateLoop('loop-1', {
        state: 'running',
        pauseReason: null,
        config: { ...config, handoff }
      })
      harness.driver.resume()
      await harness.driver.whenIdle()
    }
    harness.steps.push(({ sentAt }) => {
      harness.driver.requestPause()
      return { kind: 'settled', settledAt: sentAt }
    })
    await resume(undefined)
    expect(harness.row()).toMatchObject({ pauseReason: 'user', iterationsCompleted: 2, paneKey })
    await resume({ version: 1, policy: 'continue' })

    expect(harness.row()).toMatchObject({ state: 'completed', paneKey })
    expect(manifests(harness).at(-1)?.policy.effective).toBe('continue')
  })

  it('replaces a session that may already have the prompt, warns about it, and repeats the notes', async () => {
    const first = createHandoffHarness({ policy: 'clean' })
    first.store.addSteerNote('loop-1', 'MARKER-STEERING')
    first.steps.push(() => {
      void first.driver.shutdown()
      return { kind: 'aborted' }
    })
    await first.run()

    const second = createHandoffHarness({ policy: 'clean' }, { database: first.database })
    second.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    const open: (string | null)[] = []
    second.steps.push(({ paneKey, sentAt }) => {
      open.push(second.runtime.getTerminalHandleForPaneKey('tab-0:leaf-0'), paneKey)
      return { kind: 'settled', settledAt: sentAt }
    })
    await second.run()

    expect(open).toEqual([null, 'tab-1:leaf-1'])
    const [replacement, next] = second.prompts
    expect(replacement?.handle).toBe('term-1')
    expect(replacement?.prompt.match(/MARKER-STEERING/g)).toHaveLength(1)
    expect(replacement?.prompt).toContain('iteration 1 was cut off')
    expect(next?.prompt ?? '').not.toContain('MARKER-STEERING')
    expect(manifests(second)[1]?.effects).toEqual([
      { operation: 'attempt-1.0', owner: 'loop', state: 'unresolved', receipt: null }
    ])
  })

  it('pauses when a send cannot be confirmed, then treats that session as one that has the prompt', async () => {
    const harness = createHandoffHarness({ policy: 'clean' }, { checks: [PASS] })
    harness.store.addSteerNote('loop-1', 'MARKER-STEERING')
    harness.runtime.sendTerminalAgentPrompt.mockImplementationOnce(
      async (_handle, _prompt, options) => {
        await options.beforeWrite?.('pty')
        throw new Error('connection lost')
      }
    )

    await harness.run()

    expect(harness.row()).toMatchObject({ state: 'paused', pauseReason: 'unverifiable' })
    expect(harness.state.launches).toBe(0)

    harness.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    harness.driver.resume()
    await harness.driver.whenIdle()

    const [replacement] = harness.prompts
    expect(replacement?.handle).toBe('term-1')
    expect(replacement?.prompt).toContain('iteration 1 was cut off')
    expect(replacement?.prompt.match(/MARKER-STEERING/g)).toHaveLength(1)
  })

  it('sends nothing beside a replaced session it could not close', async () => {
    const harness = createHandoffHarness({ policy: 'clean' }, { checks: [FAIL, PASS] })
    const close = harness.runtime.closeTerminalTab.getMockImplementation()
    harness.runtime.closeTerminalTab.mockRejectedValueOnce(new Error('host is busy'))

    await harness.run()

    expect(harness.prompts).toHaveLength(1)
    expect(harness.row()).toMatchObject({ state: 'paused', pauseReason: 'handoff' })
    expect(harness.row().pauseDetail).toContain('host is busy')

    harness.runtime.closeTerminalTab.mockImplementation(close ?? vi.fn())
    harness.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    harness.driver.resume()
    await harness.driver.whenIdle()

    expect(harness.runtime.getTerminalHandleForPaneKey('tab-0:leaf-0')).toBeNull()
    expect(harness.state.launches).toBe(1)
    expect(harness.prompts.map(({ handle }) => handle)).toEqual(['term-0', 'term-1'])
  })

  it('opens no session once a stop arrives while the handoff is prepared', async () => {
    const harness = createHandoffHarness({ policy: 'clean' }, { checks: [FAIL] })
    let snapshots = 0
    harness.steps.push(({ sentAt }) => {
      harness.tools.snapshotTree.mockImplementation(async () => {
        snapshots += 1
        if (snapshots === 2) {
          harness.driver.requestStop('now')
        }
        return { treeId: 'tree-same', headSha: 'head' }
      })
      return { kind: 'settled', settledAt: sentAt }
    })

    await harness.run()

    expect(harness.state.launches).toBe(0)
    expect(harness.prompts).toHaveLength(1)
    expect(harness.row().state).toBe('stopped')
  })
})

describe('user notes', () => {
  it.each(['typing interrupts', 'an open dialog refuses'])(
    'passes a note once and keeps it when %s the write',
    async (reason) => {
      const harness = createHandoffHarness({ policy: 'clean' }, { checks: [FAIL] })
      harness.store.addSteerNote('loop-1', 'MARKER-STEERING')
      if (reason === 'typing interrupts') {
        harness.userInputSince.mockReturnValueOnce(true)
      } else {
        harness.runtime.sendTerminalAgentPrompt.mockRejectedValueOnce(
          new Error('agent_prompt_blocked')
        )
      }

      await harness.run()

      expect(manifests(harness)).toHaveLength(2)
      const received = harness.prompts.map(({ prompt }) => prompt.includes('MARKER-STEERING'))
      expect(received).toEqual([true, false])
      expect(harness.store.takePendingSteerNotes('loop-1', 9)).toEqual([])
    }
  )

  it('keeps a note for the next prompt when the policy is removed after an unconfirmed send', async () => {
    const harness = createCheckpointHarness({
      workspace: createWorkspace('git', { 'score.txt': '100\n' }),
      config: { handoff: { version: 1, policy: 'clean' } }
    })
    harness.store.addSteerNote('loop-1', 'MARKER-STEERING')
    harness.runtime.sendTerminalAgentPrompt.mockImplementationOnce(
      async (_handle, _prompt, options) => {
        await options.beforeWrite?.('pty')
        throw new Error('connection lost')
      }
    )

    await harness.run()
    expect(harness.row().pauseReason).toBe('unverifiable')
    await harness.service.edit('loop-1', { handoff: null })
    await harness.run()

    expect(harness.prompts.map(({ prompt }) => prompt)).toEqual([
      expect.stringContaining('MARKER-STEERING')
    ])
  })
})

describe('a conversation that goes on after a restart', () => {
  it('does not get a note a second time', async () => {
    const options: HarnessOptions = { config: { caps: { maxIterations: 1 } } }
    const first = createHandoffHarness({ policy: 'continue' }, options)
    first.store.addSteerNote('loop-1', 'MARKER-STEERING')
    first.steps.push(() => {
      void first.driver.shutdown()
      return { kind: 'aborted' }
    })
    await first.run()
    expect(first.prompts[0]?.prompt).toContain('MARKER-STEERING')

    const second = createHandoffHarness(
      { policy: 'continue' },
      { ...options, database: first.database }
    )
    second.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    await second.run()

    expect(manifests(second).at(-1)?.policy.effective).toBe('continue')
    expect(second.prompts.map(({ handle }) => handle)).toEqual(['term-0'])
    expect(second.prompts[0]?.prompt).not.toContain('MARKER-STEERING')
  })
})

describe('an adaptive handoff', () => {
  it('follows the loop rule without advice and advice only when it is given', async () => {
    const harness = createHandoffHarness(
      { policy: 'adaptive' },
      {
        config: { caps: { maxIterations: 5 } },
        checks: [FAIL, FAIL, FAIL, FAIL, FAIL],
        tree: undefined
      }
    )
    harness.deps.handoffs.advice = () =>
      harness.prompts.length === 3 ? { policy: 'clean', reason: 'repeated_failure' } : null

    await harness.run()

    expect(manifests(harness).map(({ policy }) => [policy.effective, policy.reason])).toEqual([
      ['clean', 'first_attempt'],
      ['continue', 'making_progress'],
      ['handoff', 'check_failed_again'],
      ['clean', 'recommended'],
      ['handoff', 'check_failed_again']
    ])
  })
})
