import { AGENT_SESSION_INTERACTION_MODE_OPTION_ID } from '../../shared/agent-session-interaction-mode'
import { claudeExecutionObservations } from './claude-structured-execution-observations'
import { dispatchClaudeTurn } from './claude-structured-dispatch'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { AgentSessionExecutionOptions } from '../../shared/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/structured-agent-session-option-error'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../native-chat/agent-session-wire/structured-agent-session-logger'
import { listedModels } from './claude-structured-model-catalog'
import { setClaudeStructuredOption } from './claude-structured-options'
import {
  claudeModelEffortLevels,
  claudeShownEffort,
  readClaudeListedModels
} from './claude-structured-session-options'
import type { ClaudeSession } from './claude-structured-session-state'
import { throwIfSignalAborted, waitForPromiseWithSignal } from '../../shared/abort-signal-reason'

const defaultLogger = createStructuredAgentSessionLogger()

/** Applies the accepted message's choices while its prompt is still in the SDK input queue. */
export async function applyClaudeMessageOptions(
  session: ClaudeSession,
  options: AgentSessionExecutionOptions,
  timeoutMs: number | undefined,
  signal?: AbortSignal
): Promise<void> {
  throwIfSignalAborted(signal)
  // Read before the model write, which retires the applied effort a client may still carry.
  const carriedEfforts = [claudeShownEffort(session), session.configuredDefaults?.effort]
  const picksEffort = options.effort !== undefined && !carriedEfforts.includes(options.effort)
  const model = options.model ?? (await defaultModelForMessage(session, timeoutMs, signal))
  if (model && session.appliedInputOptions.get('model') !== model) {
    await waitForPromiseWithSignal(
      setClaudeStructuredOption(session, { key: 'model', value: model }, timeoutMs),
      signal
    )
  }

  throwIfSignalAborted(signal)
  const effort = options.effort ?? session.configuredDefaults?.effort
  if (effort) {
    if (
      session.appliedInputOptions.get('effort') !== effort &&
      (await effortConcernsCurrentModel(session, effort, picksEffort, timeoutMs, signal))
    ) {
      await waitForPromiseWithSignal(
        setClaudeStructuredOption(session, { key: 'effort', value: effort }, timeoutMs),
        signal
      )
    }
  } else {
    const held = session.options.get('effort')
    if (held && (await effortConcernsCurrentModel(session, held, picksEffort, timeoutMs, signal))) {
      // Omission restores configuration; without its value a live control cannot clear the override.
      throw new AgentSessionOptionRejectedError('Claude did not report its configured effort')
    }
  }

  throwIfSignalAborted(signal)
  const fastMode = options.fastMode
  if (fastMode !== undefined && session.appliedInputOptions.get('fastMode') !== fastMode) {
    await waitForPromiseWithSignal(
      setClaudeStructuredOption(session, { key: 'fastMode', value: fastMode }, timeoutMs),
      signal
    )
  }
  throwIfSignalAborted(signal)
  const previousMode = session.appliedInputOptions.get(AGENT_SESSION_INTERACTION_MODE_OPTION_ID)
  const interactionMode =
    options.interactionMode ?? (previousMode === 'plan' ? 'default' : undefined)
  if (interactionMode !== undefined && interactionMode !== previousMode) {
    await waitForPromiseWithSignal(
      session.connection.setPermissionMode(
        interactionMode === 'plan' ? 'plan' : (session.launchPermissionMode ?? 'default'),
        { timeoutMs }
      ),
      signal
    )
    session.appliedInputOptions.set(AGENT_SESSION_INTERACTION_MODE_OPTION_ID, interactionMode)
  }
  throwIfSignalAborted(signal)
}

/** False when a model switch left the effort behind: the model has no effort control, or lacks a
 *  level this message did not pick (clients send back the one they were shown). A picked level the
 *  model lacks still reaches the write's refusal. */
async function effortConcernsCurrentModel(
  session: ClaudeSession,
  effort: string,
  picked: boolean,
  timeoutMs: number | undefined,
  signal?: AbortSignal
): Promise<boolean> {
  const listed = await waitForPromiseWithSignal(readClaudeListedModels(session, timeoutMs), signal)
  throwIfSignalAborted(signal)
  const { levels } = claudeModelEffortLevels(session, listed)
  if (!levels) {
    return true
  }
  return levels.has(effort) || (picked && levels.size > 0)
}

async function defaultModelForMessage(
  session: ClaudeSession,
  timeoutMs: number | undefined,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (session.configuredDefaults?.model) {
    return session.configuredDefaults.model
  }
  if (!session.options.has('model')) {
    return undefined
  }
  const response = await waitForPromiseWithSignal(
    session.connection.supportedModels({ timeoutMs }),
    signal
  ).catch(() => null)
  throwIfSignalAborted(signal)
  const listed = listedModels(response ? { models: response } : null)
  const fallback = listed.find((model) => model.isDefault)?.id
  if (!fallback) {
    throw new AgentSessionOptionRejectedError('Claude did not report its default model')
  }
  return fallback
}

export async function dispatchClaudeMessage(
  session: ClaudeSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  timeoutMs: number | undefined,
  logger: StructuredAgentSessionLogger = defaultLogger
): ReturnType<StructuredAgentSessionAdapter['dispatch']> {
  const messageOptions = input.executionOptions
  let ranOptions: Record<string, string> = {}
  const outcome = await dispatchClaudeTurn(session, input, async () => {
    await input.beforeDispatch?.()
    try {
      input.signal?.throwIfAborted()
      input.onInputPreparation?.()
      if (messageOptions !== undefined) {
        await applyClaudeMessageOptions(session, messageOptions, timeoutMs, input.signal)
      }
      input.signal?.throwIfAborted()
      input.onExecutionSnapshot?.()
      ranOptions = claudeExecutionObservations(session)
      if (messageOptions?.model && ranOptions.model !== messageOptions.model) {
        delete ranOptions.model
      }
    } catch (error) {
      neverThrowingStructuredAgentSessionLogger(logger).warn(
        'applying Claude message choices failed',
        {
          scope: 'claude-message-options',
          sessionId: input.sessionId,
          clientMessageId: input.clientMessageId,
          error
        }
      )
      throw error instanceof AgentSessionOptionRejectedError
        ? error
        : new AgentSessionOptionRejectedError(error)
    }
  })
  // Always, even empty: the settings effort the CLI reports is never evidence of a run.
  return outcome.state === 'accepted' || outcome.state === 'admitted'
    ? { ...outcome, ranOptions }
    : outcome
}
