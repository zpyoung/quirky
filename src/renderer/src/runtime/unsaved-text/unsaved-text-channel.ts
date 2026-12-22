// Listens to each host holding this window's unsaved files, so the host can ask for their text.
import { useAppStore } from '@/store'
import { subscribeRuntimeRpc } from '@/runtime/runtime-rpc-subscribe'
import { errorMessage } from '../../../../shared/error-message'
import { hasRuntimeRpcErrorCode } from '../../../../shared/runtime-rpc-error-code'
import { UnsavedTextEventSchema } from '../../../../shared/unsaved-text/unsaved-text-protocol'
import { unsavedHostTarget, unsavedWorktreeIdsByHost } from './unsaved-editor-files'
import { createUnsavedTextResponder } from './unsaved-text-responder'

const RETRY_MS = 250
const MAX_RETRY_MS = 30_000

export type UnsavedTextChannels = {
  ensure: (host: string) => void
  /** Listens again after contact with a host was lost, which may also have upgraded it. */
  restart: (host: string) => void
  dispose: () => void
}

export function createUnsavedTextChannels(reporterId: string): UnsavedTextChannels {
  const open = new Map<string, () => void>()
  const unsupported = new Set<string>()
  const retries = new Map<string, ReturnType<typeof setTimeout>>()
  const attempts = new Map<string, number>()

  const close = (host: string): void => {
    clearTimeout(retries.get(host))
    retries.delete(host)
    open.get(host)?.()
    open.delete(host)
  }

  const ensure = (host: string): void => {
    if (unsupported.has(host) || open.has(host) || retries.has(host)) {
      return
    }
    const responder = createUnsavedTextResponder(host, reporterId)
    let unsubscribe: (() => void) | null = null
    let closed = false
    const stop = (): void => {
      closed = true
      responder.dispose()
      unsubscribe?.()
    }
    open.set(host, stop)

    const lost = (error?: unknown): void => {
      if (closed || open.get(host) !== stop) {
        return
      }
      close(host)
      if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
        // A host from before reverts never asks for unsaved text.
        unsupported.add(host)
        return
      }
      const attempt = attempts.get(host) ?? 0
      attempts.set(host, attempt + 1)
      retries.set(
        host,
        setTimeout(
          () => {
            retries.delete(host)
            if (unsavedWorktreeIdsByHost(useAppStore.getState()).has(host)) {
              ensure(host)
            }
          },
          Math.min(RETRY_MS * 2 ** attempt, MAX_RETRY_MS)
        )
      )
    }

    subscribeRuntimeRpc(
      unsavedHostTarget(host),
      'unsavedText.subscribe',
      { reporterId },
      {
        onEvent: (result) => {
          const event = UnsavedTextEventSchema.safeParse(result).data
          if (closed || !event) {
            return
          }
          if (event.type === 'end') {
            lost()
            return
          }
          attempts.delete(host)
          responder.handle(event)
        },
        onError: lost,
        onClose: () => lost()
      }
    ).then(
      (handle) => {
        if (closed) {
          handle.unsubscribe()
        } else {
          unsubscribe = handle.unsubscribe
        }
      },
      (error: unknown) => {
        console.warn('[unsaved-text] could not listen to a host:', errorMessage(error))
        lost(error)
      }
    )
  }

  return {
    ensure,
    restart: (host) => {
      unsupported.delete(host)
      attempts.delete(host)
      close(host)
      if (unsavedWorktreeIdsByHost(useAppStore.getState()).has(host)) {
        ensure(host)
      }
    },
    dispose: () => {
      for (const host of new Set([...open.keys(), ...retries.keys()])) {
        close(host)
      }
    }
  }
}
