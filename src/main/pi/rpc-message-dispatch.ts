import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic
} from '../../shared/agent-session-failure'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import { ClaudeDispatchContentError } from '../claude/claude-structured-dispatch-content'
import { JsonlRpcResponseError } from '../jsonl-rpc/peer'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { AgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/structured-agent-session-option-error'
import { applyPiRpcSessionOption } from './rpc-options'
import { PiRpcPromptError, preparePiRpcPrompt } from './rpc-prompt'
import { piRpcStateSchema } from './rpc-protocol'
import type { PiRpcSession, PiRpcSessionDeps } from './rpc-session'

type DispatchInput = Parameters<StructuredAgentSessionAdapter['dispatch']>[0]

function exited(agentName: string): AgentSessionDispatchOutcome {
  return {
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('providerExited'), {
      agentName,
      surface: 'rejection'
    })
  }
}

/** A model that does not reason has one effort, so nobody's earlier choice can reach it. */
async function takesNoEffort(session: PiRpcSession, signal?: AbortSignal): Promise<boolean> {
  try {
    const state = await waitForPromiseWithSignal(
      session.connection.request('get_state', {}),
      signal
    )
    return piRpcStateSchema.parse(state).model?.reasoning === false
  } catch {
    signal?.throwIfAborted()
    return false
  }
}

export async function dispatchPiRpcMessage(
  session: PiRpcSession,
  input: DispatchInput,
  logger: PiRpcSessionDeps['logger'],
  isCurrent: () => boolean
): Promise<AgentSessionDispatchOutcome> {
  const agentName = session.profile.displayName
  let prompt
  try {
    prompt = await preparePiRpcPrompt(input.body, undefined, undefined, agentName)
  } catch (error) {
    logger.warn(`${agentName} prompt could not be prepared`, {
      scope: 'pi-prompt',
      sessionId: input.sessionId,
      error
    })
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        error instanceof PiRpcPromptError || error instanceof ClaudeDispatchContentError
          ? error.failure
          : agentSessionFailureFact('attachmentUnreadable'),
        { agentName, surface: 'rejection' }
      )
    }
  }
  input.signal?.throwIfAborted()
  if (!isCurrent() || session.connection.closed) {
    return exited(agentName)
  }
  input.onInputPreparation?.()
  const model = input.executionOptions?.model ?? session.initialOptions.model
  if (!input.executionOptions) {
    input.signal?.throwIfAborted()
    return session.submit(
      input.clientMessageId,
      input.requestedAt ?? Date.now(),
      { ...prompt },
      input.beforeDispatch,
      input.objectiveContinuation === true ? true : undefined
    )
  }
  for (const key of ['model', 'effort'] as const) {
    const picked = input.executionOptions?.[key]
    const value =
      picked ??
      (key === 'model' || model === session.initialOptions.model
        ? session.initialOptions[key]
        : undefined)
    if (value === undefined) {
      if (key === 'model' && session.optionProof.writes.has(key)) {
        throw new AgentSessionOptionRejectedError(new Error('The default model is unknown'))
      }
      if (
        key === 'effort' &&
        session.optionProof.effortPicked &&
        !(await takesNoEffort(session, input.signal))
      ) {
        if (session.connection.closed) {
          return exited(agentName)
        }
        // Pi's protocol never says which effort it would pick for a model on its own
        throw withProviderDiagnostic(
          new AgentSessionOptionRejectedError(
            new Error('The default effort for this model is unknown')
          ),
          providerDiagnostic(
            'Choose a reasoning effort for this model, then send the message again',
            'person'
          )
        )
      }
      continue
    }
    if (session.optionProof.current.get(key) === value) {
      continue
    }
    try {
      await applyPiRpcSessionOption(
        session.connection,
        session.selected,
        key,
        value,
        { signal: input.signal, opening: picked === undefined },
        session.optionProof,
        agentName
      )
    } catch (error) {
      input.signal?.throwIfAborted()
      if (session.connection.closed) {
        return exited(agentName)
      }
      if (error instanceof JsonlRpcResponseError) {
        throw withProviderDiagnostic(
          new AgentSessionOptionRejectedError(error),
          providerDiagnostic(error.message, 'person')
        )
      }
      throw new AgentSessionOptionRejectedError(error)
    }
  }
  input.signal?.throwIfAborted()
  if (!isCurrent() || session.connection.closed) {
    return exited(agentName)
  }
  return session.submit(
    input.clientMessageId,
    input.requestedAt ?? Date.now(),
    { ...prompt },
    input.beforeDispatch,
    input.objectiveContinuation === true ? true : undefined
  )
}
