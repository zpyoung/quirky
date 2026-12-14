import { createContext, useContext } from 'react'
import type { ChatMarkdownAssets } from '../markdown'
import type { WorkflowController } from './use-workflow'

/** What the cards, panel and review views of one chat's workflow draw from and act through. */
export type WorkflowEnv = WorkflowController & {
  markdown: { assets: ChatMarkdownAssets | undefined; onOpenLink: (href: string) => void }
}

/** What a chat's mount supplies; the chat view adds the markdown wiring it already holds. */
export type WorkflowEnvInput = Omit<WorkflowEnv, 'markdown'>

export const WorkflowEnvContext = createContext<WorkflowEnv | null>(null)

/** The workflow of the chat around this component, or null in a chat that has none. */
export function useWorkflowEnv(): WorkflowEnv | null {
  return useContext(WorkflowEnvContext)
}

export function useRequiredWorkflowEnv(): WorkflowEnv {
  const env = useContext(WorkflowEnvContext)
  if (!env) {
    throw new Error('Workflow views render inside a chat that has a workflow')
  }
  return env
}
