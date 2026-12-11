import { useEffect, useState } from 'react'
import { subscribeRuntimeRpc } from '@/runtime/runtime-rpc-subscribe'
import { subscribeRuntimeHostContactRegained } from '@/runtime/runtime-host-contact-regained'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { isTerminalAskStatus } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import { ASK_REGISTRY_RUNTIME_CAPABILITY } from '../../../../shared/fork-ask-question-tool/ask-question-capability'
import type { AskStreamFrame } from '../../../../shared/fork-ask-question-tool/ask-question-schema'
import type { AskCardModel } from '../fork-ask-question-tool/ask-card-model'

export function useRemoteChatAsk(
  environmentId: string | null,
  paneKey: string
): AskCardModel | null {
  const [card, setCard] = useState<{
    environmentId: string
    paneKey: string
    model: AskCardModel
  } | null>(null)
  useEffect(() => {
    if (environmentId === null) {
      return
    }
    let stop: (() => void) | undefined
    let open: symbol | null = null
    const start = (): void => {
      if (open !== null) {
        return
      }
      const attempt = Symbol()
      open = attempt
      const asks = new Map<string, AskCardModel>()
      let hydrated = false
      const lost = (): void => {
        if (open !== attempt) {
          return
        }
        open = null
        const close = stop
        stop = undefined
        close?.()
        setCard(null)
      }
      const publish = (): void => {
        const model = asks.values().next().value
        setCard(model === undefined ? null : { environmentId, paneKey, model })
      }
      void runtimeEnvironmentSupportsCapability(environmentId, ASK_REGISTRY_RUNTIME_CAPABILITY)
        .then(async (supported) => {
          if (open !== attempt) {
            return
          }
          if (!supported) {
            lost()
            return
          }
          const subscription = await subscribeRuntimeRpc(
            { kind: 'environment', environmentId },
            'ask.subscribe',
            { paneKey },
            {
              onEvent: (value) => {
                if (open !== attempt) {
                  return
                }
                // SAFETY: the authenticated runtime's ask.subscribe stream emits AskStreamFrame.
                const frame = value as AskStreamFrame
                if (frame.type === 'end') {
                  lost()
                } else if (frame.type === 'watermark') {
                  hydrated = true
                  publish()
                } else if (frame.event.paneKey === paneKey) {
                  const event = frame.event
                  if (isTerminalAskStatus(event.status)) {
                    asks.delete(event.askId)
                  } else {
                    const previous = asks.get(event.askId)
                    const spec = event.spec ?? previous?.spec
                    if (spec) {
                      asks.set(event.askId, {
                        askId: event.askId,
                        status: event.status,
                        spec,
                        partial: event.partial ?? previous?.partial ?? {}
                      })
                    }
                  }
                  if (hydrated) {
                    publish()
                  }
                }
              },
              onClose: lost,
              onError: lost
            }
          )
          if (open === attempt) {
            stop = subscription.unsubscribe
          } else {
            subscription.unsubscribe()
          }
        })
        .catch(lost)
    }
    const off = subscribeRuntimeHostContactRegained(environmentId, start)
    start()
    return () => {
      open = null
      off()
      stop?.()
    }
  }, [environmentId, paneKey])
  return card?.environmentId === environmentId && card.paneKey === paneKey ? card.model : null
}
