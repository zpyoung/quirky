import { ChatMarkdown } from '../markdown'
import { useRequiredWorkflowEnv } from './workflow-env'

const MERMAID_FENCE_OPEN = '```mermaid'
const MERMAID_FENCE_CLOSE = '```'

/** The agent's markdown on the chat renderer, with links and file chips opening through the chat. */
export function WorkflowMarkdown({ text }: { text: string }): React.JSX.Element {
  const { markdown } = useRequiredWorkflowEnv()
  return (
    <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
      <ChatMarkdown
        text={text}
        onOpenLink={markdown.onOpenLink}
        {...(markdown.assets ? { assets: markdown.assets } : {})}
      />
    </div>
  )
}

/** Mermaid source from a step, drawn by the chat renderer's own diagram block. */
export function WorkflowDiagram({ source }: { source: string }): React.JSX.Element {
  return <WorkflowMarkdown text={mermaidFence(source)} />
}

function mermaidFence(source: string): string {
  return [MERMAID_FENCE_OPEN, source, MERMAID_FENCE_CLOSE].join('\n')
}
