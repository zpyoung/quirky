import React from 'react'
import MermaidBlock from '@/components/editor/MermaidBlock'
import { useMermaidDiagramExpand } from '@/components/editor/use-mermaid-diagram-expand'
import { cn } from '@/lib/utils'

export default function CommentMermaidBlock({
  content,
  className,
  pendingContent,
  renderEnabled = true
}: {
  content: string
  className?: string
  pendingContent?: React.ReactNode
  renderEnabled?: boolean
}): React.JSX.Element {
  const expand = useMermaidDiagramExpand()

  if (pendingContent === undefined) {
    return (
      <div className={cn(className)}>
        <MermaidBlock content={content} onExpand={expand} />
      </div>
    )
  }

  return (
    <MermaidBlock
      content={content}
      className={className}
      pendingContent={pendingContent}
      renderEnabled={renderEnabled}
      onExpand={expand}
    />
  )
}
