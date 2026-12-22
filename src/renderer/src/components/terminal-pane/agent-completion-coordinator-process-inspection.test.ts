import { describe, expect, it, vi } from 'vitest'
import { getAgentCompletionCoordinatorIdentityCountForTest } from './agent-completion-coordinator'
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
import type { AgentCompletionCoordinatorOptions } from './agent-completion-coordinator-types'
import type { RuntimeTerminalProcessInspection } from '@/runtime/runtime-terminal-inspection'

type Overrides = Partial<AgentCompletionCoordinatorOptions>

const EXIT_META = {
  source: 'process-exit',
  quietedHookDone: false,
  terminalIdleConfirmed: true
}
const CWD_TITLE = '/tmp/quirky-e2e-repo'
const GENERIC_TITLE = 'experimental-agent-observability'

/** A rig whose host inspection answers follow `host.show`. */
function createPolledRig(foreground: string | null, overrides: Overrides = {}) {
  const host = createInspectedHost(foreground)
  const rig = createCoordinatorRig({ inspectProcess: host.inspect, ...overrides })
  return { ...rig, host, inspectProcess: host.inspect }
}

async function advanceAndFlush(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms)
  await flushAsyncTicks()
}

describe('agent completion coordinator', () => {
  useAgentCompletionCoordinatorLifecycle()

  describe('cadence', () => {
    it('does not schedule cadence process inspections for hidden idle panes', () => {
      const { coordinator, inspectProcess } = createPolledRig(null, {
        shouldPollProcessCadence: () => false
      })

      coordinator.startProcessTracking()
      vi.advanceTimersByTime(10_000)

      expect(inspectProcess).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })

    // Why: regression guard for the hidden-pane throttle (follow-up to #6288 /
    // PR #6667). A hidden pane with a live agent kept polling the OS process
    // table at full 750ms cadence purely as a backstop, wasting idle CPU on
    // shared SSH relays. It now polls at the 3s hidden cadence. Pre-fix this
    // counted ~78 inspections over 60s; post-fix ~20. The assertion fails on the
    // pre-fix code (>25) and passes after, so it locks in the reduction.
    // ~60_000 / 3_000 = 20 hidden, ~60_000 / 750 = 78 visible (jitter pinned via Math.random);
    // the hidden throttle must not regress visible panes.
    it.each([
      {
        title: 'throttles a hidden agent pane to the 3s backstop cadence over a 60s window',
        visible: false,
        atLeast: 15,
        atMost: 25
      },
      {
        title: 'keeps a visible agent pane at full 750ms cadence over a 60s window',
        visible: true,
        atLeast: 70,
        atMost: Number.POSITIVE_INFINITY
      }
    ])('$title', async ({ visible, atLeast, atMost }) => {
      const { coordinator, inspectProcess } = createPolledRig('codex', {
        shouldPollProcessCadence: () => visible
      })

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      await vi.advanceTimersByTimeAsync(60_000)

      expect(inspectProcess.mock.calls.length).toBeGreaterThanOrEqual(atLeast)
      expect(inspectProcess.mock.calls.length).toBeLessThanOrEqual(atMost)
    })

    it('re-arms full cadence immediately when a throttled hidden pane becomes visible', async () => {
      let visible = false
      const { coordinator, inspectProcess } = createPolledRig('codex', {
        shouldPollProcessCadence: () => visible
      })

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      // First hidden poll runs and arms the next 3s backstop timer.
      await vi.advanceTimersByTimeAsync(3_000)
      const callsBeforeFlip = inspectProcess.mock.calls.length
      expect(callsBeforeFlip).toBeGreaterThanOrEqual(1)

      // 600ms into the 3s hidden interval: no new inspection yet.
      await vi.advanceTimersByTimeAsync(600)
      expect(inspectProcess.mock.calls.length).toBe(callsBeforeFlip)

      // Becoming visible (lifecycle calls startProcessTracking) must drop the slow
      // pending timer and re-arm at full cadence rather than wait out the ~2.4s left.
      visible = true
      coordinator.startProcessTracking()
      await vi.advanceTimersByTimeAsync(900)

      expect(inspectProcess.mock.calls.length).toBeGreaterThan(callsBeforeFlip)
    })
  })

  describe('process exit', () => {
    it('still detects an unannounced process exit while hidden, at the slower cadence', async () => {
      const { coordinator, host, dispatchCompletion } = createPolledRig('codex', {
        shouldPollProcessCadence: () => false
      })

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      await vi.advanceTimersByTimeAsync(3_000)

      // Agent exits with no completion title/hook — only the poll can notice.
      host.show(null)
      // First idle sample requires a repeat before announcing (no dispatch yet).
      await vi.advanceTimersByTimeAsync(3_000)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      // Second idle sample confirms the exit ~2 hidden polls (~6s) after it happened.
      await vi.advanceTimersByTimeAsync(3_000)
      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('codex', EXIT_META)
    })

    it('clears process evidence after agent exit so later non-agent spinner titles do not notify', async () => {
      const { coordinator, host, dispatchCompletion } = createPolledRig('codex')

      coordinator.startProcessTracking()
      await advanceAndFlush(2_000)

      coordinator.observeTitle('⠋ codex')
      coordinator.observeTitle('codex done')
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      host.show('zsh')
      await advanceAndFlush(750)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      dispatchCompletion.mockClear()
      coordinator.observeTitle(`⠋ ${GENERIC_TITLE}`)
      coordinator.observeTitle(GENERIC_TITLE)
      await flushAsyncTicks()

      expect(dispatchCompletion).not.toHaveBeenCalled()
    })

    it('does not dispatch process-exit while an agent terminal still has child processes', async () => {
      const { coordinator, host, dispatchCompletion } = createPolledRig('codex')

      coordinator.startProcessTracking()
      await advanceAndFlush(2_000)

      host.show('zsh', true)
      await advanceAndFlush(750)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      host.show('zsh', false)
      for (const ms of [750, 750]) {
        await advanceAndFlush(ms)
        expect(dispatchCompletion).not.toHaveBeenCalled()
      }

      await advanceAndFlush(1_500)
      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('codex', EXIT_META)
    })

    it.each([
      {
        label: 'client-only uncertainty',
        unavailable: {
          foregroundProcess: null,
          hasChildProcesses: false,
          verdict: 'unverifiable',
          reason: 'transport_loss'
        } satisfies RuntimeTerminalProcessInspection
      },
      {
        label: 'host child-process uncertainty',
        unavailable: {
          foregroundProcess: '/bin/zsh',
          hasChildProcesses: false,
          childProcessEvidence: 'unverifiable'
        } satisfies RuntimeTerminalProcessInspection
      }
    ])('resets exit confirmation across $label', async ({ unavailable }) => {
      const { coordinator, host, dispatchCompletion } = createPolledRig('codex')

      coordinator.startProcessTracking()
      await vi.advanceTimersByTimeAsync(2_000)
      host.show(null, false)
      await vi.advanceTimersByTimeAsync(750)
      host.answer(unavailable)
      await vi.advanceTimersByTimeAsync(750)
      host.show(null, false)

      // Unavailable evidence resets the exit candidate, so the next idle sample
      // begins a fresh settle interval instead of completing the earlier one.
      await vi.advanceTimersByTimeAsync(1_500)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(2_250)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    const lostTransport = {
      foregroundProcess: null,
      hasChildProcesses: false,
      verdict: 'unverifiable',
      reason: 'transport_loss'
    } satisfies RuntimeTerminalProcessInspection

    it('keeps hook working evidence across unavailable inspections', async () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: vi.fn(async () => lostTransport)
      })

      coordinator.startProcessTracking()
      coordinator.observeHookStatus(hookStatus('working'))
      await vi.advanceTimersByTimeAsync(2_000)
      coordinator.observeHookStatus(hookStatus('done'))

      expect(dispatchCompletion).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(HOOK_DONE_QUIET_MS)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    it('keeps explicit-title evidence across unavailable inspections', async () => {
      const { coordinator, dispatchCompletion } = createCoordinatorRig({
        inspectProcess: vi.fn(async () => lostTransport)
      })

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      await vi.advanceTimersByTimeAsync(2_000)
      coordinator.observeClassifiedTitleCompletion('done')

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('done')
    })

    it('does not mark an agent-to-agent process replacement as terminal idle', async () => {
      const { coordinator, host, dispatchCompletion } = createPolledRig('codex')

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      await vi.advanceTimersByTimeAsync(2_000)

      host.show('claude')
      await vi.advanceTimersByTimeAsync(750)

      expect(dispatchCompletion).toHaveBeenCalledWith('codex', {
        source: 'process-exit',
        quietedHookDone: false
      })
    })

    it('suppresses replacement completion before coordinator state mutation', async () => {
      const { coordinator, host, dispatchCompletion } = createPolledRig('codex', {
        shouldSuppressProcessReplacementCompletion: () => true
      })

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      await vi.advanceTimersByTimeAsync(2_000)

      host.show('claude')
      await vi.advanceTimersByTimeAsync(750)
      expect(dispatchCompletion).not.toHaveBeenCalled()

      coordinator.observeTitle('Claude done')
      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('Claude done')
    })

    it('suppresses confirmed process exit when the owner vetoes the exited process', async () => {
      const shouldSuppressConfirmedProcessExitCompletion = vi.fn(() => true)
      const { coordinator, host, dispatchCompletion } = createPolledRig('codex', {
        shouldSuppressConfirmedProcessExitCompletion
      })

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      await vi.advanceTimersByTimeAsync(2_000)

      host.show(null)
      await vi.advanceTimersByTimeAsync(3_000)

      expect(shouldSuppressConfirmedProcessExitCompletion).toHaveBeenCalledWith({
        agent: 'codex',
        processName: 'codex'
      })
      expect(dispatchCompletion).not.toHaveBeenCalled()
    })
  })

  describe('process-exit turn boundary', () => {
    async function advanceAsync(ms: number): Promise<void> {
      await vi.advanceTimersByTimeAsync(ms)
      await flushAsyncTicks()
    }

    // The pane's own lane confirms an agent process exit and notifies for it.
    async function notifyProcessExit() {
      const {
        coordinator: ptyLane,
        host,
        dispatchCompletion
      } = createPolledRig('opencode', { statusLane: 'pty' })
      ptyLane.startProcessTracking()
      await advanceAsync(2_000)
      host.show('zsh', false)
      await advanceAsync(3_000)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
      return { ptyLane, host }
    }

    const createHookLane = () => createPolledRig(null, { statusLane: 'hook' })
    const opencode = (state: 'working' | 'done', stateStartedAt: number, prompt = '') =>
      hookStatus(state, 'opencode', { prompt, stateStartedAt })

    it('still treats a hook Done with no new turn as the exited process completion', async () => {
      const { ptyLane } = await notifyProcessExit()
      const { coordinator: hookLane, dispatchCompletion } = createHookLane()
      hookLane.observeHookStatus(opencode('done', 1_700_000_000_000))
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).not.toHaveBeenCalled()
      ptyLane.dispose()
      hookLane.dispose()
    })

    it('notifies later hook turns after an unreported process exit in the same pane', async () => {
      // Status turned off for the exited agent (or an idle client quit), so no hook reported it.
      const { ptyLane, host } = await notifyProcessExit()

      // A later agent in the same pane reports its turns through hooks only.
      host.show('opencode')
      await advanceAsync(2_000)
      const { coordinator: hookLane, dispatchCompletion } = createHookLane()
      const prompt = 'Reply with the single word pong.'
      for (const turnStartedAt of [1_700_000_000_000, 1_700_000_100_000]) {
        feedHookStatuses(
          hookLane,
          opencode('working', turnStartedAt, prompt),
          opencode('done', turnStartedAt + 20_000, prompt)
        )
        vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
      }

      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
      ptyLane.dispose()
      hookLane.dispose()
    })
  })

  describe('pending title', () => {
    /** Inspections stay in flight until the test settles them; the first two are handed out once. */
    function createDeferredRig(requests: 'repeat' | 'once-each', overrides: Overrides = {}) {
      const first = createDeferred<RuntimeTerminalProcessInspection>()
      const second = createDeferred<RuntimeTerminalProcessInspection>()
      const inspectProcess = vi.fn<AgentCompletionCoordinatorOptions['inspectProcess']>()
      if (requests === 'repeat') {
        inspectProcess.mockReturnValue(first.promise)
      } else {
        inspectProcess.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
      }
      const rig = createCoordinatorRig({ inspectProcess, ...overrides })
      return { ...rig, first, second, inspectProcess }
    }

    async function settle(
      inspection: { resolve: (value: RuntimeTerminalProcessInspection) => void },
      foreground: string
    ): Promise<void> {
      inspection.resolve(processResult(foreground))
      await flushAsyncTicks()
    }

    it('does not dispatch a cwd title after an explicit agent working title if the shell owns the pane', async () => {
      const { coordinator, dispatchCompletion } = createPolledRig('zsh')

      coordinator.observeTitle('Codex working')
      coordinator.observeTitle(CWD_TITLE)
      await flushAsyncTicks()

      expect(dispatchCompletion).not.toHaveBeenCalled()
    })

    it('does not validate a pending cwd title with an already in-flight inspection', async () => {
      const {
        coordinator,
        dispatchCompletion,
        inspectProcess,
        first: stale,
        second: fresh
      } = createDeferredRig('once-each')

      coordinator.startProcessTracking()
      await advanceAndFlush(2_000)

      coordinator.observeTitle('Codex working')
      coordinator.observeTitle(CWD_TITLE)
      await settle(stale, 'codex')

      expect(inspectProcess).toHaveBeenCalledTimes(2)
      expect(dispatchCompletion).not.toHaveBeenCalledWith(CWD_TITLE)

      await settle(fresh, 'zsh')

      expect(dispatchCompletion).not.toHaveBeenCalledWith(CWD_TITLE)
    })

    async function replacePendingTitle(firstAnswer: string) {
      const rig = createDeferredRig('once-each')
      rig.coordinator.observeTitle('Codex working')
      rig.coordinator.observeTitle('/tmp/title-a')
      await flushAsyncTicks()

      rig.coordinator.observeTitle('Codex working')
      rig.coordinator.observeTitle('/tmp/title-b')
      await settle(rig.first, firstAnswer)

      expect(rig.inspectProcess).toHaveBeenCalledTimes(2)
      expect(rig.dispatchCompletion).not.toHaveBeenCalledWith('/tmp/title-b')
      return rig
    }

    it('does not validate a replaced pending title with an older pending-title inspection', async () => {
      const { second, dispatchCompletion } = await replacePendingTitle('codex')

      await settle(second, 'zsh')

      expect(dispatchCompletion).not.toHaveBeenCalledWith('/tmp/title-b')
    })

    it('does not drop a replaced pending title from an older non-agent inspection', async () => {
      const { second, dispatchCompletion } = await replacePendingTitle('zsh')

      await settle(second, 'codex')

      expect(dispatchCompletion).toHaveBeenCalledWith('/tmp/title-b')
    })

    it('does not dispatch a pending cwd title when process inspection fails', async () => {
      const { coordinator, dispatchCompletion, first: inspection } = createDeferredRig('repeat')

      coordinator.observeTitle('Codex working')
      coordinator.observeTitle(CWD_TITLE)
      inspection.reject(new Error('inspection failed'))
      await flushAsyncTicks()

      expect(dispatchCompletion).not.toHaveBeenCalled()
    })

    it('prefers a later explicit completion title over a pending cwd title', async () => {
      const { coordinator, dispatchCompletion, first: inspection } = createDeferredRig('repeat')

      coordinator.observeTitle('Codex working')
      coordinator.observeTitle(CWD_TITLE)
      coordinator.observeTitle('Codex done')
      await settle(inspection, 'zsh')

      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('Codex done')
    })

    it('still dispatches a generic completion title after process inspection confirms an agent', async () => {
      const { coordinator, dispatchCompletion } = createPolledRig('codex')

      coordinator.observeTitle('Codex working')
      coordinator.observeTitle('Fix flaky e2e tests')
      await flushAsyncTicks()

      expect(dispatchCompletion).toHaveBeenCalledWith('Fix flaky e2e tests')
    })

    it('keeps a generic title completion pending long enough for the first remote inspection', async () => {
      const {
        coordinator,
        dispatchCompletion,
        first: inspection
      } = createDeferredRig('repeat', { getPtyId: () => 'remote:terminal-1' })

      coordinator.observeTitle(`⠋ ${GENERIC_TITLE}`)
      coordinator.observeTitle(GENERIC_TITLE)
      vi.advanceTimersByTime(10_500)
      await settle(inspection, 'codex')

      expect(dispatchCompletion).toHaveBeenCalledWith(GENERIC_TITLE)
    })
  })

  // A quiet shell should not trigger foreground-process reads every 2s. Live
  // activity still rearms the hot cadence for promptly detecting agent changes.
  describe('agent completion no-evidence inspection cadence', () => {
    const createRelaxedRig = (foreground: string | null = null, overrides: Overrides = {}) =>
      createPolledRig(foreground, {
        shouldPollProcessCadence: () => true,
        relaxQuietProcessCadence: true,
        ...overrides
      })

    it('bounds a visible idle local pane with no agent evidence to the 15s cadence', async () => {
      const { coordinator, inspectProcess } = createRelaxedRig()

      coordinator.startProcessTracking()
      await vi.advanceTimersByTimeAsync(60_000)

      // 60s / 15s = 4. Pre-fix (2s idle cadence) this was 30.
      expect(inspectProcess).toHaveBeenCalledTimes(4)
    })

    it('starts a bounded hot cadence after output on an evidence-publishing host', async () => {
      const { coordinator, inspectProcess } = createRelaxedRig(null, {
        shouldPollNoEvidenceProcessCadence: () => false
      })

      coordinator.startProcessTracking()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(inspectProcess).not.toHaveBeenCalled()

      coordinator.observeOutputActivity()
      await vi.advanceTimersByTimeAsync(12_000)

      // Output arms 2s polls only for the 10s activity window; silence then
      // disarms the host reads again instead of falling back to a slow timer.
      expect(inspectProcess).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(inspectProcess).toHaveBeenCalledTimes(4)
    })

    it('leaves a hidden noisy pane fully unpolled in the shipped option shape', async () => {
      // Why: production sets no `shouldPollNoEvidenceProcessCadence`, so the
      // activity re-arm has to stay under the visibility/tracking gate — a
      // background `npm run dev` pane must not resume 3s host scans (#6288).
      const { coordinator, inspectProcess } = createRelaxedRig(null, {
        shouldPollProcessCadence: () => false,
        shouldPollNoEvidenceProcessCadence: undefined
      })

      coordinator.startProcessTracking()
      for (let tick = 0; tick < 12; tick += 1) {
        coordinator.observeOutputActivity()
        await vi.advanceTimersByTimeAsync(5_000)
      }

      expect(inspectProcess).not.toHaveBeenCalled()
    })

    it.each([
      {
        title: 'escalates to the hot cadence when PTY output appears mid-interval',
        // Output (e.g. the user launched an agent) must re-arm the idle cadence
        // instead of waiting out the remaining ~1s + another 15s round.
        signal: (rig: ReturnType<typeof createRelaxedRig>) =>
          rig.coordinator.observeOutputActivity()
      },
      {
        title: 'escalates to the hot cadence when a title change appears mid-interval',
        // A generic (non-agent) title change still signals shell activity.
        signal: (rig: ReturnType<typeof createRelaxedRig>) =>
          rig.coordinator.observeTitle('~/projects/app')
      }
    ])('$title', async ({ signal }) => {
      const rig = createRelaxedRig()

      rig.coordinator.startProcessTracking()
      // 14s into the 15s no-evidence interval: nothing has run yet.
      await vi.advanceTimersByTimeAsync(14_000)
      expect(rig.inspectProcess).not.toHaveBeenCalled()

      signal(rig)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(rig.inspectProcess).toHaveBeenCalledTimes(1)
    })

    it('decays back to the 15s cadence when activity stops without agent evidence', async () => {
      const { coordinator, inspectProcess } = createRelaxedRig()

      coordinator.startProcessTracking()
      coordinator.observeOutputActivity()
      // Hot window: 2s cadence while within 10s of the last activity.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(inspectProcess).toHaveBeenCalledTimes(5)

      // No further activity and no evidence: the next 45s allow only the polls
      // armed at the relaxed cadence (t=25s, 40s, 55s).
      await vi.advanceTimersByTimeAsync(45_000)
      expect(inspectProcess).toHaveBeenCalledTimes(8)
    })

    it('keeps cadence disarmed and the done quiet window intact when tracking never starts', async () => {
      // Why: the hook-notification coordinator (agent-hook-completion-notifications)
      // never calls startProcessTracking. Pre-gate, hook evidence armed stub polls
      // whose null inspections cleared workingStatusObserved ~2s later, silently
      // bypassing the designed done quiet window. The gate makes hook-only
      // coordinators purely push-driven: no polls, quiet window preserved.
      const { coordinator, inspectProcess, dispatchCompletion } = createRelaxedRig()

      coordinator.observeHookStatus(hookStatus('working'))
      await vi.advanceTimersByTimeAsync(5_000)
      expect(inspectProcess).not.toHaveBeenCalled()

      coordinator.observeHookStatus(hookStatus('done'))
      expect(dispatchCompletion).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1_500)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    })

    it('does not accelerate the relaxed cadence when inspections keep erroring', async () => {
      const inspectProcess = vi.fn(async () => {
        throw new Error('scan failed')
      })
      const { coordinator } = createRelaxedRig(null, { inspectProcess })

      coordinator.startProcessTracking()
      await vi.advanceTimersByTimeAsync(60_000)

      // The error backoff ceiling (10s) must not undercut the 15s tier: erroring
      // scans would otherwise poll MORE often than healthy ones (15s → 10s).
      expect(inspectProcess).toHaveBeenCalledTimes(4)
    })

    it('keeps a recognized agent on the full active cadence on a costly host', async () => {
      const { coordinator, inspectProcess } = createRelaxedRig('codex')

      coordinator.startProcessTracking()
      coordinator.observeTitle('Codex working')
      await vi.advanceTimersByTimeAsync(60_000)

      // ~60s / 750ms ≈ 78: agent-finish detection must not be relaxed.
      expect(inspectProcess.mock.calls.length).toBeGreaterThanOrEqual(70)
    })

    it('still detects an unannounced agent exit promptly after escalating from the relaxed tier', async () => {
      const { coordinator, host, inspectProcess, dispatchCompletion } = createRelaxedRig()

      coordinator.startProcessTracking()
      // Idle at the relaxed cadence, then an agent starts and prints output.
      await vi.advanceTimersByTimeAsync(20_000)
      host.show('codex')
      coordinator.observeOutputActivity()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(inspectProcess).toHaveBeenCalled()

      // Agent exits with no completion title/hook — only the poll can notice.
      // Two consecutive idle samples at the 750ms active cadence confirm it.
      host.show(null)
      const callsAtExit = inspectProcess.mock.calls.length
      await vi.advanceTimersByTimeAsync(3_000)
      expect(inspectProcess.mock.calls.length).toBeGreaterThan(callsAtExit)
      expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith('codex', EXIT_META)
    })
  })

  // The renderer opts a read into the cheap tier ONLY when it is a self-correcting cadence poll on a
  // local pane. Pending-title reads decide a completion once and remote reads consume evidence, so
  // neither may ask for a capture that omits evidence.
  describe('agent completion steadyState opt-in', () => {
    it.each([
      {
        title: 'marks cadence polls on a local pane as steadyState',
        overrides: { shouldPollProcessCadence: () => true },
        track: true,
        titles: ['Codex working'],
        expected: { steadyState: true }
      },
      {
        title:
          'a pending-title read on a local pane is NOT steadyState: it decides a completion once',
        overrides: { shouldPollProcessCadence: () => false },
        track: false,
        titles: ['Codex working', CWD_TITLE],
        expected: undefined
      },
      {
        title: 'never marks a remote pane as steadyState: remote identity needs evidence',
        overrides: {
          getPtyId: () => 'remote:pty-1',
          isRemotePtyId: () => true,
          getExpectedIncarnationId: () => 'inc-1',
          shouldPollProcessCadence: () => true
        },
        track: true,
        titles: ['Codex working', CWD_TITLE],
        expected: { expectedIncarnationId: 'inc-1' }
      }
    ])('$title', async ({ overrides, track, titles, expected }) => {
      const { coordinator, inspectProcess } = createPolledRig('codex', overrides)
      if (track) {
        coordinator.startProcessTracking()
      }
      for (const title of titles) {
        coordinator.observeTitle(title)
      }
      if (track) {
        vi.advanceTimersByTime(3_000)
      }
      await flushAsyncTicks()

      expect(inspectProcess).toHaveBeenCalled()
      for (const call of inspectProcess.mock.calls as unknown[][]) {
        expect(call[1]).toEqual(expected)
      }
      coordinator.dispose()
    })
  })
})

/**
 * Memory-leak regression: lastCompletionIdentityByPaneKey must not retain an entry
 * per genuinely-torn-down coordinator.
 *
 * `dispatchCompletion` does `lastCompletionIdentityByPaneKey.set(options.paneKey, …)`
 * on every agent completion. `paneKey` is `${tabId}:${leafUUID}` — a never-reused
 * per-pane UUID, so the key space is unbounded. The map is module-scoped on purpose
 * so it survives a live-stream remount (dispose-then-recreate with the same paneKey
 * while the PTY/hook stream stays live). But `dispose()` cleared only local timers
 * and never the map, so on genuine teardown (PTY gone) the identity leaked — one
 * entry per closed pane for the renderer session. The fix evicts on dispose only
 * when the pane is no longer live, preserving the cross-remount dedup.
 */
describe('agent completion coordinator identity map stays bounded (leak regression)', () => {
  useAgentCompletionCoordinatorLifecycle()

  function createPane(paneKey: string, dispatchCompletion = vi.fn()) {
    const live = { value: true }
    const { coordinator } = createCoordinatorRig({
      paneKey,
      dispatchCompletion,
      isLive: () => live.value
    })
    return { coordinator, live }
  }

  // A working->done hook sequence with finite stateStartedAt makes the coordinator
  // write a completion identity into the module map (the leaking write).
  function driveCompletion(paneKey: string) {
    const pane = createPane(paneKey)
    feedHookStatuses(
      pane.coordinator,
      hookStatus('working', 'codex', { stateStartedAt: 1000 }),
      hookStatus('done', 'codex', { stateStartedAt: 2000 })
    )
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    // The map is genuinely exercised by the completion.
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(1)
    return pane
  }

  it('writes an identity on completion and clears it on genuine teardown', () => {
    const { coordinator, live } = driveCompletion('tab-1:leaf-x')

    // Genuine teardown: the PTY is gone.
    live.value = false
    coordinator.dispose()
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(0)
  })

  it('retains the identity across a live remount (dispose while still live)', () => {
    // Cross-remount dedup: the pane remounts (dispose-then-recreate) while the
    // stream stays live, so the identity must survive the dispose.
    const { coordinator } = driveCompletion('tab-1:leaf-remount')

    coordinator.dispose() // isLive() still true -> remount, not teardown
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(1)
  })

  it('clears per-coordinator working boundaries on reset and dispose', () => {
    const { coordinator } = createPane('tab-1:leaf-working-boundary')
    const working = hookStatus('working', 'claude', { stateStartedAt: 1_000 })

    coordinator.observeHookStatus(working)
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(1)
    coordinator.resetCompletionState()
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(0)

    coordinator.observeHookStatus(working)
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(1)
    coordinator.dispose()
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(0)
  })

  it('retains stamped replay state when a mounted sibling disposes before remount', () => {
    const paneKey = 'tab-1:leaf-production-remount'
    const dispatchCompletion = vi.fn()
    const hook = createPane(paneKey, dispatchCompletion)
    const pane = createPane(paneKey, dispatchCompletion)
    const review = { prompt: 'review the PR', stateStartedAt: 1_000 }

    feedHookStatuses(
      hook.coordinator,
      hookStatus('working', 'claude', review),
      hookStatus('working', 'claude', { ...review, turnCompletedAt: 2_000 })
    )
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    pane.live.value = false
    pane.coordinator.dispose()
    const remounted = createPane(paneKey, dispatchCompletion)
    vi.advanceTimersByTime(2_000)
    remounted.coordinator.observeTitleWorking()
    remounted.coordinator.observeClassifiedTitleCompletion('Claude done')

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    hook.live.value = false
    remounted.live.value = false
    hook.coordinator.dispose()
    remounted.coordinator.dispose()
    expect(getAgentCompletionCoordinatorIdentityCountForTest()).toBe(0)
  })
})
