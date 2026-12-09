import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Maximize2 } from 'lucide-react'
import {
  mermaidSvgHasAuthoredLabelColors,
  readableMermaidLabels,
  standaloneMermaidSvg
} from './mermaid-diagram'
import { mermaidRenderer } from './mermaid-renderer'
import { translate } from '@/i18n/i18n'

/** A diagram with the page background it was themed against. */
export type RenderedMermaidDiagram = { svg: string; background?: string }

type MermaidBlockProps = {
  content: string
  className?: string
  pendingContent?: React.ReactNode
  renderEnabled?: boolean
  onRenderComplete?: () => void
  onExpand?: (diagram: RenderedMermaidDiagram) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : translate('auto.components.editor.MermaidBlock.invalidSyntax', 'Invalid mermaid syntax')
}

/**
 * Renders a mermaid diagram string as SVG. Falls back to raw source with an
 * error banner if the syntax is invalid, so it never breaks the rest of the preview.
 */
export default function MermaidBlock({
  content,
  className,
  pendingContent,
  renderEnabled = true,
  onRenderComplete,
  onExpand
}: MermaidBlockProps): React.JSX.Element {
  // Pele IDs may only hold letters, digits, - and _.
  const idPrefix = `quirky-mermaid-${useId().replace(/[^\w-]/g, '')}`
  const [loadError, setLoadError] = useState<string | null>(null)
  // While disabled (a streaming fence), skip type detection on every growing revision.
  const readRenderer = () => (renderEnabled ? mermaidRenderer.read(content) : null)
  // the server snapshot lets static markup (comment previews) render the loading state
  const renderer = useSyncExternalStore(mermaidRenderer.subscribe, readRenderer, readRenderer)

  useEffect(() => {
    if (!renderEnabled || renderer) {
      return
    }
    let cancelled = false
    mermaidRenderer
      .load(content)
      .catch((error: unknown) => !cancelled && setLoadError(errorMessage(error)))
    return () => {
      cancelled = true
    }
  }, [content, renderEnabled, renderer])

  const result = useMemo((): RenderedMermaidDiagram | { error: string } | null => {
    if (!renderer) {
      return renderEnabled && loadError ? { error: loadError } : null
    }
    try {
      return { svg: renderer(content, idPrefix).svg }
    } catch (error) {
      return { error: errorMessage(error) }
    }
  }, [content, idPrefix, loadError, renderEnabled, renderer])

  useLayoutEffect(() => {
    if (result) {
      onRenderComplete?.()
    }
  }, [result, onRenderComplete])

  if ((!renderEnabled || result === null) && pendingContent !== undefined) {
    return <>{pendingContent}</>
  }

  const diagram =
    result && 'error' in result ? (
      <div className="mermaid-block">
        <div className="mermaid-error">
          {translate('auto.components.editor.MermaidBlock.dcc132e691', 'Diagram error:')}{' '}
          {result.error}
        </div>
        <pre>
          <code>{content}</code>
        </pre>
      </div>
    ) : result && onExpand ? (
      <ExpandableDiagram diagram={result} onExpand={onExpand} />
    ) : (
      <DrawnDiagram svg={result?.svg} />
    )
  return className ? <div className={className}>{diagram}</div> : diagram
}

function DrawnDiagram({ svg }: { svg?: string }): React.JSX.Element {
  const blockRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const drawn = blockRef.current?.querySelector('svg')
    if (!drawn || !svg || !mermaidSvgHasAuthoredLabelColors(svg)) {
      return
    }
    readableMermaidLabels(drawn)
    // Re-check when the theme repaints the root; only diagrams with authored label colours watch, and
    // only a palette change (not a zoom write to the same style attribute) rescans their labels.
    const palette = (): string => {
      const style = getComputedStyle(drawn)
      return `${style.getPropertyValue('--pele-surface')}|${style.getPropertyValue('--pele-bg')}`
    }
    let painted = palette()
    const themeChange = new MutationObserver(() => {
      const next = palette()
      if (next !== painted) {
        painted = next
        readableMermaidLabels(drawn)
      }
    })
    themeChange.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-code-editor-theme']
    })
    return () => themeChange.disconnect()
  }, [svg])
  return (
    <div
      ref={blockRef}
      className="mermaid-block"
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  )
}

function ExpandableDiagram({
  diagram,
  onExpand
}: {
  diagram: RenderedMermaidDiagram
  onExpand: (diagram: RenderedMermaidDiagram) => void
}): React.JSX.Element {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const label = translate('auto.components.editor.MermaidBlock.expand', 'Expand diagram')
  const expand = (): void => {
    const drawn =
      buttonRef.current?.parentElement?.querySelector<SVGSVGElement>('.mermaid-block > svg')
    if (drawn) {
      onExpand(standaloneMermaidSvg(drawn))
    }
  }
  return (
    <div
      className="group/diagram relative cursor-zoom-in"
      onClick={() => {
        // Why: dragging across labels selects text; only a plain click expands.
        if (window.getSelection()?.isCollapsed === false) {
          return
        }
        // Why: closing the viewer returns focus to whatever was focused when it opened.
        buttonRef.current?.focus({ preventScroll: true })
        expand()
      }}
    >
      <DrawnDiagram svg={diagram.svg} />
      <button
        ref={buttonRef}
        type="button"
        data-quirky-export-hide="true"
        aria-label={label}
        title={label}
        onClick={(event) => {
          event.stopPropagation()
          expand()
        }}
        className="absolute top-0 right-0 flex size-6 items-center justify-center rounded-md bg-background/80 text-muted-foreground transition-opacity hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none can-hover:opacity-0 can-hover:group-hover/diagram:opacity-100 can-hover:focus-visible:opacity-100"
      >
        <Maximize2 className="size-3.5" />
      </button>
    </div>
  )
}
