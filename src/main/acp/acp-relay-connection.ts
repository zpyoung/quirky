import { constants } from 'node:os'
import { PassThrough, Writable } from 'node:stream'
import type { ProviderRelayExit } from '../daemon/daemon-provider-relay-protocol'
import { AgentSessionRelayAdoptionError } from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'
import type { ProviderProcessExit } from '../provider-process/managed-provider-process'
import { isProviderRecord } from '../provider-process/provider-json-record'
import { ProviderRelayTransport } from '../provider-relay/provider-relay-transport'
import type { StructuredProviderRelayPlacement } from '../runtime/structured-provider-relay'
import type { AcpAgentConnectionOptions } from './acp-agent-connection'
import { AcpConnectionClosedError } from './acp-errors'
import { isAcpConfigUpdate, readAcpKeptOptions, type AcpKeptOptions } from './acp-kept-options'
import { AcpSessionRuntime } from './acp-session-runtime'
import type { AcpStructuredConnection } from './acp-structured-connection'
import type { PromptResponse } from './generated/acp-protocol.generated'

function parsedFrame(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function signalName(signal: string | null): signal is NodeJS.Signals {
  return signal !== null && Object.hasOwn(constants.signals, signal)
}

/** The ACP JSON-RPC peer keeps its usual stream semantics; only the daemon can stop this child. */
export class AcpRelayConnection extends AcpSessionRuntime implements AcpStructuredConnection {
  readonly relay: ProviderRelayTransport
  readonly spawned: Promise<void>
  private readonly stderrDiagnostic?: (tail: string) => string
  private readonly exits = new Set<(exit: ProviderProcessExit) => void>()
  private observedExit: ProviderProcessExit | undefined
  private priorPrompt?: Promise<PromptResponse>
  private priorOptions?: AcpKeptOptions

  constructor(
    placement: StructuredProviderRelayPlacement,
    options: AcpAgentConnectionOptions,
    providerSessionId: string | undefined
  ) {
    const input = new PassThrough()
    let locallyReleased = false
    let initialized: unknown
    let relay: ProviderRelayTransport
    const output = new Writable({
      decodeStrings: false,
      write(chunk: string | Buffer, _encoding, callback) {
        void relay.write(typeof chunk === 'string' ? chunk : chunk.toString()).then(
          () => callback(),
          (error: Error) => callback(error)
        )
      }
    })
    super(input, output, {
      ...options,
      peer: { ...options.peer, closeOnInputEnd: false },
      onClose: (error) => {
        if (!locallyReleased && !relay.closeRequested && !relay.exited) {
          options.onClose?.(error)
        }
      }
    })
    const release = (): void => {
      locallyReleased = true
      super.close()
      input.destroy()
      output.destroy()
    }
    relay = new ProviderRelayTransport(placement, {
      data: (seq, line, replayed) => {
        const configSeq = this.priorOptions?.config?.seq
        const coveredOptions = configSeq !== undefined && seq <= configSeq
        const frame = replayed || coveredOptions ? parsedFrame(line) : null
        // During replay, only the separate pending set may ask for a new answer.
        const oldRequest =
          replayed &&
          isProviderRecord(frame) &&
          typeof frame.method === 'string' &&
          frame.id != null
        if (!oldRequest && !(coveredOptions && isAcpConfigUpdate(frame, providerSessionId))) {
          input.write(`${line}\n`)
        }
        relay.taken(seq)
      },
      pending: (line) => input.write(`${line}\n`),
      initialize: (line) => {
        const frame = parsedFrame(line)
        if (!isProviderRecord(frame) || !Object.hasOwn(frame, 'result')) {
          throw new AcpConnectionClosedError('The kept ACP agent did not initialize successfully')
        }
        initialized = frame.result
      },
      ended: (exit) => void this.reportExit(exit, relay.closeRequested, options),
      fault: (error) => super.close(error),
      release
    })
    this.relay = relay
    this.stderrDiagnostic = options.stderrDiagnostic
    this.spawned = relay.attach().then((attached) => {
      if (!placement.reattaching) {
        return
      }
      try {
        if (!providerSessionId) {
          throw new Error('The kept ACP agent has no recorded session id')
        }
        this.priorOptions = readAcpKeptOptions(attached.acpOptions, providerSessionId)
        const prompt = attached.acpPrompt
        const providerHasResult =
          prompt?.responseSeq !== undefined &&
          prompt.responseSeq <= (placement.knownReleasedThrough ?? 0)
        this.priorPrompt = this.adoptKeptSession({
          initialized,
          sessionId: providerSessionId,
          lastRequestId: attached.maxClientRequestId ?? 0,
          ...(prompt && !providerHasResult ? { promptRequestId: prompt.requestId } : {})
        })
      } catch (error) {
        relay.release()
        throw new AgentSessionRelayAdoptionError(error)
      }
    })
  }

  get keptPrompt(): Promise<PromptResponse> | undefined {
    return this.priorPrompt
  }

  get keptOptions(): AcpKeptOptions | undefined {
    return this.priorOptions
  }

  get pid(): number {
    return this.relay.placement.pid
  }

  get exited(): boolean {
    return this.observedExit !== undefined
  }

  readonly processTreeUnproven = false

  stderrTail(): string {
    const tail = this.relay.stderrTail()
    return this.stderrDiagnostic?.(tail) ?? tail.trim()
  }

  onExit(listener: (exit: ProviderProcessExit) => void): void {
    if (this.observedExit) {
      listener(this.observedExit)
    } else {
      this.exits.add(listener)
    }
  }

  pauseReading(): void {
    this.relay.pause()
  }

  resumeReading(): void {
    this.relay.resume()
  }

  override async close(error?: Error): Promise<boolean> {
    this.resumeReading()
    const stopping = this.relay.close()
    this.drainNotifications(error)
    const proven = await stopping
    if (proven) {
      super.close(error)
    }
    return proven
  }

  private async reportExit(
    exit: ProviderRelayExit,
    expected: boolean,
    options: AcpAgentConnectionOptions
  ): Promise<void> {
    const evidence: ProviderProcessExit = {
      code: exit.code,
      signal: signalName(exit.signal) ? exit.signal : null,
      processless: false
    }
    const error = new AcpConnectionClosedError(
      this.stderrTail() ||
        (exit.error && (this.stderrDiagnostic?.(exit.error) ?? exit.error)) ||
        'The ACP agent exited'
    )
    super.close(error)
    await this.relay.settleOutput()
    this.observedExit = evidence
    const announce = (listener: (exit: ProviderProcessExit) => void): void => {
      try {
        listener(evidence)
      } catch (failure) {
        options.onDiagnostic?.(`ACP exit listener failed: ${String(failure)}`)
      }
    }
    if (options.onExit) {
      announce((observed) => options.onExit?.(error, { expected, exit: observed }))
    }
    for (const listener of this.exits) {
      announce(listener)
    }
    this.exits.clear()
  }
}
