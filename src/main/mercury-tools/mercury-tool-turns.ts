// The turns Quirky dispatched on each Mercury chat, by the admission id the owner gave each one. A
// tool call names its turn, and the bridge acts only for a turn found here. A call that beats its
// receipt waits for that exact id while the send is still in flight, and never takes another turn's.
// Each turn keeps who Quirky recorded sending it, null when nothing did.

import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'

const RECEIPT_WAIT_MS = 10_000

type ChatTurns = {
  admitted: Map<string, MercuryDispatchOrigin | null>
  submitting: number
  waiters: Set<() => void>
}

export class MercuryToolTurns {
  private readonly chats = new Map<string, ChatTurns>()
  private readonly closeListeners = new Set<(chatKey: string) => void>()

  /** A send is on its way; returns the call that marks it settled, admitted or not. */
  submitting(chatKey: string): () => void {
    const chat = this.chat(chatKey)
    chat.submitting += 1
    let done = false
    return () => {
      if (!done) {
        done = true
        chat.submitting -= 1
        this.wake(chat)
        this.prune(chatKey)
      }
    }
  }

  admit(chatKey: string, turnId: string, origin: MercuryDispatchOrigin | null): void {
    const chat = this.chat(chatKey)
    chat.admitted.set(turnId, origin)
    this.wake(chat)
  }

  /** Who Quirky recorded sending an admitted turn; null for an unknown turn or an unmarked one. */
  originOf(chatKey: string, turnId: string): MercuryDispatchOrigin | null {
    return this.chats.get(chatKey)?.admitted.get(turnId) ?? null
  }

  end(chatKey: string, turnId: string): void {
    this.chats.get(chatKey)?.admitted.delete(turnId)
    this.prune(chatKey)
  }

  /** A chat that detached or closed: none of its turns can call for it any more. */
  endSession(chatKey: string): void {
    const chat = this.chats.get(chatKey)
    this.chats.delete(chatKey)
    if (chat) {
      this.wake(chat)
    }
    for (const listener of this.closeListeners) {
      listener(chatKey)
    }
  }

  onSessionEnded(listener: (chatKey: string) => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  isAdmitted(chatKey: string, turnId: string): boolean {
    return this.chats.get(chatKey)?.admitted.has(turnId) === true
  }

  /** Whether `turnId` is an admitted turn of `chatKey`, waiting only while a send is in flight. */
  async admitted(chatKey: string, turnId: string, timeoutMs = RECEIPT_WAIT_MS): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const chat = this.chats.get(chatKey)
      if (chat?.admitted.has(turnId)) {
        return true
      }
      const remaining = deadline - Date.now()
      if (!chat || chat.submitting === 0 || remaining <= 0) {
        return false
      }
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer)
          chat.waiters.delete(finish)
          resolve()
        }
        const timer = setTimeout(finish, remaining)
        chat.waiters.add(finish)
      })
    }
  }

  private chat(chatKey: string): ChatTurns {
    let chat = this.chats.get(chatKey)
    if (!chat) {
      chat = { admitted: new Map(), submitting: 0, waiters: new Set() }
      this.chats.set(chatKey, chat)
    }
    return chat
  }

  private wake(chat: ChatTurns): void {
    for (const waiter of chat.waiters) {
      waiter()
    }
  }

  private prune(chatKey: string): void {
    const chat = this.chats.get(chatKey)
    if (chat && chat.admitted.size === 0 && chat.submitting === 0 && chat.waiters.size === 0) {
      this.chats.delete(chatKey)
    }
  }
}
