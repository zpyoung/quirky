import { providerDiagnostic, withProviderDiagnostic } from '../../shared/agent-session-failure'
import { AGENT_SESSION_INTERACTION_MODE_OPTION_ID } from '../../shared/agent-session-interaction-mode'
import type { AgentSessionExecutionOptions } from '../../shared/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/structured-agent-session-option-error'
import { isConsultPeerSession } from '../native-chat/consult-peer-session-gate'
import { AcpAgentError } from './acp-errors'
import type { AcpStructuredSession } from './acp-structured-session'
import { acpPromptErrorDetail } from './acp-turn-failures'

export async function applyAcpMessageOptions(
  session: Pick<AcpStructuredSession, 'sessionId' | 'options'> & {
    spec: Pick<AcpStructuredSession['spec'], 'dialect'>
  },
  options: AgentSessionExecutionOptions | undefined,
  setOption: (
    key:
      | 'model'
      | 'effort'
      | 'fastMode'
      | 'thinking'
      | typeof AGENT_SESSION_INTERACTION_MODE_OPTION_ID,
    value: string
  ) => Promise<unknown>,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  if (!options) {
    return true
  }
  const initial = session.options.messageDefault()
  const variant = options.model ? session.options.resolveModel(options.model) : undefined
  const model = variant?.model ?? initial.model
  const { dialect } = session.spec
  const defaultEffort =
    model === initial.model
      ? initial.effort
      : session.options.read().models.find((entry) => entry.id === model)?.defaultEffort
  const effort = options.effort ?? variant?.effort ?? defaultEffort
  const values = {
    model,
    effort,
    fastMode: dialect.fastConfigId
      ? (options.fastMode ??
        variant?.fastMode ??
        (model === initial.model ? initial.fastMode : 'false'))
      : undefined,
    thinking: variant?.thinking ?? (model === initial.model ? initial.thinking : undefined),
    [AGENT_SESSION_INTERACTION_MODE_OPTION_ID]:
      options.interactionMode ?? (dialect.interactionModes ? 'default' : undefined)
  }
  for (const key of [
    'model',
    'thinking',
    'effort',
    'fastMode',
    AGENT_SESSION_INTERACTION_MODE_OPTION_ID
  ] as const) {
    const value =
      key === 'effort' && effort !== undefined ? session.options.effortValue(effort) : values[key]
    if (
      (key === 'fastMode' || key === 'thinking') &&
      (value === undefined || (value === 'false' && !session.options.write(key, value)))
    ) {
      continue
    }
    if (key === AGENT_SESSION_INTERACTION_MODE_OPTION_ID) {
      if (
        value === undefined ||
        (value === 'default' &&
          !session.options.write(key, value) &&
          !session.options.interactionModeConfirmed('plan')) ||
        (session.options.currentProof.has(key) && session.options.interactionModeConfirmed(value))
      ) {
        continue
      }
    }
    if (value === undefined) {
      // a peer named no effort: it runs at whatever its harness resolves for the model
      const harnessResolves =
        key === 'effort' &&
        (isConsultPeerSession(session.sessionId) ||
          (dialect.newSessionModel !== undefined && model !== initial.model))
      if (
        !harnessResolves &&
        (session.options.picked.has(key) || session.options.reported()[key] !== undefined)
      ) {
        throw new AgentSessionOptionRejectedError(
          new Error(`The default ${key} for this model is unknown`)
        )
      }
      continue
    }
    if (session.options.currentProof.has(key) && session.options.reported()[key] === value) {
      continue
    }
    try {
      await setOption(key, value)
    } catch (error) {
      signal?.throwIfAborted()
      if (!isCurrent()) {
        return false
      }
      if (error instanceof AcpAgentError) {
        throw withProviderDiagnostic(
          new AgentSessionOptionRejectedError(error),
          providerDiagnostic(acpPromptErrorDetail(session.spec.dialect, error), 'person')
        )
      }
      throw new AgentSessionOptionRejectedError(error)
    }
    if (!isCurrent()) {
      return false
    }
  }
  return true
}
