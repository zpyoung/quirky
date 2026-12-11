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
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_BRACKETED_PASTE_START,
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
import {
  isHeldPromptAgent,
  readTerminalHeldPrompt,
  type HeldPromptAgent
} from './terminal-held-prompt'
import type { TerminalCursorContext } from '../../../../shared/terminal-composer-draft'
import { recognizeAgentProcess } from '../../../../shared/agent-process-recognition'
import type { HostObservation, PosixFence } from '../../../../shared/foreground-process-evidence'
import { admitRemoteForegroundEvidence } from '../../../../shared/remote-foreground-evidence-admission'
import { parseAppSshPtyId } from '../../../../shared/ssh-pty-id'

const HELD_ENTER_RECHECK_MS = 1_000
const PI_HELD_ENTER_BUDGET_MS = 20_000

type HeldEnterDraft = {
  agent: HeldPromptAgent
  text: string
  inputAt: number | null
}

type HeldForeground = {
  observation: HostObservation
  fence: PosixFence
  child: NonNullable<PosixFence['process']>
}

type HeldEnterTarget = HeldEnterDraft & {
  incarnationId: string
  foreground: HeldForeground
}

export abstract class QuirkyRuntimeWithWriteTerminalAgentPrompt extends QuirkyRuntimeWithTitlelessPaneAgentIdentity {
  protected abstract readCaughtUpCursor(ptyId: string): TerminalCursorContext | null

  protected abstract createAgentPromptRenderGate(
    ptyId: string,
    pasteIngestMs: number
  ): { arm: () => void; wait: () => Promise<void>; dispose: () => void } | null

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
    const beforeWrite = async (signal: AbortSignal): Promise<void> => {
      assertWritable(signal)
      await waitForAgentPromptPromise(
        Promise.resolve().then(() => {
          assertWritable(signal)
          return options.beforeWrite?.(ptyId)
        }),
        signal
      )
      assertWritable(signal)
    }
    let baseline: AgentPromptActivity
    let heldTarget: HeldEnterTarget | undefined
    let heldAgentAtPaste = false
    try {
      await beforeWrite(admissionSignal)
      assertWritable(admissionSignal)
      this.assertAgentPromptPermissionSafe(
        permissionBaseline,
        this.getAgentPromptActivity(handle, ptyId)
      )
      if (!submitWithPaste && (options.composerReady || options.inputKind === 'orchestration')) {
        const paneAgent = this.getPtyAgent(ptyId)
        const agent = isHeldPromptAgent(paneAgent) ? paneAgent : undefined
        heldAgentAtPaste = agent !== undefined
        if (
          agent &&
          incarnationId &&
          permissionBaseline.status !== 'working' &&
          (options.composerReady || options.beforeWrite)
        ) {
          const draft = this.captureHeldEnterDraft(ptyId, agent, pastePayload, options.inputKind)
          if (draft) {
            const foreground = await this.readHeldForeground(
              ptyId,
              incarnationId,
              agent,
              admissionSignal
            )
            assertWritable(admissionSignal)
            this.assertAgentPromptPermissionSafe(
              permissionBaseline,
              this.getAgentPromptActivity(handle, ptyId)
            )
            if (
              foreground &&
              this.getPtyAgent(ptyId) === agent &&
              this.terminalRunFacts.readLastDrivingInputAt(ptyId) === draft.inputAt &&
              readTerminalHeldPrompt(agent, this.readCaughtUpCursor(ptyId)) === ''
            ) {
              heldTarget = { ...draft, incarnationId, foreground }
            }
          }
        }
      }
      // Keep the bracketed paste frame in one PTY write; Claude's composer can drop the
      // beginning when a large frame is split into independently processed chunks.
      renderGate?.arm()
      const initialWrite = submitWithPaste ? pastePayload + AGENT_PROMPT_SUBMIT : pastePayload
      if (!this.ptyController?.write(ptyId, initialWrite, options.inputKind)) {
        throw new Error('terminal_not_writable')
      }
      if (!submitWithPaste) {
        // Once paste is accepted, only host cancellation can suppress its first Enter.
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
          await beforeWrite(deliverySignal)
        } catch (error) {
          if (options.suffixFailureError) {
            throw new Error(options.suffixFailureError)
          }
          throw error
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
    if (!submitWithPaste && (heldTarget || (options.composerReady && !heldAgentAtPaste))) {
      const retryOptions = {
        ...options,
        signal: admissionSignal,
        beforeWrite: () => beforeWrite(admissionSignal)
      }
      submits += heldTarget
        ? await this.resubmitHeldEnter(handle, ptyId, heldTarget, baseline, retryOptions)
        : await this.resubmitAgentPromptAfterRetryDelay(ptyId, generation, retryOptions)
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

  private captureHeldEnterDraft(
    ptyId: string,
    agent: HeldPromptAgent,
    pastePayload: string,
    inputKind: RuntimeAgentPromptWriteOptions['inputKind']
  ): HeldEnterDraft | undefined {
    if (
      !pastePayload.startsWith(AGENT_PROMPT_BRACKETED_PASTE_START) ||
      !pastePayload.endsWith(AGENT_PROMPT_BRACKETED_PASTE_END) ||
      readTerminalHeldPrompt(agent, this.readCaughtUpCursor(ptyId)) !== ''
    ) {
      return
    }
    const pasted = pastePayload.slice(
      AGENT_PROMPT_BRACKETED_PASTE_START.length,
      -AGENT_PROMPT_BRACKETED_PASTE_END.length
    )
    // Launch paste puts CR on the wire; editor rows join with LF.
    const text = inputKind === 'launch' ? pasted.replaceAll('\r', '\n') : pasted
    return text.trim()
      ? { agent, text, inputAt: this.terminalRunFacts.readLastDrivingInputAt(ptyId) }
      : undefined
  }

  private async readHeldForeground(
    ptyId: string,
    incarnationId: string,
    agent: HeldPromptAgent,
    signal: AbortSignal | undefined,
    previous?: HeldForeground
  ): Promise<HeldForeground | undefined> {
    const controller = this.ptyController
    if (!controller?.inspectProcess) {
      return
    }
    const timeout = AbortSignal.timeout(HELD_ENTER_RECHECK_MS)
    const probeSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      assertAgentPromptRequestActive(probeSignal)
      const startedAt = performance.now()
      const result = await waitForAgentPromptPromise(
        controller.inspectProcess(ptyId, { expectedIncarnationId: incarnationId }),
        probeSignal
      )
      const evidence = result.foregroundProcessEvidence
      const admitted = admitRemoteForegroundEvidence(evidence, {
        expectedPtyId:
          evidence?.ptyId === ptyId ? ptyId : (parseAppSshPtyId(ptyId)?.relayPtyId ?? ptyId),
        expectedIncarnationId: incarnationId,
        requestStartedAtMonotonic: startedAt,
        receivedAtMonotonic: performance.now(),
        lastAuthorityGeneration: previous?.observation.authorityGeneration ?? null,
        lastObservationEpoch: previous?.observation.observationEpoch ?? -1
      })
      if (
        controller !== this.ptyController ||
        !admitted ||
        admitted.verdict !== 'live' ||
        admitted.capturedAgeMs >= HELD_ENTER_RECHECK_MS ||
        admitted.fence.platform !== 'posix' ||
        !admitted.fence.process ||
        recognizeAgentProcess(admitted.processName)?.agent !== agent
      ) {
        return
      }
      const { fence } = admitted
      const child = admitted.fence.process
      if (
        previous &&
        (admitted.authorityGeneration !== previous.observation.authorityGeneration ||
          fence.shellPid !== previous.fence.shellPid ||
          fence.shellStartTime !== previous.fence.shellStartTime ||
          fence.tty !== previous.fence.tty ||
          fence.foregroundPgid !== previous.fence.foregroundPgid ||
          child.pid !== previous.child.pid ||
          child.startTime !== previous.child.startTime)
      ) {
        return
      }
      return { observation: admitted, fence, child }
    } catch {
      // No foreground proof is a refusal to retry, not a failed first write.
      return undefined
    }
  }

  private async resubmitHeldEnter(
    handle: string,
    ptyId: string,
    target: HeldEnterTarget,
    baseline: AgentPromptActivity,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<number> {
    if (baseline.status === 'working') {
      return 0
    }
    const budget = target.agent === 'pi' ? PI_HELD_ENTER_BUDGET_MS : HELD_ENTER_RECHECK_MS
    const deadline = Date.now() + budget
    const timeout = AbortSignal.timeout(budget + HELD_ENTER_RECHECK_MS)
    const retrySignal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    const cache: AgentPromptWaitTextCache = {}
    const stillSameTurn = (): boolean => {
      const activity = this.getAgentPromptActivity(handle, ptyId, cache)
      this.assertAgentPromptPermissionSafe(baseline, activity)
      return (
        activity.generation === baseline.generation &&
        this.ptysById.get(ptyId)?.incarnationId === target.incarnationId &&
        !this.isPtyStopRequested(ptyId) &&
        activity.status !== 'working' &&
        activity.workingSequence === baseline.workingSequence &&
        this.getPtyAgent(ptyId) === target.agent &&
        this.terminalRunFacts.readLastDrivingInputAt(ptyId) === target.inputAt &&
        readTerminalHeldPrompt(target.agent, this.readCaughtUpCursor(ptyId)) === target.text
      )
    }
    while (Date.now() < deadline) {
      try {
        await waitForAgentPromptDelay(
          Math.min(HELD_ENTER_RECHECK_MS, deadline - Date.now()),
          retrySignal
        )
        if (!stillSameTurn()) {
          break
        }
        if (this.getPtyOutputSequence(ptyId) <= baseline.outputSequence) {
          continue
        }
        await waitForAgentPromptPromise(Promise.resolve(options.beforeWrite?.(ptyId)), retrySignal)
        const foreground = await this.readHeldForeground(
          ptyId,
          target.incarnationId,
          target.agent,
          retrySignal,
          target.foreground
        )
        assertAgentPromptRequestActive(retrySignal)
        return foreground &&
          stillSameTurn() &&
          this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, options.inputKind)
          ? 1
          : 0
      } catch {
        break
      }
    }
    return 0
  }

  /**
   * The desktop draft paste's second Enter, for agents whose composer can render before Enter is
   * live (`submitRetryDelayMs`). Best effort: it never fails a prompt the first Enter submitted.
   */
  private async resubmitAgentPromptAfterRetryDelay(
    ptyId: string,
    generation: number,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<number> {
    const agent = this.getPtyAgent(ptyId)
    const retryDelayMs = agent ? TUI_AGENT_CONFIG[agent]?.submitRetryDelayMs : undefined
    if (retryDelayMs === undefined) {
      return 0
    }
    try {
      await waitForAgentPromptDelay(retryDelayMs, options.signal)
      this.assertAgentPromptGeneration(ptyId, generation)
      await options.beforeWrite?.(ptyId)
      return this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, options.inputKind) ? 1 : 0
    } catch {
      return 0
    }
  }
}
