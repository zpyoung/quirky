import { isShellProcess } from '../../../../shared/agent-detection'
import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '../../../../shared/runtime-terminal-contracts'
import { detectTerminalWaitBlockedReason } from '../../terminal-wait-detection'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitResult
} from '../../terminal-wait-results'
import { buildTerminalWaitText } from '../../terminal-wait-tail-state'
import {
  evaluateTuiIdle,
  type QuietForegroundLane,
  type TuiIdleVerdict
} from '../../tui-idle-evidence'
import {
  outputClockOf,
  ptyTuiIdleEvidence,
  type TuiIdleEvidenceSource
} from '../../tui-idle-evidence-source'

/**
 * Why null counts as quiet on an `open` lane: a record with no output timestamp has produced
 * nothing the RUNTIME OBSERVED since it was created. That is not the same as silence — the
 * reachable case is a daemon-hosted pane whose bytes never reach the runtime, which may still
 * be streaming. The trade is deliberate: "never settles" becomes "settles uncorroborated",
 * the caller keeps its timeout, and delivery cannot reach this lane. Reading it as `0ms since output`
 * inverted that — `0 >= quiescenceMs` is false forever, so an adopted pane that never
 * emitted could not settle no matter how long the caller waited.
 * Why not on `after-paint`: that pane runs a known agent, whose TUI must paint before it can
 * take input, so until the command has painted it is still booting. The shell's prompt and
 * echoed command line are not the agent's paint (see terminal-command-paint.ts).
 */
function isQuietForQuiescence(
  lastOutputAt: number | null,
  quiescenceMs: number,
  lane: QuietForegroundLane,
  commandPainted: () => boolean
): boolean {
  if (lane === 'after-paint' && !commandPainted()) {
    return false
  }
  if (lastOutputAt === null) {
    return lane === 'open'
  }
  return Date.now() - lastOutputAt >= quiescenceMs
}
import type { TerminalWaiter } from '../../runtime-terminal-contracts'
import type { RuntimePtyWorktreeRecord } from '../../runtime-terminal-state-records'

type RuntimeTerminalIdlePollDependencies = TuiIdleEvidenceSource & {
  intervalMs: number
  getForegroundProcess(ptyId: string): Promise<string | null> | null
  /** Whether the pane's running command has painted anything of its own. */
  hasCommandPainted(ptyId: string): boolean
  /** Null without a screen; undefined when the asynchronous proof went stale. */
  readVisibleScreen(ptyId: string): Promise<string | null | undefined> | null
  resolve(waiter: TerminalWaiter, result: RuntimeTerminalWait): void
}

type IdlePollEntry = {
  waiter: TerminalWaiter
  pty: RuntimePtyWorktreeRecord
  foregroundPollInFlight: boolean
  screenReadInFlight: boolean
  recheckTimer?: ReturnType<typeof setTimeout>
}

/** One reading of a waiter's pane, and the results it would settle with. */
type IdlePollSample = {
  verdict: TuiIdleVerdict
  ptyId: string
  ready(): RuntimeTerminalWait
  blocked(reason: RuntimeTerminalWaitBlockedReason): RuntimeTerminalWait
  isQuiet(lane: QuietForegroundLane): boolean
}

export class RuntimeTerminalIdlePolls {
  private readonly entries = new Set<IdlePollEntry>()
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: RuntimeTerminalIdlePollDependencies) {}

  /** `verdict` is what the caller just evaluated; weak ready is checked at once, not a sweep later. */
  start(waiter: TerminalWaiter, pty: RuntimePtyWorktreeRecord, verdict?: TuiIdleVerdict): void {
    const entry: IdlePollEntry = {
      waiter,
      pty,
      foregroundPollInFlight: false,
      screenReadInFlight: false
    }
    this.entries.add(entry)
    entry.waiter.cancelIdlePoll = () => this.stop(entry)
    // Why one shared timer for every waiter: a per-waiter interval multiplied idle
    // main-process wakeups by the number of concurrent `wait` calls, independent of
    // whether any terminal produced output. Same shape as the synthetic-title spinner.
    if (!this.sweepTimer) {
      this.sweepTimer = setInterval(() => this.sweep(), this.deps.intervalMs)
    }
    // Why: the evidence is already in hand and only needs its screen read; a probe that
    // times out under one interval (the automation start probe) would otherwise never see it.
    if (verdict?.kind === 'ready-weak') {
      void this.tick(entry)
    } else if (verdict) {
      this.armRecheck(entry, verdict)
    }
  }

  /** Test/diagnostic seam: live sweep handles, which must stay at most one. */
  get activeTimerCount(): number {
    return this.sweepTimer ? 1 : 0
  }

  private armRecheck(entry: IdlePollEntry, verdict: TuiIdleVerdict): void {
    if (verdict.kind !== 'pending' || verdict.recheckAt === undefined || entry.recheckTimer) {
      return
    }
    entry.recheckTimer = setTimeout(
      () => {
        entry.recheckTimer = undefined
        void this.tick(entry)
      },
      Math.max(verdict.recheckAt - Date.now(), 0)
    )
  }

  private sweep(): void {
    // Why a snapshot and no await: each entry must run its checks and then interleave
    // its own foreground read exactly as an independent interval callback did — one
    // slow `ps` must never delay another waiter's checks, and a waiter registered by a
    // resolve inside this sweep must wait for the next tick, as a fresh interval would.
    for (const entry of Array.from(this.entries)) {
      void this.tick(entry)
    }
  }

  private sample(entry: IdlePollEntry): IdlePollSample {
    const { handle } = entry.waiter
    // PTY records mutate in place, so this captured reference remains live.
    const { pty } = entry
    const readWaitText = () =>
      buildTerminalWaitText(pty.tailBuffer, pty.tailPartialLine, pty.preview)
    return {
      verdict: evaluateTuiIdle({
        ...ptyTuiIdleEvidence(this.deps, pty, readWaitText),
        launchReadiness: entry.waiter.launchReadiness
      }),
      ptyId: pty.ptyId,
      ready: () => buildPtyTerminalWaitResult(handle, 'tui-idle', pty),
      blocked: (reason) => buildPtyTerminalWaitBlockedResult(handle, 'tui-idle', pty, reason),
      isQuiet: (lane) =>
        isQuietForQuiescence(outputClockOf(this.deps, pty), this.deps.quiescenceMs, lane, () =>
          this.deps.hasCommandPainted(pty.ptyId)
        )
    }
  }

  private async tick(entry: IdlePollEntry): Promise<void> {
    if (!this.entries.has(entry)) {
      return
    }
    let startedForegroundPoll = false
    try {
      let sample = this.sample(entry)
      const { ptyId } = sample
      if (this.settleConclusive(entry, sample)) {
        return
      }
      this.armRecheck(entry, sample.verdict)
      if (sample.verdict.kind === 'working' || entry.screenReadInFlight) {
        return
      }
      const screenRead = this.readScreenBlockedReason(entry, ptyId)
      // Why await only a real read: a pane with no screen model keeps its tick synchronous.
      const screenBlockedReason = screenRead ? await screenRead : null
      if (!this.entries.has(entry) || screenBlockedReason === undefined) {
        return
      }
      if (screenRead) {
        sample = this.sample(entry)
        if (this.settleConclusive(entry, sample) || sample.verdict.kind === 'working') {
          return
        }
      }
      if (screenBlockedReason) {
        this.settle(entry, sample.blocked(screenBlockedReason))
        return
      }
      const { verdict } = sample
      if (verdict.kind === 'ready-weak') {
        this.settle(entry, sample.ready())
        return
      }
      if (verdict.kind !== 'pending') {
        return
      }
      const lane = verdict.quietForeground
      // Why quiet before the read too: a streaming or not-yet-painted pane cannot settle, so it
      // must not pay a process inspection every tick for a whole turn.
      if (lane !== 'closed' && !entry.foregroundPollInFlight && sample.isQuiet(lane)) {
        const foregroundRead = this.deps.getForegroundProcess(ptyId)
        if (!foregroundRead) {
          return
        }
        entry.foregroundPollInFlight = true
        startedForegroundPoll = true
        const foreground = await foregroundRead
        if (!foreground || !this.entries.has(entry) || isShellProcess(foreground)) {
          return
        }
        const latest = this.sample(entry)
        if (
          !this.settleConclusive(entry, latest) &&
          latest.verdict.kind === 'pending' &&
          latest.verdict.quietForeground === lane &&
          latest.isQuiet(lane)
        ) {
          this.settle(entry, latest.ready())
        }
      }
    } catch {
      // Transient process inspection errors do not retire the waiter.
    } finally {
      if (startedForegroundPoll) {
        entry.foregroundPollInFlight = false
      }
    }
  }

  private settleConclusive(entry: IdlePollEntry, sample: IdlePollSample): boolean {
    if (sample.verdict.kind === 'blocked') {
      this.settle(entry, sample.blocked(sample.verdict.reason))
      return true
    }
    if (sample.verdict.kind === 'ready-strong') {
      this.settle(entry, sample.ready())
      return true
    }
    return false
  }

  /** Why the screen too: a dialog that parks the cursor above its own options (Claude's
   *  workspace trust) loses those rows from the line tail; the rendered screen still has them. */
  private readScreenBlockedReason(
    entry: IdlePollEntry,
    ptyId: string
  ): Promise<RuntimeTerminalWaitBlockedReason | null | undefined> | null {
    const screenRead = this.deps.readVisibleScreen(ptyId)
    if (!screenRead) {
      return null
    }
    entry.screenReadInFlight = true
    return screenRead
      .then((screen) =>
        screen === undefined ? undefined : screen ? detectTerminalWaitBlockedReason(screen) : null
      )
      .finally(() => {
        entry.screenReadInFlight = false
      })
  }

  private settle(entry: IdlePollEntry, result: RuntimeTerminalWait): void {
    this.stop(entry)
    this.deps.resolve(entry.waiter, result)
  }

  private stop(entry: IdlePollEntry): void {
    if (!this.entries.delete(entry)) {
      return
    }
    entry.waiter.cancelIdlePoll = null
    clearTimeout(entry.recheckTimer)
    if (this.entries.size === 0 && this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
  }
}
