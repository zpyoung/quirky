import React, { useRef } from 'react'
import MermaidBlock from './MermaidBlock'
import { useMermaidDiagramExpand } from './use-mermaid-diagram-expand'
import { useRestoreScrollPosition, useSaveScrollPosition } from './use-cached-scroll-position'

type MermaidViewerProps = {
  content: string
  filePath: string
}

// Why: MermaidViewer is the full-file counterpart to MermaidBlock (which
// renders fenced mermaid blocks inside markdown). When a user opens a .mmd
// or .mermaid file in diagram mode, the entire file content is the diagram
// source — no markdown wrapper, no frontmatter, just mermaid syntax.
export default function MermaidViewer({
  content,
  filePath
}: MermaidViewerProps): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const expandDiagram = useMermaidDiagramExpand()

  // Why: Each viewing mode (source vs diagram) produces different DOM heights.
  // Mode-scoped keys prevent restoring a source-mode scroll position in diagram
  // mode (same reasoning as MarkdownPreview's scrollCacheKey).
  const scrollCacheKey = `${filePath}:mermaid-diagram`

  useSaveScrollPosition(rootRef, scrollCacheKey)
  // mermaid.render() is async, so the SVG may not exist on the first frame.
  useRestoreScrollPosition(rootRef, scrollCacheKey, content)

  return (
    <div ref={rootRef} className="mermaid-viewer h-full min-h-0 overflow-auto scrollbar-editor">
      <div className="mermaid-viewer-canvas">
        {/* Why: DOMPurify's SVG profile strips <foreignObject> elements that
           mermaid uses for HTML labels. Force SVG-native <text> labels so
           they survive sanitization — same fix as the markdown preview path. */}
        <MermaidBlock content={content.trim()} onExpand={expandDiagram} />
      </div>
    </div>
  )
}
