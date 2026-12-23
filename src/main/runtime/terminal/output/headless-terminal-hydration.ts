import type {
  RuntimeHeadlessTerminal,
  RuntimePtyWorktreeRecord
} from '../../runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status-types'
import { splitFreebuffScreenUpdates } from '../../../../shared/freebuff-screen-status'
import { QuirkyRuntimeWithSerializeMainTerminalBuffer } from './terminal-buffer-operations'
import { observeFreebuffTerminalStatus } from '../../freebuff-terminal-status'
import { observeCodexCapacityTerminalStatus } from '../../codex-capacity-terminal-status'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../../shared/terminal-scrollback-policy'
import { TrustDialogStatusObserver } from '../../trust-dialog-status-observer'
import type { LaunchedAgentForeground } from '../../launched-agent-foreground'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  detectAgentStatusFromTitle,
  normalizeTerminalTitle
} from '../../../../shared/agent-detection'
import { advancePartialEscapeTail } from '../../../../shared/terminal-partial-escape-tail'
import { shouldModelAnswerHiddenPtyQueries } from '../../terminal-model-query-authority'

export abstract class QuirkyRuntimeWithMaybeHydrateHeadlessFromRenderer extends QuirkyRuntimeWithSerializeMainTerminalBuffer {
  protected abstract getOrCreateHeadlessTerminal(ptyId: string): RuntimeHeadlessTerminal
  protected abstract markPaneLiveTitlesDirty(): void
  abstract readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground>

  protected readonly trustDialogStatus = new TrustDialogStatusObserver({
    getPaneAgent: (ptyId) => this.getPaneAgentForTuiIdle(ptyId),
    refreshForegroundAgent: (ptyId) => this.ptyForegroundAgent.refresh(ptyId),
    readLaunchedAgentForeground: (ptyId, agent) => this.readLaunchedAgentForeground(ptyId, agent),
    getEmulator: (ptyId) =>
      this.ptysById.has(ptyId) ? this.headlessTerminals.get(ptyId)?.emulator : undefined,
    readStatus: (ptyId) => {
      const pty = this.ptysById.get(ptyId)
      return pty ? this.readPtyAgentStatusRow(ptyId, pty) : undefined
    },
    publish: (ptyId, payload) =>
      this.emitTerminalAgentStatusEvents(
        ptyId,
        { cleanData: '', payloads: [payload], lastPayloadCleanOffset: null },
        undefined,
        false
      )
  })

  // Why: hydrate the runtime headless emulator from the desktop renderer's
  // xterm buffer on the first onPtyData byte after a PTY is taken over by a
  // pane. Eager-state pattern matches seedHeadlessTerminal: headlessTerminals
  // is populated synchronously so concurrent live writes from
  // trackHeadlessTerminalData chain after the seed via the same writeChain.
  // See docs/mobile-prefer-renderer-scrollback.md.
  // Public: a phone subscribe calls it after the fit; the promise resolves true once seeded.
  maybeHydrateHeadlessFromRenderer(ptyId: string): Promise<boolean> | null {
    if (this.headlessHydrationState.has(ptyId)) {
      return null
    }
    const providerSnapshotPreferred = this.providerSnapshotPreferredPtys.has(ptyId)
    if (this.headlessTerminals.has(ptyId) && !providerSnapshotPreferred) {
      // Daemon-snapshot seed already populated the emulator — skip hydration.
      this.headlessHydrationState.set(ptyId, 'done')
      return null
    }
    const controller = this.ptyController
    if (!controller?.serializeBuffer || !controller.hasRendererSerializer) {
      return null
    }
    if (!controller.hasRendererSerializer(ptyId)) {
      // Renderer hasn't registered yet (or never will). Live writes lazy-
      // create the state via trackHeadlessTerminalData on this same tick.
      return null
    }

    if (providerSnapshotPreferred) {
      // Why: a stream byte can create a partial model before restored history
      // arrives. A mounted renderer snapshot can safely replace that model.
      this.disposeHeadlessTerminal(ptyId)
    }

    this.headlessHydrationState.set(ptyId, 'pending')
    const dims = this.getTerminalSize(ptyId) ?? { cols: 80, rows: 24 }
    // Why: hydration writes below never set forwardQueryReplies (main-side
    // replay guard) — renderer-buffer snapshots can embed stale queries.
    const state = this.createPtyHeadlessTerminalState(ptyId, dims)
    state.outputSequence = this.getPtyOutputSequence(ptyId)
    this.headlessTerminals.set(ptyId, state)

    // Why: append the seed work to writeChain so live writes queued by
    // trackHeadlessTerminalData (after this method returns synchronously)
    // execute AFTER the seed-write resolves. If we awaited inline before
    // setting headlessTerminals, the live byte would lazy-create a separate
    // state and the seed-resolve would overwrite it, dropping live bytes.
    let seeded = false
    state.writeChain = state.writeChain.then(async () => {
      if (this.headlessTerminals.get(ptyId) !== state) {
        return
      }
      try {
        // Why the scrollback is not suppressed mid-TUI: the seed IS the model's
        // normal buffer, so zeroing it while an alt-screen agent was up left the
        // model with no pre-TUI history to restore from (#6106).
        // desktop depth: a hidden-output reveal repaints the pane from this model
        const rendered = await controller.serializeBuffer!(ptyId, {
          scrollbackRows: state.providerOwnsScrollback
            ? 0
            : DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
        })
        if (
          this.headlessTerminals.get(ptyId) !== state ||
          !rendered ||
          rendered.data.length === 0
        ) {
          return
        }
        this.recordOsc7MetadataForPty(ptyId, rendered.data)
        this.recordRecentPtyOutput(ptyId, rendered.data)
        // Resize to renderer's dims so the seed reflows correctly into the
        // emulator's grid, then resize back to PTY dims (if known) so live
        // writes use the correct cell layout.
        if (rendered.cols !== dims.cols || rendered.rows !== dims.rows) {
          state.emulator.resize(rendered.cols, rendered.rows)
        }
        await state.emulator.write(rendered.data)
        if (this.headlessTerminals.get(ptyId) !== state) {
          return
        }
        // Why: the renderer parsed live bytes queued behind this seed while serializing; writing them again doubles TUI frames and splits escapes.
        if (typeof rendered.seq === 'number') {
          state.rendererSeedSeq = rendered.seq
        }
        const ptyDims = this.getTerminalSize(ptyId)
        if (ptyDims && (ptyDims.cols !== rendered.cols || ptyDims.rows !== rendered.rows)) {
          state.emulator.resize(ptyDims.cols, ptyDims.rows)
        }
        // Why: the renderer xterm no longer sees synthetic hook title frames
        // (they feed main's tracker only), so its serializer lastTitle can be
        // stale here. Prefer main's tracked title; the renderer's is only the
        // seed when main has observed none (fresh relaunch, cold tracker).
        state.ownership.seedOwner(undefined, {
          alternateScreen: state.emulator.isAlternateScreen
        })
        const seedTitle = this.getTrackedRawTitleForPty(ptyId) ?? rendered.lastTitle
        if (seedTitle) {
          state.emulator.setLastTitle(seedTitle)
          this.applySeededAgentStatus(ptyId, seedTitle)
        }
        this.providerSnapshotPreferredPtys.delete(ptyId)
        seeded = true
      } catch {
        // Hydration is best-effort. Live writes continue via the same
        // writeChain that this catch-arm leaves intact.
      } finally {
        if (this.headlessTerminals.get(ptyId) === state) {
          this.headlessHydrationState.set(ptyId, 'done')
        }
      }
    })
    return state.writeChain.then(() => seeded)
  }

  // Why: seed-derived agent status reflects historical state. Orchestration
  // waiters (resolveTuiIdleWaiters, mailbox pointer delivery) must only react
  // to LIVE transitions, so this helper writes leaf.lastAgentStatus only,
  // leaves lastAgentStatusObservedLive untouched, and never resolves waiters.
  // detectAgentStatusFromTitle wrap mirrors the live path so seeded and live
  // values are the same union member, keeping downstream `=== 'idle'` checks
  // correct.
  protected applySeededAgentStatus(ptyId: string, title: string): void {
    if (!title) {
      return
    }
    // Why: a relaunched main starts its per-PTY title tracker cold — without
    // this seed it misses the parked working→idle completion and never arms
    // the stale-title timer for a persisted 'working' title. Seeding no-ops
    // once a live title was observed, so live state always wins.
    this.getOrCreatePtyTitleTrackerEntry(ptyId).tracker.seedInitialTitle(title)
    const status = detectAgentStatusFromTitle(title)
    // Why evidence, not display: display readers project a stale-working clear over the record,
    // so re-seeding the native working title cannot bring a cleared spinner back.
    // Why: live observations store normalized titles, so seeds must match —
    // otherwise the first live frame after hydration compares unequal and
    // touches session tabs once for no visible change.
    const seededTitle = normalizeTerminalTitle(title)
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      const observedAt = this.nextTitleObservationSequence()
      pty.lastOscTitle = seededTitle
      pty.lastOscTitleAt = observedAt
      this.setPtyManagementTitleFromObservedTitle(pty, seededTitle, observedAt)
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      // Why: seed lastOscTitle even when the seeded title doesn't classify
      // as an agent state, so worktree.ps recomputes status from the live
      // title rather than treating the leaf as agentless.
      leaf.lastOscTitle = seededTitle
      leaf.lastOscTitleAt = this.nextTitleObservationSequence()
      if (status !== null) {
        leaf.lastAgentStatus = status
      }
    }
    this.markPaneLiveTitlesDirty()
  }

  /** True when this PTY's queries go unanswered unless its single receiving remote view answers them. */
  isSoleRemoteTerminalQueryOwner(ptyId: string): boolean {
    return (
      this.terminalViewSubscribers.remoteReceivingOutputCount(ptyId) === 1 &&
      shouldModelAnswerHiddenPtyQueries({
        ptyId,
        settings: this.store?.getSettings(),
        hasRemoteViewSubscriber: false
      })
    )
  }

  /** Answer stateless queries a sole remote view owned at ingestion but will never receive. */
  answerYieldedTerminalQueries(ptyId: string, statelessQueryData: string): void {
    const state = this.headlessTerminals.get(ptyId)
    if (!state) {
      return
    }
    state.writeChain = state.writeChain
      .then(async () => {
        // Why drop, not retry: injecting mid-escape corrupts live parsing, and a deferred reply risks arriving after the query timed out.
        if (state.emulator.partialEscapeTailAnsi === '') {
          await state.emulator.write(statelessQueryData, { forwardQueryReplies: true })
        }
      })
      .catch(() => {})
  }

  /** Per-chunk reply-ownership capture (Phase 5). Evaluated synchronously at
   *  ingestion only — never re-read at reply time. */
  protected shouldAnswerQueriesForLiveChunk(ptyId: string): boolean {
    return shouldModelAnswerHiddenPtyQueries({
      ptyId,
      settings: this.store?.getSettings(),
      hasRemoteViewSubscriber: this.hasRemoteTerminalViewSubscriber(ptyId)
    })
  }

  protected trackHeadlessTerminalData(
    ptyId: string,
    data: string,
    outputSequence: number,
    forwardQueryReplies = false
  ): void {
    const state = this.getOrCreateHeadlessTerminal(ptyId)
    const outputObservedAt = Date.now()
    const ptyAtIngestion = this.ptysById.get(ptyId)
    const permissionBaseline =
      this.onClaudeTerminalEvidence && ptyAtIngestion
        ? this.readPtyAgentStatusRow(ptyId, ptyAtIngestion)
        : undefined
    const completion = state.writeChain.then(async () => {
      // Why: the ingestion-time ownership decision is closed over this
      // chain link; async scheduling cannot retroactively change it.
      // Why inside the chain: the ownership mirror must observe live bytes in
      // the same total order as seeds (seedOwner also runs on this chain).
      state.ownership.scan(data)
      if (state.rendererSeedSeq !== undefined) {
        if (outputSequence <= state.rendererSeedSeq) {
          state.rendererSeedEscapeTail = advancePartialEscapeTail(
            state.rendererSeedEscapeTail ?? '',
            data
          )
          state.outputSequence = outputSequence
          return
        }
        const escapeTail = state.rendererSeedEscapeTail
        state.rendererSeedSeq = undefined
        state.rendererSeedEscapeTail = undefined
        if (escapeTail) {
          await state.emulator.write(escapeTail)
        }
      }
      for (const chunk of splitFreebuffScreenUpdates(data, state.emulator.partialEscapeTailAnsi)) {
        await state.emulator.write(chunk, { forwardQueryReplies })
        const pty = this.ptysById.get(ptyId)
        if (pty && !pty.connectionId && this.headlessTerminals.get(ptyId) === state) {
          const command = this.terminalSpawnCommandsByPtyId.get(ptyId)
          this.trustDialogStatus.observe(ptyId, state.emulator, chunk)
          if (
            permissionBaseline?.agentType === 'claude' &&
            permissionBaseline.state === 'waiting' &&
            !state.emulator.isSynchronizedOutput
          ) {
            this.observeClaudeTerminalEvidence(ptyId, {
              kind: 'screen',
              lines: state.emulator.getVisibleLines(),
              baseline: permissionBaseline
            })
          }
          const payload =
            observeCodexCapacityTerminalStatus(
              state.emulator,
              chunk,
              command,
              pty.launchAgent,
              () => this.readPtyAgentStatusRow(ptyId, pty),
              outputObservedAt
            ) ?? observeFreebuffTerminalStatus(state.emulator, chunk, command, pty.launchAgent)
          if (payload) {
            pty.lastExplicitAgentStatus = {
              state: payload.state,
              updatedAt: Date.now(),
              sessionBoundary: payload.sessionBoundary
            }
            this.emitTerminalAgentStatusEvents(ptyId, {
              cleanData: '',
              payloads: [payload],
              lastPayloadCleanOffset: null
            })
          }
        }
      }
      state.outputSequence = outputSequence
    })
    state.writeChain = completion.catch(() => {})
  }

  private readPtyAgentStatusRow(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord
  ): AgentStatusIpcPayload | undefined {
    const paneKey =
      this.getLeavesForPty(ptyId).map((leaf) => this.makeRuntimePaneKey(leaf))[0] ?? pty.paneKey
    return paneKey ? this.getAgentStatusSnapshotForPaneFn?.(paneKey)[0] : undefined
  }
}
