import { agentPromptObservationSignal } from './agent-prompt-signals'
import { QuirkyRuntimeWithTitlelessPaneAgentIdentity } from '../wait/titleless-pane-agent-identity'
import type { RuntimeAgentPromptWriteOptions } from '../../runtime-terminal-contracts'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalSend
} from '../../../../shared/runtime-types'
import {
  assertAgentPromptRequestActive,
  waitForAgentPromptDelay,
  waitForAgentPromptPromise
} from '../../quirky-runtime-core'
import {
  AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS,
  AGENT_PROMPT_SUBMIT,
  agentPromptSubmitJoinsPasteFrame,
  getAgentPromptSubmitDelayMs,
  getTerminalPasteIngestMs,
  resolveAgentPromptSubmitDelayForAgent
} from '../../../../shared/agent-prompt-injection'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from '../../agent-prompt-submission-verification'
import {
  isTerminalSendSettlementAgent,
  resolveAgentPromptEffectTimeoutMs,
  verifyAgentPromptSubmission
} from '../../agent-prompt-submission-verification'
import { TUI_AGENT_CONFIG } from '../../../../shared/tui-agent-config'
import { detectDshComposerDraft } from '../../../../shared/dsh-composer-draft'
import {
  detectTerminalComposerDraft,
  type TerminalCursorContext
} from '../../../../shared/terminal-composer-draft'
import { submitHeldDshDraft } from './dsh-held-prompt'

export abstract class QuirkyRuntimeWithWriteTerminalAgentPrompt extends QuirkyRuntimeWithTitlelessPaneAgentIdentity {
  protected abstract createAgentPromptRenderGate(
    ptyId: string,
    pasteIngestMs: number
  ): { arm: () => void; wait: () => Promise<void>; dispose: () => void } | null
  protected abstract readCaughtUpCursor(ptyId: string, rows?: number): TerminalCursorContext | null

  protected async writeTerminalAgentPrompt(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<{ submits: number; prompt?: RuntimeTerminalPromptDelivery }> {
    const observationSignal = agentPromptObservationSignal(options)
    assertAgentPromptRequestActive(observationSignal)
    this.assertAgentPromptGeneration(ptyId, generation)
    const permissionBaseline = this.getAgentPromptActivity(handle, ptyId)
    this.assertAgentPromptPermissionSafe(permissionBaseline, permissionBaseline)
    const writeHostPlatform = this.getPtyWriteHostPlatform(ptyId)
    const pty = this.ptysById.get(ptyId)
    // OMP treats a large bracketed paste as a menu unless submit arrives in the same PTY write.
    // Once a foreground agent is known, it is the process that will consume the bytes;
    // launchAgent is only the fallback during startup before process detection settles.
    // launchedAgent covers OMP under Bun, whose foreground name is unrecognized after launch authority retires.
    const submitWithPaste = agentPromptSubmitJoinsPasteFrame(
      pty?.foregroundAgent ?? pty?.launchAgent ?? pty?.launchedAgent
    )
    const pasteByteLength = Buffer.byteLength(pastePayload, 'utf8')
    const pasteIngestMs = getTerminalPasteIngestMs(writeHostPlatform, pasteByteLength)
    // Why no gate for a ready composer: a live Claude never settles it, so Enter always waited out
    // its 8 s cap, where the desktop's own paste submitted in about 2 s.
    const renderGate = options.composerReady
      ? null
      : this.createAgentPromptRenderGate(ptyId, pasteIngestMs)
    const waitTextCache: AgentPromptWaitTextCache = {}
    const preSubmitBaseline = submitWithPaste
      ? this.getAgentPromptActivity(handle, ptyId, waitTextCache)
      : undefined
    const incarnationId = pty?.incarnationId
    const lifecycleSignal = this.getPtyLifecycleSignal(ptyId)
    const deliverySignal = options.signal
      ? AbortSignal.any([options.signal, lifecycleSignal])
      : lifecycleSignal
    const admissionSignal = observationSignal
      ? AbortSignal.any([observationSignal, deliverySignal])
      : deliverySignal
    const assertWritable = (signal: AbortSignal): void => {
      assertAgentPromptRequestActive(signal)
      this.assertAgentPromptGeneration(ptyId, generation)
      this.assertLiveTerminalHandleTargetsPty(handle, ptyId)
      if (incarnationId != null && this.ptysById.get(ptyId)?.incarnationId !== incarnationId) {
        throw new Error('terminal_handle_stale')
      }
      if (this.isPtyStopRequested(ptyId)) {
        throw new Error('terminal_not_writable')
      }
    }
    const beforeWrite = (signal: AbortSignal): Promise<void> | null => {
      assertWritable(signal)
      const check = options.beforeWrite?.(ptyId)
      return check ? waitForAgentPromptPromise(check, signal) : null
    }
    const inputRevision = this.terminalRunFacts.readInputRevision(ptyId)
    let baseline: AgentPromptActivity
    try {
      const beforePaste = beforeWrite(admissionSignal)
      if (beforePaste) {
        await beforePaste
      }
      assertWritable(admissionSignal)
      if (this.terminalRunFacts.readInputRevision(ptyId) !== inputRevision) {
        throw new Error('terminal_guard_not_writable')
      }
      this.assertAgentPromptPermissionSafe(
        permissionBaseline,
        this.getAgentPromptActivity(handle, ptyId)
      )
      const cursorBeforePaste = this.readCaughtUpCursor(ptyId, 16)
      if (cursorBeforePaste && detectTerminalComposerDraft(cursorBeforePaste)) {
        throw new Error('terminal_guard_not_writable')
      }
      // Keep the bracketed paste frame in one PTY write; Claude's composer can drop the
      // beginning when a large frame is split into independently processed chunks.
      renderGate?.arm()
      const initialWrite = submitWithPaste ? pastePayload + AGENT_PROMPT_SUBMIT : pastePayload
      if (!this.ptyController?.write(ptyId, initialWrite, options.inputKind)) {
        throw new Error('terminal_not_writable')
      }
      if (!submitWithPaste) {
        const afterPaste = this.terminalRunFacts.readInputRevision(ptyId)
        if (renderGate) {
          await waitForAgentPromptPromise(renderGate.wait(), deliverySignal)
        } else if (options.composerReady) {
          await waitForAgentPromptDelay(
            AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS + pasteIngestMs,
            deliverySignal
          )
        } else {
          const agent = this.getPtyAgent(ptyId)
          const submitDelayMs = options.promptForSchedule
            ? resolveAgentPromptSubmitDelayForAgent(
                writeHostPlatform,
                options.promptForSchedule,
                agent
              )
            : getAgentPromptSubmitDelayMs(writeHostPlatform, pasteByteLength)
          await waitForAgentPromptDelay(submitDelayMs, deliverySignal)
        }
        try {
          const beforeSubmit = beforeWrite(deliverySignal)
          if (beforeSubmit) {
            await beforeSubmit
          }
        } catch (error) {
          if (options.suffixFailureError) {
            throw new Error(options.suffixFailureError)
          }
          throw error
        }
        if (this.terminalRunFacts.readInputRevision(ptyId) !== afterPaste) {
          return { submits: 0 }
        }
      }
      assertWritable(deliverySignal)
      baseline = preSubmitBaseline ?? this.getAgentPromptActivity(handle, ptyId, waitTextCache)
      this.assertAgentPromptPermissionSafe(permissionBaseline, baseline)
      if (
        !submitWithPaste &&
        !this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, options.inputKind)
      ) {
        throw new Error(options.suffixFailureError ?? 'terminal_not_writable')
      }
    } catch (error) {
      this.assertAgentPromptGeneration(ptyId, generation)
      throw error
    } finally {
      renderGate?.dispose()
    }
    let submits = 1
    const beforeHeldRetry = options.beforeHeldDshRetry
    if (
      beforeHeldRetry &&
      options.inputKind === 'launch' &&
      !submitWithPaste &&
      options.promptForSchedule
    ) {
      let inputAfterSubmit = this.terminalRunFacts.readInputRevision(ptyId)
      submits += await submitHeldDshDraft({
        prompt: options.promptForSchedule,
        firstSubmitSequence: baseline.outputSequence,
        signal: admissionSignal,
        beforeRetry: () => waitForAgentPromptPromise(beforeHeldRetry(ptyId), admissionSignal),
        read: () => {
          assertWritable(admissionSignal)
          if (this.terminalRunFacts.readInputRevision(ptyId) !== inputAfterSubmit) {
            return null
          }
          const activity = this.getAgentPromptActivity(handle, ptyId, waitTextCache)
          this.assertAgentPromptPermissionSafe(permissionBaseline, activity)
          if (
            activity.workingSequence !== baseline.workingSequence ||
            activity.explicitWorkingStartedAt !== baseline.explicitWorkingStartedAt
          ) {
            return null
          }
          const cursor = this.readCaughtUpCursor(ptyId, 16)
          const draft = cursor ? detectDshComposerDraft(cursor) : null
          return draft ? { outputSequence: activity.outputSequence, draft: draft.text } : null
        },
        submit: () => {
          const accepted = this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, 'launch') === true
          inputAfterSubmit = this.terminalRunFacts.readInputRevision(ptyId)
          return accepted
        }
      })
    }
    const retryAgent = options.composerReady && !submitWithPaste ? this.getPtyAgent(ptyId) : null
    const retryDelay = retryAgent ? TUI_AGENT_CONFIG[retryAgent]?.submitRetryDelayMs : undefined
    if (retryDelay !== undefined) {
      const inputAfterSubmit = this.terminalRunFacts.readInputRevision(ptyId)
      try {
        await waitForAgentPromptDelay(retryDelay, admissionSignal)
        const beforeRetry = beforeWrite(admissionSignal)
        if (beforeRetry) {
          await beforeRetry
        }
        // The catch-up can yield to a stop, pane replacement, or newly drawn permission prompt.
        assertWritable(admissionSignal)
        const latest = this.getAgentPromptActivity(handle, ptyId, waitTextCache)
        this.assertAgentPromptPermissionSafe(permissionBaseline, latest)
        if (
          this.terminalRunFacts.readInputRevision(ptyId) === inputAfterSubmit &&
          latest.workingSequence === baseline.workingSequence &&
          latest.explicitWorkingStartedAt === baseline.explicitWorkingStartedAt &&
          this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, options.inputKind)
        ) {
          submits += 1
        }
      } catch {
        // Best effort: this second Enter cannot invalidate the first submission.
      }
    }
    const effectTimeoutMs = resolveAgentPromptEffectTimeoutMs(this.getPtyAgent(ptyId))
    if (!options.acceptQueued || !options.requestId) {
      await verifyAgentPromptSubmission({
        baseline,
        readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
        timeoutMs: effectTimeoutMs,
        signal: observationSignal
      })
      return { submits }
    }
    const binding = this.getTerminalPromptRequestBinding(handle)
    const foregroundAgent = this.ptysById.get(ptyId)?.foregroundAgent
    const launchAgent = this.ptysById.get(ptyId)?.launchAgent
    const settlementAgent = isTerminalSendSettlementAgent(foregroundAgent)
      ? foregroundAgent
      : isTerminalSendSettlementAgent(launchAgent)
        ? launchAgent
        : null
    const inputAccepted: RuntimeTerminalPromptDelivery = {
      requestId: options.requestId,
      stages: ['input_accepted'],
      provider: settlementAgent ?? 'unsupported',
      observation: settlementAgent ? 'supported' : 'unsupported',
      processIncarnation: binding.processIncarnation,
      generation,
      baselineWorkingSequence: baseline.workingSequence,
      baselineExplicitWorkingStartedAt: baseline.explicitWorkingStartedAt,
      baselinePermissionSequence: baseline.permissionSequence
    }
    const checkpoint: RuntimeTerminalSend = {
      handle,
      accepted: true,
      bytesWritten: Buffer.byteLength(pastePayload, 'utf8') + 1,
      prompt: inputAccepted
    }
    options.onInputAccepted?.(checkpoint)
    // Providers without a lifecycle verifier still get an honest accepted
    // receipt; they must not fail a Dispatch merely because Quirky cannot prove
    // submission through hooks.
    if (!settlementAgent) {
      return { submits, prompt: inputAccepted }
    }
    this.registerAgentPromptRequest(
      ptyId,
      generation,
      options.requestId,
      baseline.workingSequence,
      baseline.explicitWorkingStartedAt
    )
    try {
      await verifyAgentPromptSubmission({
        baseline,
        readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
        acceptTurnStart: (evidence) =>
          this.acceptAgentPromptTurnStart(
            ptyId,
            generation,
            options.requestId!,
            baseline.workingSequence,
            baseline.explicitWorkingStartedAt,
            evidence
          ),
        allowOutputEvidence: false,
        signal: observationSignal,
        timeoutMs: options.observationTimeoutMs ?? effectTimeoutMs
      })
      this.forgetAgentPromptRequest(ptyId, generation, options.requestId)
      return {
        submits,
        prompt: {
          ...inputAccepted,
          stages: ['input_accepted', 'turn_started']
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'agent_prompt_stalled') {
        return { submits, prompt: inputAccepted }
      }
      if (error instanceof Error && error.message === 'agent_prompt_blocked') {
        this.forgetAgentPromptRequest(ptyId, generation, options.requestId)
        return {
          submits,
          prompt: { ...inputAccepted, observation: 'permission' }
        }
      }
      throw error
    }
  }
}
