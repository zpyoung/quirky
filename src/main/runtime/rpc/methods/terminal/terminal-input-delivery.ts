import { InvalidArgumentError } from '../../core'
import { isTerminalQueryReply } from '../../../../../shared/terminal-query-reply'
import type { RuntimeTerminalSend } from '../../../../../shared/runtime-terminal-send-contract'
import {
  CODEX_ASYNC_QUESTION_TOOL,
  isCodexSkipQuestionInput
} from '../../../../../shared/codex-async-question-input'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status-ipc-payload'
import { agentHookServer } from '../../../../agent-hooks/server'
import type { DriverState, QuirkyRuntimeService } from '../../../quirky-runtime'
import {
  TERMINAL_INPUT_MAX_BYTES,
  TERMINAL_INPUT_TOO_LARGE_ERROR,
  isTerminalInputTooLargeWithYield
} from '../../../../../shared/terminal-input'
import type { TerminalViewportClient } from './terminal-stream-types'

export function isTerminalInputLockedForClient(
  runtime: QuirkyRuntimeService,
  ptyId: string,
  client: TerminalViewportClient | undefined
): boolean {
  if (client?.type === 'mobile') {
    return false
  }
  // Why: pre-refactor mobile builds sent no client metadata, so treat a missing client as legacy mobile (unlocked).
  if (!client) {
    return false
  }
  return runtime.getDriver(ptyId).kind === 'mobile'
}

export async function assertTerminalSendTextWithinLimit(text: string | undefined): Promise<void> {
  if (!text) {
    return
  }
  // Why: sends can be paste-sized; validate outside Zod so large input yields before runtime dispatch.
  if (await isTerminalInputTooLargeWithYield(text, TERMINAL_INPUT_MAX_BYTES)) {
    throw new InvalidArgumentError(TERMINAL_INPUT_TOO_LARGE_ERROR)
  }
}

export function resolveMobileFloorClientId(
  driver: DriverState | null,
  client: TerminalViewportClient | undefined
): string | null {
  if (client?.type === 'mobile') {
    return client.id
  }
  if (!client && driver?.kind === 'mobile') {
    return driver.clientId
  }
  return null
}

/** Replaces a mobile client's own id (legacy phones send their bearer token) with the non-secret paired device id. */
export function canonicalMobileViewportClient<T extends TerminalViewportClient>(
  client: T | undefined,
  pairedDeviceId: string | undefined
): T | undefined {
  if (client?.type === 'mobile' && pairedDeviceId) {
    return { ...client, id: pairedDeviceId }
  }
  return client
}

/** Validates a mobile query-reply send and returns the client id to check authority for, or null for other sends. */
export function validateMobileQueryReplyClientId(
  params: {
    inputKind?: string
    text?: string
    enter?: unknown
    interrupt?: unknown
    agentPrompt?: unknown
    requireAgentStatus?: unknown
    client?: TerminalViewportClient
  },
  connectionClientId: string | undefined,
  canonicalClient: TerminalViewportClient | undefined
): string | null {
  if (params.inputKind !== 'query-reply') {
    return null
  }
  const rawId = connectionClientId ?? params.client?.id
  if (
    !params.text ||
    !isTerminalQueryReply(params.text) ||
    params.enter === true ||
    params.interrupt === true ||
    params.agentPrompt === true ||
    params.requireAgentStatus !== undefined ||
    params.client?.type !== 'mobile' ||
    !rawId ||
    (connectionClientId !== undefined && params.client.id !== connectionClientId)
  ) {
    throw new InvalidArgumentError('Invalid terminal query reply')
  }
  return canonicalClient?.id ?? rawId
}

export type TerminalStreamInputOutcome = 'delivered' | 'rejected' | 'failed'

function isTerminalStreamInputRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('terminal_not_writable') || message.includes('terminal_handle_stale')
}

export async function sendTerminalStreamInput(
  runtime: QuirkyRuntimeService,
  args: {
    terminal: string
    text: string
    client: TerminalViewportClient | undefined
    isMobile: boolean
    /** Waits for the provider's handoff; one that may have written is `failed`, not `rejected`. */
    requireWriteSettlement?: boolean
  }
): Promise<TerminalStreamInputOutcome> {
  const action = { text: args.text, enter: false, interrupt: false }
  const clientId = args.isMobile ? args.client?.id : undefined
  const floorClaim: MobileInputFloorClaimHolder = { current: null }
  const paneKey = isCodexSkipQuestionInput(args.text)
    ? runtime.getTerminalPaneKey(args.terminal)
    : null
  const question = paneKey ? codexQuestionForPane(paneKey) : undefined
  const settlement = args.requireWriteSettlement ? { requireWriteSettlement: true as const } : {}
  try {
    const result = await runtime.sendTerminal(args.terminal, action, {
      inputKind: 'driving',
      ...settlement,
      ...(clientId
        ? {
            reserveWrite: (writePtyId: string) => {
              const claim = runtime.beginMobileInputFloor(writePtyId, clientId)
              if (!claim) {
                throw new Error('mobile_input_floor_unavailable')
              }
              floorClaim.current = claim
            },
            afterWrite: () => commitMobileInputFloorClaim(floorClaim)
          }
        : {})
    })
    const outcome = streamInputOutcome(result)
    if (outcome === 'rejected') {
      floorClaim.current?.rollback()
    }
    if (outcome === 'delivered' && question) {
      confirmAcceptedCodexSkip(runtime, args.terminal, question)
    }
    return outcome
  } catch (error) {
    floorClaim.current?.rollback()
    return isTerminalStreamInputRejection(error) ? 'rejected' : 'failed'
  }
}

function codexQuestionForPane(paneKey: string): AgentStatusIpcPayload | undefined {
  return agentHookServer
    .getStatusSnapshotForPane(paneKey)
    .find(
      (row) =>
        row.connectionId === null &&
        row.agentType === 'codex' &&
        row.state === 'waiting' &&
        row.toolName === CODEX_ASYNC_QUESTION_TOOL &&
        !row.providerSessionOnly &&
        !row.restoredUnconfirmed
    )
}

/** The SSH execution host observes the actual accepted keystroke; mirrors cannot mutate its queue. */
function confirmAcceptedCodexSkip(
  runtime: QuirkyRuntimeService,
  terminal: string,
  question: AgentStatusIpcPayload
): void {
  try {
    const { paneKey, receivedAt, stateStartedAt, prompt } = question
    if (runtime.getTerminalPaneKey(terminal) !== paneKey) {
      return
    }
    const current = codexQuestionForPane(paneKey)
    if (current?.receivedAt !== receivedAt || current.stateStartedAt !== stateStartedAt) {
      return
    }
    agentHookServer.inferQuestionAnswered({
      paneKey,
      baselineUpdatedAt: receivedAt,
      baselineStateStartedAt: stateStartedAt,
      baselinePrompt: prompt,
      baselineAgentType: 'codex',
      codexSkip: true
    })
  } catch (error) {
    // The provider already accepted the bytes; an advisory update cannot make them replay.
    console.warn('[terminal] could not record an accepted Codex question skip', error)
  }
}

function streamInputOutcome(result: RuntimeTerminalSend): TerminalStreamInputOutcome {
  if (result.writeSettlement?.outcome === 'unverifiable') {
    // Why: only bytes that may already be in flight are ambiguous; the rest are a proven refusal.
    return result.writeSettlement.bytesHandedToTransport ? 'failed' : 'rejected'
  }
  return result.accepted ? 'delivered' : 'rejected'
}

export type MobileInputFloorClaimHolder = {
  current: ReturnType<QuirkyRuntimeService['beginMobileInputFloor']>
}

export async function commitMobileInputFloorClaim(
  claim: MobileInputFloorClaimHolder
): Promise<void> {
  const current = claim.current
  if (!current) {
    return
  }
  try {
    await current.commit()
  } finally {
    // Why: the runtime may yield before the next write, which then needs a fresh reservation if desktop reclaimed the floor.
    if (claim.current === current) {
      claim.current = null
    }
  }
}

export function getTerminalSendGuardRefusedReason(
  error: unknown
): 'no-agent' | 'permission' | undefined {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('terminal_guard_permission')) {
    return 'permission'
  }
  if (message.includes('terminal_guard_no_agent')) {
    return 'no-agent'
  }
  return undefined
}

export function isTerminalSendGuardNotWritable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('terminal_guard_not_writable')
}

export function assertTerminalSendExactPtyBinding(
  runtime: QuirkyRuntimeService,
  handle: string,
  expectedPtyId: string | undefined
): void {
  try {
    if (expectedPtyId && runtime.resolveLiveLeafForHandle(handle)?.ptyId === expectedPtyId) {
      return
    }
  } catch {
    // Fall through to the stable guarded-send result below.
  }
  throw new Error('terminal_guard_not_writable')
}
