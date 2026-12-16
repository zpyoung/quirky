import type { ReactNode } from 'react'
import type { ChatValues, ChatView } from '../../../../src/shared/plugins/chat-workflow'
import type { WorkflowSnapshot } from '../../../../src/shared/rpc-contract/agent-session-workflow-params'

export type WorkflowCardSurfaceProps = {
  snapshot: Extract<WorkflowSnapshot, { suspended: false }>
  surface: 'transcript' | 'sidePanel'
  blocks: ChatView['blocks']
  progress?: ChatView['progress']
  values: ChatValues
  busy: boolean
  onUpdate: (id: string, value: string | string[]) => void
  onAct: (id: string) => void
  renderNative: (blocks: ChatView['blocks'], progress?: ChatView['progress']) => ReactNode
}

export function canRenderWorkflowPanels(): boolean {
  return false
}

export function WorkflowCardSurface({ blocks, progress, renderNative }: WorkflowCardSurfaceProps) {
  return renderNative(blocks, progress)
}
