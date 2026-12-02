import { createContext, useContext } from 'react'
import type { ChatMarkdownAssets } from '../markdown'
import type { BrainstormController } from './use-brainstorm'

/** What the cards, panel and review views of one chat's brainstorm draw from and act through. */
export type BrainstormEnv = BrainstormController & {
  markdown: { assets: ChatMarkdownAssets | undefined; onOpenLink: (href: string) => void }
  openUxReview: (stepId: string) => void
  openSpecReview: (stepId: string) => void
}

/** What a chat's mount supplies; the chat view adds the markdown wiring it already holds. */
export type BrainstormEnvInput = Omit<BrainstormEnv, 'markdown'>

export const BrainstormEnvContext = createContext<BrainstormEnv | null>(null)

/** The brainstorm of the chat around this component, or null in a chat that has none. */
export function useBrainstormEnv(): BrainstormEnv | null {
  return useContext(BrainstormEnvContext)
}

export function useRequiredBrainstormEnv(): BrainstormEnv {
  const env = useContext(BrainstormEnvContext)
  if (!env) {
    throw new Error('Brainstorm views render inside a chat that has a brainstorm')
  }
  return env
}
