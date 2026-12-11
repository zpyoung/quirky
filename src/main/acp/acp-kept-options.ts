import type { ProviderRelayAcpOptions } from '../daemon/daemon-provider-relay-protocol'
import { isProviderRecord } from '../provider-process/provider-json-record'
import {
  SessionConfigOptionSchema,
  SessionModelStateSchema,
  type SessionConfigOption,
  type SessionModelState
} from './generated/acp-protocol.generated'

export type AcpKeptOptions = {
  initial: { configOptions?: SessionConfigOption[]; models?: SessionModelState }
  config?: { seq: number; options: SessionConfigOption[] }
  modelId?: string
}

const configSchema = SessionConfigOptionSchema.array()

export function readAcpKeptOptions(
  value: ProviderRelayAcpOptions | undefined,
  sessionId: string
): AcpKeptOptions | undefined {
  if (!value || value.sessionId !== sessionId || !isProviderRecord(value.initial)) {
    return undefined
  }
  const configOptions = configSchema.safeParse(value.initial.configOptions)
  const models = SessionModelStateSchema.safeParse(value.initial.models)
  const config = value.config && configSchema.safeParse(value.config.options)
  // An unreadable current report cannot make the older initial selector current again.
  if (
    (value.config !== undefined &&
      (!Number.isSafeInteger(value.config.seq) || value.config.seq <= 0 || !config?.success)) ||
    (!value.config && value.initial.configOptions != null && !configOptions.success)
  ) {
    return undefined
  }
  return {
    initial: {
      ...(configOptions.success ? { configOptions: configOptions.data } : {}),
      ...(models.success ? { models: models.data } : {})
    },
    ...(value.config && config?.success
      ? { config: { seq: value.config.seq, options: config.data } }
      : {}),
    ...(typeof value.modelId === 'string' ? { modelId: value.modelId } : {})
  }
}

export function isAcpConfigUpdate(frame: unknown, sessionId: string | undefined): boolean {
  return (
    isProviderRecord(frame) &&
    frame.method === 'session/update' &&
    isProviderRecord(frame.params) &&
    frame.params.sessionId === sessionId &&
    isProviderRecord(frame.params.update) &&
    frame.params.update.sessionUpdate === 'config_option_update'
  )
}
