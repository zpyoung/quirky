import { EventEmitter } from 'node:events'

export const TRUSTED_RENDERER_ID = 1

/** An app-window sender that the registered trusted renderer id (TRUSTED_RENDERER_ID) accepts. */
export function trustedRendererSender(): EventEmitter & {
  id: number
  mainFrame: object
  getType: () => 'window'
  isDestroyed: () => boolean
} {
  return Object.assign(new EventEmitter(), {
    id: TRUSTED_RENDERER_ID,
    mainFrame: {},
    getType: (): 'window' => 'window',
    isDestroyed: () => false
  })
}

export function trustedRendererEvent(sender = trustedRendererSender()): {
  sender: ReturnType<typeof trustedRendererSender>
  senderFrame: object
} {
  return { sender, senderFrame: sender.mainFrame }
}
