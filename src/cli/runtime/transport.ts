import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { findTransport, type RuntimeMetadata } from '../../shared/runtime-bootstrap'
import type {
  ExpectedRuntimeSource,
  RuntimeOrchestrationEnvelope
} from '../../shared/runtime-rpc-envelope'
import { isKeepaliveFrame, RuntimeRpcEnvelopeSchema } from './envelope-schema'
import type { CallerHint } from '../../shared/public-rpc/caller-hint'
import { RuntimeClientError, type RuntimeRpcResponse } from './types'
import { MAX_TIMER_DELAY_MS, isSafeTimerDelayMs } from '../../shared/timer-delay'
import { runtimeAccessDeniedError } from './runtime-access-denied'
import { isConnectFailureCode } from './runtime-restart-wait'
import { MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES } from '../../shared/local-runtime-rpc-limits'
import { daemonSocketDirIsTrusted } from '../../main/daemon/daemon-socket-endpoint-path'

/** Request-frame fields only the public CLI sends; legacy callers omit them, so their frames are unchanged. */
export type PublicRequestFields = {
  publicContract?: 1
  confirm?: boolean
  caller?: CallerHint
}

export async function sendRequest<TResult>(
  metadata: RuntimeMetadata,
  method: string,
  params: unknown,
  timeoutMs: number,
  envelope?: RuntimeOrchestrationEnvelope,
  // Why separate from the envelope: federation forwards envelopes to other runtimes.
  expectedRuntimeSource?: ExpectedRuntimeSource,
  publicRequest?: PublicRequestFields
): Promise<RuntimeRpcResponse<TResult>> {
  if (!isSafeTimerDelayMs(timeoutMs)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Runtime request timeout must be an integer between 0 and ${MAX_TIMER_DELAY_MS}ms.`
    )
  }
  const requestId = randomUUID()
  const serialized = `${JSON.stringify({
    id: requestId,
    authToken: metadata.authToken,
    method,
    params,
    orchestrationCapability: envelope?.orchestrationCapability,
    orchestrationContractVersion: envelope?.orchestrationContractVersion,
    orchestrationRequestId: envelope?.orchestrationRequestId,
    compatibilityInvocationId: envelope?.compatibilityInvocationId,
    orchestrationCompatibilityEvidence: envelope?.orchestrationCompatibilityEvidence,
    expectedRuntimeSource,
    publicContract: publicRequest?.publicContract,
    confirm: publicRequest?.confirm,
    caller: publicRequest?.caller
  })}\n`
  if (Buffer.byteLength(serialized, 'utf8') > MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `The serialized runtime request exceeds the ${MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES}-byte local transport limit. Shorten the request before retrying.`,
      { effectsApplied: false, requestSent: false }
    )
  }
  return await new Promise((resolve, reject) => {
    const transport = findTransport(metadata, 'unix', 'named-pipe')
    if (!transport) {
      reject(
        new RuntimeClientError(
          'runtime_unavailable',
          'No compatible transport found in Quirky runtime metadata.'
        )
      )
      return
    }
    // A relocated socket lives in shared /tmp; never send the auth token to a planted listener.
    if (transport.kind === 'unix' && !daemonSocketDirIsTrusted(transport.endpoint)) {
      reject(
        new RuntimeClientError(
          'runtime_unavailable',
          'Quirky runtime socket directory is not private to this user.'
        )
      )
      return
    }
    const socket = createConnection(transport.endpoint)
    let lineSegments: string[] = []
    let settled = false

    const timeout = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      lineSegments = []
      socket.destroy()
      reject(
        new RuntimeClientError(
          'runtime_timeout',
          'Timed out waiting for the Quirky runtime to respond.'
        )
      )
    }, timeoutMs)

    const finish = (
      result: { ok: true; response: RuntimeRpcResponse<TResult> } | { ok: false; error: Error }
    ): void => {
      if (settled) {
        return
      }
      settled = true
      lineSegments = []
      clearTimeout(timeout)
      socket.end()
      if (result.ok === false) {
        reject(result.error)
      } else {
        resolve(result.response)
      }
    }

    socket.setEncoding('utf8')
    socket.once('error', (error) => {
      finish({
        ok: false,
        // Why: a sandbox denying the socket/pipe is not a dead app, so restart advice would mislead.
        error:
          runtimeAccessDeniedError(error, metadata.pid) ??
          new RuntimeClientError(
            'runtime_unavailable',
            'Could not connect to the running Quirky app. Restart Quirky and try again.',
            isConnectFailureCode(Reflect.get(error, 'code'))
              ? { requestSent: false, connectFailure: true }
              : undefined
          )
      })
    })
    // Why: a clean peer close (FIN, no 'error') before a terminal frame never
    // settles the promise, so the call would otherwise hang until the full
    // timeout fires. Reject promptly. finish() guards double-settle, so this
    // no-ops on the normal success/error paths that already called socket.end().
    socket.once('close', () => {
      finish({
        ok: false,
        error: new RuntimeClientError(
          'runtime_unavailable',
          'The Quirky runtime closed the connection before responding. Restart Quirky and try again.'
        )
      })
    })
    socket.on('data', (chunk: string) => {
      // Why: the server may interleave `{"_keepalive":true}\n` frames with the
      // final success/failure frame to keep both idle timers alive during a
      // long-poll (see design doc §3.1). Read frames in a loop until we see a
      // terminal frame. Each keepalive refreshes the client-side timer so a
      // 10 min wait doesn't trip the 60 s default ceiling.
      let cursor = 0
      while (cursor < chunk.length && !settled) {
        const newlineIndex = chunk.indexOf('\n', cursor)
        if (newlineIndex === -1) {
          lineSegments.push(chunk.slice(cursor))
          return
        }
        const segment = chunk.slice(cursor, newlineIndex)
        let line = segment
        if (lineSegments.length > 0) {
          lineSegments.push(segment)
          line = lineSegments.join('')
          lineSegments = []
        }
        cursor = newlineIndex + 1
        if (line.trim().length === 0) {
          continue
        }

        let raw: unknown
        try {
          raw = JSON.parse(line)
        } catch {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'invalid_runtime_response',
              'The Quirky runtime returned an invalid response frame.'
            )
          })
          return
        }

        // Fast-path: ignore keepalives without running the full schema.
        // setTimeout().refresh() is stable since Node 10 (Quirky ships on
        // Node 20+ via Electron and the standalone CLI targets the same
        // major). See §7 risk #9.
        if (isKeepaliveFrame(raw)) {
          timeout.refresh()
          continue
        }

        // Why: validate the envelope shape (id, ok, result/error, _meta) at
        // the decode boundary so version skew between the CLI and the Quirky
        // main runtime surfaces as a single invalid_runtime_response instead
        // of a downstream mis-typed field access. `result` is left as
        // unknown — the TResult generic is the caller's responsibility.
        const parsed = RuntimeRpcEnvelopeSchema.safeParse(raw)
        if (!parsed.success) {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'invalid_runtime_response',
              'The Quirky runtime returned an invalid response frame.'
            )
          })
          return
        }

        // Narrow out keepalive (already filtered above) so TS can see a
        // Success|Failure shape here.
        const frame = parsed.data
        if ('_keepalive' in frame) {
          timeout.refresh()
          continue
        }

        const response = frame as RuntimeRpcResponse<TResult>
        if (response.id !== requestId) {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'invalid_runtime_response',
              'The Quirky runtime returned a mismatched response id.'
            )
          })
          return
        }
        if (response._meta?.runtimeId && response._meta.runtimeId !== metadata.runtimeId) {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'runtime_unavailable',
              'The Quirky runtime changed while the request was in flight. Retry the command.'
            )
          })
          return
        }
        finish({ ok: true, response })
        return
      }
    })
    socket.on('connect', () => {
      socket.write(serialized)
    })
  })
}
