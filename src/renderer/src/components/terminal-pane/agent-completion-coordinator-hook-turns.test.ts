import { describe, expect, it, vi } from 'vitest'
import {
  createCoordinatorRig,
  createDeferred,
  createInspectedHost,
  feedHookStatuses,
  flushAsyncTicks,
  HOOK_DONE_QUIET_MS,
  hookStatus,
  processResult,
  useAgentCompletionCoordinatorLifecycle
} from './agent-completion-coordinator-test-harness'
import type { AgentCompletionCoordinator } from './agent-completion-coordinator-types'
import type { RuntimeTerminalProcessInspection } from '@/runtime/runtime-terminal-inspection'
import { normalizeHookPayload } from '../../../../shared/agent-hook-listener'
import { createHookListenerState } from '../../../../shared/agent-hook-listener/listener-state'
import { makePaneKey } from '../../../../shared/stable-pane-id'

const hookMeta = (agentStatus: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  expect.objectContaining({
    source: 'hook',
    ...extra,
    agentStatus: expect.objectContaining(agentStatus)
  })

describe('agent completion coordinator', () => {
  useAgentCompletionCoordinatorLifecycle()

  describe('attention pauses', () => {
    const fix = { prompt: 'fix the bug' }

    it('does not dispatch completion when waiting states arrive mid-turn', () => {
      const { coordinator, dispatchCompletion, dispatchAttention } = createCoordinatorRig()

      // 'waiting' (e.g. a PermissionRequest) is mid-turn, not a completion.
      feedHookStatuses(
        coordinator,
        hookStatus('working', 'cursor', fix),
        hookStatus('waiting', 'cursor', { ...fix, toolName: 'Shell', toolInput: 'pnpm test' }),
        hookStatus('working', 'cursor', {
          ...fix,
          toolName: 'Read',
          toolInput: '/repo/src/app.ts'
        }),
        hookStatus('waiting', 'cursor', { ...fix, toolName: 'Shell', toolInput: 'git status' })
      )
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).not.toHaveBeenCalled()
      expect(dispatchAttention).toHaveBeenCalledTimes(2)
      expect(dispatchAttention).toHaveBeenLastCalledWith(
        'cursor',
        hookMeta({ state: 'waiting', agentType: 'cursor', toolInput: 'git status' })
      )
    })

    it('does not dispatch completion when a blocked state arrives mid-turn', () => {
      const { coordinator, dispatchCompletion, dispatchAttention } = createCoordinatorRig()

      // 'blocked' (e.g. a Copilot elicitation dialog) is mid-turn, not a completion.
      feedHookStatuses(
        coordinator,
        hookStatus('working', 'copilot', fix),
        hookStatus('blocked', 'copilot', { ...fix, toolName: 'Shell', toolInput: 'npm install' })
      )
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).not.toHaveBeenCalled()
      expect(dispatchAttention).toHaveBeenCalledExactlyOnceWith(
        'copilot',
        hookMeta({ state: 'blocked', agentType: 'copilot', toolInput: 'npm install' })
      )
    })

    it('cancels a pending done timer when a waiting state arrives before the quiet window', () => {
      const { coordinator, dispatchCompletion, dispatchAttention } = createCoordinatorRig()

      feedHookStatuses(
        coordinator,
        hookStatus('working', 'cursor', fix),
        hookStatus('done', 'cursor', { ...fix, lastAssistantMessage: 'Done.' })
      )
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(true)

      // A permission/elicitation pause arrives before the 1.5s quiet window
      // expires; it must cancel the pending 'done' so no completion fires.
      coordinator.observeHookStatus(
        hookStatus('waiting', 'cursor', { ...fix, toolName: 'Shell', toolInput: 'pnpm test' })
      )
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(false)
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).not.toHaveBeenCalled()
      expect(dispatchAttention).toHaveBeenCalledExactlyOnceWith(
        'cursor',
        hookMeta({ state: 'waiting', agentType: 'cursor', toolInput: 'pnpm test' })
      )
    })

    it('still dispatches completion on done after an intervening waiting state in the same turn', () => {
      const { coordinator, dispatchCompletion, dispatchAttention } = createCoordinatorRig()

      // Realistic flow: the agent pauses for a permission prompt mid-turn, resumes,
      // then genuinely finishes. The intervening attention state must surface as
      // attention only and must not suppress the final completion. This fails if
      // 'waiting' is treated as a completion state (issue #5698).
      feedHookStatuses(
        coordinator,
        hookStatus('working', 'cursor', fix),
        hookStatus('waiting', 'cursor', { ...fix, toolName: 'Shell', toolInput: 'pnpm test' }),
        hookStatus('working', 'cursor', fix),
        hookStatus('done', 'cursor', { ...fix, lastAssistantMessage: 'Done.' })
      )
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchAttention).toHaveBeenCalledTimes(1)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    it('dispatches a Codex attention notification immediately, like every other agent', () => {
      // Why: Codex used to debounce this behind a 1.5s window to hide auto-approved
      // pauses. The hook listener now classifies a reviewer-owned approval as
      // `working` at write time, so a Codex `waiting` that reaches here is a real
      // prompt and must notify at once (#21389).
      const { coordinator, dispatchAttention, dispatchHookLifecycle } = createCoordinatorRig()

      feedHookStatuses(
        coordinator,
        hookStatus('working', 'codex', fix),
        hookStatus('waiting', 'codex', {
          ...fix,
          toolName: 'exec_command',
          toolInput: 'apply patch'
        })
      )

      expect(dispatchHookLifecycle).toHaveBeenCalledWith(
        expect.objectContaining({ state: 'waiting', agentType: 'codex' })
      )
      expect(dispatchAttention).toHaveBeenCalledExactlyOnceWith(
        'codex',
        hookMeta({ state: 'waiting', agentType: 'codex', toolInput: 'apply patch' })
      )
      // No Codex-only timer is armed any more.
      expect(vi.getTimerCount()).toBe(0)
    })

    it('notifies the Codex pause and the completion that ends the same turn', () => {
      const { coordinator, dispatchAttention, dispatchCompletion } = createCoordinatorRig()

      feedHookStatuses(
        coordinator,
        hookStatus('working', 'codex', fix),
        hookStatus('waiting', 'codex', { ...fix, toolName: 'exec_command' })
      )
      expect(dispatchAttention).toHaveBeenCalledTimes(1)

      coordinator.observeHookStatus(hookStatus('done', 'codex', fix))
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
      expect(dispatchAttention).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('settles foreground misses after Codex pauses before reporting a sustained exit', async () => {
      // Why: a real attention hook is positive liveness evidence even when the
      // local process table briefly misses the foreground agent during handoff.
      const host = createInspectedHost('codex')
      const { coordinator, dispatchAttention, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: host.inspect
      })
      const advance = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms)
        await flushAsyncTicks()
      }

      coordinator.startProcessTracking()
      await advance(2_000)

      host.show(null)
      await advance(1_000)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      coordinator.observeHookStatus(
        hookStatus('waiting', 'codex', {
          prompt: 'apply patch',
          toolName: 'exec_command',
          toolInput: 'rm -rf build'
        })
      )
      expect(dispatchAttention).toHaveBeenCalledTimes(1)

      await advance(2_000)

      expect(dispatchAttention).toHaveBeenCalledTimes(1)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      await advance(1_000)

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('codex', {
        source: 'process-exit',
        quietedHookDone: false,
        terminalIdleConfirmed: true
      })
    })

    it('notifies a Codex pause even when the pane stops being live right after it', () => {
      // Why: the removed quiet window re-checked isLive() when it expired, so a
      // genuine prompt on a pane that went non-live inside the window was dropped.
      let live = true
      const { coordinator, dispatchAttention } = createCoordinatorRig({ isLive: () => live })

      feedHookStatuses(
        coordinator,
        hookStatus('working', 'codex', fix),
        hookStatus('waiting', 'codex', { ...fix, toolName: 'exec_command' })
      )
      expect(dispatchAttention).toHaveBeenCalledTimes(1)

      live = false
      vi.advanceTimersByTime(5_000)

      expect(dispatchAttention).toHaveBeenCalledTimes(1)
    })
  })

  describe('hook done quiet window', () => {
    const goal = { prompt: 'run the goal' }
    const mission = { prompt: 'run the mission' }

    it('cancels a hook completion when the same turn resumes work before the quiet window', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      feedHookStatuses(
        coordinator,
        hookStatus('working', 'codex', goal),
        hookStatus('done', 'codex', goal)
      )
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(true)
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS - 1)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      coordinator.observeHookStatus(hookStatus('working', 'codex', goal))
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(false)
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      coordinator.observeHookStatus(hookStatus('done', 'codex', goal))
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith(
        'codex',
        hookMeta(
          { state: 'done', prompt: 'run the goal', agentType: 'codex' },
          { quietedHookDone: true }
        )
      )
    })

    it('cancels a hook completion when title tracking observes resumed work before quiet', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      feedHookStatuses(
        coordinator,
        hookStatus('working', 'codex', goal),
        hookStatus('done', 'codex', goal)
      )
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(true)

      coordinator.observeTitleWorking()
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(false)
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).not.toHaveBeenCalled()
    })

    it.each(['pi', 'omp'])(
      'defers a %s milestone done without prior working through the quiet window',
      (agentType) => {
        const { coordinator, dispatchCompletion } = createCoordinatorRig()

        // Pi/OMP emit agent_end ('done') between milestones with no prior 'working';
        // the done must wait out the quiet window instead of firing immediately.
        coordinator.observeHookStatus(hookStatus('done', agentType, mission))
        expect(coordinator.hasPendingHookDoneCompletion()).toBe(true)
        vi.advanceTimersByTime(HOOK_DONE_QUIET_MS - 1)
        expect(dispatchCompletion).not.toHaveBeenCalled()

        vi.advanceTimersByTime(1)
        expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith(
          agentType,
          expect.objectContaining({ source: 'hook', quietedHookDone: true })
        )
      }
    )

    it('suppresses a Pi milestone done when work resumes before the quiet window', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      coordinator.observeHookStatus(hookStatus('done', 'pi', mission))
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(true)

      // Pi resumes (a tool_call mapped to 'working') before the window elapses,
      // which must cancel the premature "finished".
      coordinator.observeHookStatus(hookStatus('working', 'pi', mission))
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(false)
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).not.toHaveBeenCalled()
    })

    it('still dispatches a Codex done-without-prior-working immediately', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      // Codex only emits 'done' at turn end, so it must keep its immediate dispatch.
      coordinator.observeHookStatus(hookStatus('done', 'codex', { prompt: 'fix the bug' }))

      expect(coordinator.hasPendingHookDoneCompletion()).toBe(false)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    it('still fires a pending Pi done when process inspection sees the agent exit first', async () => {
      // Why: a process-exit probe landing inside the quiet window must not tear
      // down agent evidence, or the pending hook 'done' would be silently dropped.
      const host = createInspectedHost('pi')
      const { coordinator, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: host.inspect
      })

      coordinator.startProcessTracking()
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()

      coordinator.observeHookStatus(hookStatus('done', 'pi', mission))
      expect(coordinator.hasPendingHookDoneCompletion()).toBe(true)

      // The agent process disappears mid-window; the cadence poll must not drop
      // the pending completion.
      host.show(null)
      vi.advanceTimersByTime(750)
      await flushAsyncTicks()
      expect(dispatchCompletion).not.toHaveBeenCalled()

      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith(
        'pi',
        expect.objectContaining({ source: 'hook' })
      )
    })

    it('notifies once after a Cursor tool-heavy turn, not on each shell hook', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()
      const turn = { prompt: 'fix the bug' }
      const tool = (toolName: string, toolInput: string) =>
        hookStatus('working', 'cursor', { ...turn, toolName, toolInput })

      feedHookStatuses(
        coordinator,
        hookStatus('working', 'cursor', turn),
        tool('Shell', 'pnpm test'),
        tool('Read', '/repo/src/app.ts'),
        tool('Shell', 'git status')
      )

      expect(dispatchCompletion).not.toHaveBeenCalled()

      coordinator.observeHookStatus(
        hookStatus('done', 'cursor', { ...turn, lastAssistantMessage: 'Fixed.' })
      )
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })
  })

  describe('hook and title precedence', () => {
    it('suppresses same-turn title completion after a hook completion already notified', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      feedHookStatuses(coordinator, hookStatus('working'), hookStatus('done'))
      coordinator.observeClassifiedTitleCompletion('codex done')
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith(
        'codex',
        hookMeta({ state: 'done', agentType: 'codex' }, { quietedHookDone: true })
      )
    })

    it('ignores stale working title state after a hook completion already notified', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      coordinator.observeHookStatus(hookStatus('done'))
      coordinator.observeTitle('⠋ codex')
      coordinator.observeTitle('codex done')

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('codex')
    })

    it('suppresses delayed title completion after process inspection changes sessions', async () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: createInspectedHost('codex').inspect
      })

      coordinator.observeHookStatus(hookStatus('done'))
      coordinator.startProcessTracking()
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()
      coordinator.observeClassifiedTitleCompletion('codex done')

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('codex')
    })

    it('suppresses late process-exit backstop after process inspection follows hook completion', async () => {
      const host = createInspectedHost('codex')
      const { coordinator, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: host.inspect
      })

      coordinator.observeHookStatus(hookStatus('done'))
      coordinator.startProcessTracking()
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()
      host.show(null)
      vi.advanceTimersByTime(750)
      await flushAsyncTicks()

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('codex')
    })

    it('suppresses process-exit of the notified agent and of its idle relaunch', async () => {
      const dispatchCompletion = vi.fn()
      const { coordinator: hookCoordinator } = createCoordinatorRig({
        inspectProcess: createInspectedHost(null).inspect,
        dispatchCompletion
      })
      const say = { prompt: 'say OK only' }

      feedHookStatuses(
        hookCoordinator,
        hookStatus('working', 'codex', say),
        hookStatus('done', 'codex', { ...say, stateStartedAt: 1_700_000_000_000 })
      )
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      const host = createInspectedHost('codex')
      const { coordinator: processCoordinator } = createCoordinatorRig({
        inspectProcess: host.inspect,
        dispatchCompletion
      })
      const exitToShell = async () => {
        host.show('zsh', false)
        await vi.advanceTimersByTimeAsync(3_000)
        await flushAsyncTicks()
      }

      processCoordinator.startProcessTracking()
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()
      await exitToShell()

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      host.show('codex')
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()
      await exitToShell()

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      // A relaunch that starts a turn and dies before its done hook still notifies.
      host.show('codex')
      await vi.advanceTimersByTimeAsync(5_000)
      await flushAsyncTicks()
      hookCoordinator.observeHookStatus(
        hookStatus('working', 'codex', {
          prompt: 'say OK again',
          stateStartedAt: 1_700_000_100_000
        })
      )
      host.show('zsh', false)
      await vi.advanceTimersByTimeAsync(30_000)
      await flushAsyncTicks()

      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
    })

    it('keeps duplicate done-only hooks inside replay guard suppressed after process inspection', async () => {
      const inspection = createDeferred<RuntimeTerminalProcessInspection>()
      const { coordinator, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: vi.fn(() => inspection.promise)
      })

      coordinator.startProcessTracking()
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()
      coordinator.observeHookStatus(hookStatus('done'))
      inspection.resolve(processResult('codex'))
      await flushAsyncTicks()
      coordinator.observeHookStatus(hookStatus('done'))

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    it('can require a fresh working signal after completion state reset', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      coordinator.observeHookStatus(hookStatus('done'))
      coordinator.resetCompletionState({ requireFreshWorking: true })
      coordinator.observeClassifiedTitleCompletion('codex done')
      coordinator.observeHookStatus(hookStatus('done'))
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      feedHookStatuses(coordinator, hookStatus('working'), hookStatus('done'))
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
    })

    it('ignores process inspections that resolve after completion state reset', async () => {
      const inspection = createDeferred<RuntimeTerminalProcessInspection>()
      const { coordinator, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: vi.fn(() => inspection.promise)
      })

      coordinator.startProcessTracking()
      vi.advanceTimersByTime(2_000)
      coordinator.resetCompletionState({ requireFreshWorking: true })
      inspection.resolve(processResult('codex'))
      await flushAsyncTicks()
      coordinator.observeTitle('⠋ experimental-agent-observability')
      coordinator.observeTitle('experimental-agent-observability')

      expect(dispatchCompletion).not.toHaveBeenCalled()
    })

    it('starts a fresh pending-title inspection after stale inspection resolves', async () => {
      const first = createDeferred<RuntimeTerminalProcessInspection>()
      const second = createDeferred<RuntimeTerminalProcessInspection>()
      const inspectProcess = vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
      const { coordinator, dispatchCompletion } = createCoordinatorRig({ inspectProcess })

      coordinator.startProcessTracking()
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()
      coordinator.resetCompletionState({ requireFreshWorking: true })
      coordinator.observeTitle('⠋ experimental-agent-observability')
      coordinator.observeTitle('experimental-agent-observability')
      first.resolve(processResult('codex'))
      await flushAsyncTicks()
      vi.advanceTimersByTime(2_000)
      await flushAsyncTicks()
      second.resolve(processResult('codex'))
      await flushAsyncTicks()

      expect(inspectProcess).toHaveBeenCalledTimes(2)
      expect(dispatchCompletion).toHaveBeenCalledWith('experimental-agent-observability')
    })
  })

  describe('completion replay guard', () => {
    const turnAt = (
      state: 'working' | 'done',
      prompt: string,
      offsetSeconds: number
    ): ReturnType<typeof hookStatus> =>
      hookStatus(state, 'codex', {
        prompt,
        stateStartedAt: 1_700_000_000_000 + offsetSeconds * 1_000
      })

    it('allows later done-only hook completions from the same long-lived process', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      feedHookStatuses(
        coordinator,
        turnAt('done', 'first task', 0),
        turnAt('done', 'first task', 0)
      )
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(1_000)
      coordinator.observeHookStatus(turnAt('done', 'second task', 10))

      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
    })

    it('suppresses delayed replays of the same hook completion snapshot', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()
      const completion = turnAt('done', 'same task', 0)

      coordinator.observeHookStatus(completion)
      vi.advanceTimersByTime(5_000)
      coordinator.observeHookStatus(completion)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    it('suppresses the same hook completion replay after fresh work starts', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()
      const completedTurn = turnAt('done', 'same task', 0)

      coordinator.observeHookStatus(completedTurn)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      coordinator.observeHookStatus(turnAt('working', 'next task', 10))
      vi.advanceTimersByTime(5_000)
      coordinator.observeHookStatus(completedTurn)
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      coordinator.observeHookStatus(turnAt('done', 'next task', 20))
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
    })

    it('suppresses same-agent title replay after hook-backed fresh work starts', () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig()

      feedHookStatuses(
        coordinator,
        turnAt('working', 'same task', 0),
        turnAt('done', 'same task', 10)
      )
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      coordinator.observeHookStatus(turnAt('working', 'next task', 20))
      coordinator.observeClassifiedTitleCompletion('Codex done')

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      coordinator.observeHookStatus(turnAt('done', 'next task', 30))
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
    })

    it.each([
      {
        title:
          'suppresses stale title completion replay after a pane remount until fresh work appears',
        complete: (coordinator: AgentCompletionCoordinator) => {
          coordinator.observeTitleWorking()
          coordinator.observeClassifiedTitleCompletion('Codex done')
        }
      },
      {
        title: 'suppresses stale title completion replay after a hook completion remount',
        complete: (coordinator: AgentCompletionCoordinator) => {
          feedHookStatuses(
            coordinator,
            turnAt('working', 'ship it', 0),
            turnAt('done', 'ship it', 10)
          )
          vi.advanceTimersByTime(5_000)
        }
      }
    ])('$title', ({ complete }) => {
      const dispatchCompletion = vi.fn()
      const { coordinator: first } = createCoordinatorRig({ dispatchCompletion })

      complete(first)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
      first.dispose()

      const { coordinator: remounted } = createCoordinatorRig({ dispatchCompletion })

      remounted.observeClassifiedTitleCompletion('Codex done')
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      remounted.observeTitleWorking()
      remounted.observeClassifiedTitleCompletion('Codex done')
      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
    })
  })

  // Why: STA-4119's second complaint is the missing completion notification. This drives the REAL
  // hook listener and feeds its real output into the REAL coordinator, rather than hand-writing a
  // payload — the whole question is whether the two layers actually agree about a monitoring turn.
  describe('completion notification when a lead turn ends into monitoring', () => {
    const PANE = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
    const RUNNING_SHELL = {
      id: 'shell-1',
      type: 'shell',
      status: 'running',
      description: 'Run the dev server',
      command: 'pnpm dev'
    }

    function hookPayload(
      state: ReturnType<typeof createHookListenerState>,
      payload: Record<string, unknown>
    ) {
      const parsed = normalizeHookPayload(
        state,
        'claude',
        { paneKey: PANE, payload },
        'production'
      )?.payload
      if (!parsed) {
        throw new Error('listener produced no payload')
      }
      // The hook server stamps stateStartedAt on the way to the renderer.
      return { ...parsed, stateStartedAt: 1_700_000_000_000 }
    }

    function monitoringRig() {
      const listener = createHookListenerState()
      const rig = createCoordinatorRig({ paneKey: PANE })
      const emit = (payload: Record<string, unknown>) =>
        rig.coordinator.observeHookStatus(hookPayload(listener, payload))
      return { ...rig, listener, emit }
    }

    const START = { hook_event_name: 'UserPromptSubmit', prompt: 'start the dev server' }

    it('announces completion when the turn ends but the pane stays working for a background shell', () => {
      const { coordinator, listener, emit, dispatchCompletion, dispatchHookLifecycle } =
        monitoringRig()

      emit(START)
      const monitoring = hookPayload(listener, {
        hook_event_name: 'Stop',
        background_tasks: [RUNNING_SHELL]
      })

      // Precondition: the pane really is in the monitoring state, not done.
      expect(monitoring).toMatchObject({ state: 'working', workingMode: 'monitoring' })
      expect(typeof monitoring.turnCompletedAt).toBe('number')

      coordinator.observeHookStatus(monitoring)

      // Why: the announcement is a synthesized `done` while the reported row stays `working` —
      // the notification follows the TURN boundary, not the rendered state.
      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith(
        'claude',
        hookMeta({ state: 'done' })
      )
      // Why: announce only. Running pane lifecycle here would settle a pane that is still working.
      expect(dispatchHookLifecycle).not.toHaveBeenCalledWith(
        expect.objectContaining({ state: 'done' })
      )
    })

    it('does not announce twice when the background shell later clears to done', () => {
      const { emit, dispatchCompletion } = monitoringRig()

      emit(START)
      emit({ hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] })
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      // The shell exits; the same turn's all-clear must not re-announce.
      emit({ hook_event_name: 'PostToolUse', tool_name: 'KillShell', background_tasks: [] })

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    it('does not announce mid-turn while the agent is still working in the foreground', () => {
      const { emit, dispatchCompletion } = monitoringRig()

      emit({ hook_event_name: 'UserPromptSubmit', prompt: 'do the thing' })
      emit({ hook_event_name: 'PreToolUse', tool_name: 'Bash' })

      expect(dispatchCompletion).not.toHaveBeenCalled()
    })
  })
})
