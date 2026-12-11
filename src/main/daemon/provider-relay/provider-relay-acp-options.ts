import type { ProviderRelayAcpOptions } from '../daemon-provider-relay-protocol'

const MAX_OPTION_CHARS = 256 * 1024
const MAX_PENDING_OPTIONS = 32

type Frame = Record<string, unknown>
type OptionWrite =
  | { kind: 'open'; sessionId?: string }
  | { kind: 'config'; sessionId: string }
  | { kind: 'model'; sessionId: string; modelId: string }

function record(value: unknown): value is Frame {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class ProviderRelayAcpOptionsTracker {
  private readonly pending = new Map<number, OptionWrite>()
  private options?: ProviderRelayAcpOptions

  get snapshot(): ProviderRelayAcpOptions | undefined {
    return this.options
  }

  observeWrite(id: number, method: string, params: unknown): void {
    if (!record(params)) {
      return
    }
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined
    let write: OptionWrite
    if (
      method === 'session/new' ||
      (sessionId && (method === 'session/load' || method === 'session/resume'))
    ) {
      write = { kind: 'open', sessionId }
    } else if (
      sessionId &&
      sessionId === this.options?.sessionId &&
      method === 'session/set_config_option'
    ) {
      write = { kind: 'config', sessionId }
    } else if (
      sessionId &&
      sessionId === this.options?.sessionId &&
      method === 'session/set_model' &&
      typeof params.modelId === 'string' &&
      params.modelId.length <= 1024
    ) {
      write = { kind: 'model', sessionId, modelId: params.modelId }
    } else {
      return
    }
    if (this.pending.size < MAX_PENDING_OPTIONS) {
      this.pending.set(id, write)
    }
  }

  mayReadLine(line: string): boolean {
    return (
      line.length <= MAX_OPTION_CHARS &&
      ((this.pending.size > 0 &&
        line.includes('"id"') &&
        (line.includes('"result"') || line.includes('"error"'))) ||
        (this.options !== undefined && line.includes('config_option_update')))
    )
  }

  observeLine(frame: Frame, seq: number): void {
    if (frame.method === 'session/update') {
      const { params } = frame
      if (
        record(params) &&
        params.sessionId === this.options?.sessionId &&
        record(params.update) &&
        params.update.sessionUpdate === 'config_option_update'
      ) {
        this.setConfig(params.update.configOptions, seq)
      }
      return
    }
    if (typeof frame.method === 'string' || typeof frame.id !== 'number') {
      return
    }
    const write = this.pending.get(frame.id)
    if (!write) {
      return
    }
    this.pending.delete(frame.id)
    if (!record(frame.result)) {
      return
    }
    if (write.kind === 'open') {
      const { sessionId, configOptions, models } = frame.result
      if (write.sessionId && sessionId != null && sessionId !== write.sessionId) {
        delete this.options
        return
      }
      const openedId = write.sessionId ?? sessionId
      if (typeof openedId === 'string' && openedId.length > 0) {
        this.options = {
          sessionId: openedId,
          initial: { configOptions, models }
        }
      }
    } else if (write.sessionId === this.options?.sessionId) {
      if (write.kind === 'config') {
        this.setConfig(frame.result.configOptions, seq)
      } else {
        this.options = { ...this.options, modelId: write.modelId }
      }
    }
  }

  private setConfig(configOptions: unknown, seq: number): void {
    if (this.options) {
      this.options = {
        ...this.options,
        config: { seq, options: Array.isArray(configOptions) ? configOptions : null }
      }
    }
  }
}
