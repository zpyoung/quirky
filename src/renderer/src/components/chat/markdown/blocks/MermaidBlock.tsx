import { translate } from '@/i18n/i18n'
import { useEffect, useId, useMemo, useState } from 'react'
import { mermaidRenderer } from '@/components/editor/mermaid-renderer'
import { Button } from '@/components/ui/button'
import type { FenceProps } from '../types'
import { BlockFrame, CodeBlock, CopyButton } from './CodeBlock'
import { loadsImages, sanitizeSvg } from './mermaid-safety'
import { RenderError } from './RenderError'

type Outcome =
  | { kind: 'pending' }
  | { kind: 'ready'; svg: string }
  | { kind: 'failed'; message: string }

/** The first and last lines of a mermaid error, which carry the position and the expectation without the echoed source. */
function summarize(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const kept = lines.length > 2 ? [lines[0], lines.at(-1)] : lines
  return kept.join(': ').replace(/:\s*:/g, ':')
}

const REFUSED: Outcome = { kind: 'failed', message: 'it loads remote images' }
const PENDING: Outcome = { kind: 'pending' }

/** A `mermaid` fence: plain source while streaming, a sanitized diagram once complete. */
export function MermaidFence({ code, isIncomplete, language, meta }: FenceProps) {
  const id = `qmd-mermaid-${useId().replace(/[^\w-]/g, '')}`
  const refused = useMemo(() => !isIncomplete && loadsImages(code), [code, isIncomplete])
  const [drawing, setDrawing] = useState<{ code: string; outcome: Outcome } | null>(null)
  const [showSource, setShowSource] = useState(false)
  const outcome = refused ? REFUSED : drawing?.code === code ? drawing.outcome : PENDING

  useEffect(() => {
    if (isIncomplete || refused) {
      return
    }
    let live = true
    void (async () => {
      try {
        let draw = mermaidRenderer.read(code)
        if (!draw) {
          await mermaidRenderer.load(code)
          if (!live) {
            return
          }
          draw = mermaidRenderer.read(code)
        }
        if (!draw) {
          throw new Error('The diagram renderer did not load.')
        }
        setDrawing({ code, outcome: { kind: 'ready', svg: sanitizeSvg(draw(code, id).svg) } })
      } catch (error) {
        if (live) {
          setDrawing({ code, outcome: { kind: 'failed', message: summarize(error) } })
        }
      }
    })()
    return () => {
      live = false
    }
  }, [code, id, isIncomplete, refused])

  if (isIncomplete || outcome.kind === 'pending') {
    return <CodeBlock code={code} language={language} meta={meta} isIncomplete={isIncomplete} />
  }
  if (outcome.kind === 'failed') {
    return (
      <>
        <RenderError
          message={translate(
            'components.chat.markdown.diagramFailed',
            "Couldn't draw this diagram: {{message}}. Showing the source.",
            { message: outcome.message }
          )}
        />
        <CodeBlock code={code} language={language} meta={meta} isIncomplete={false} />
      </>
    )
  }
  return (
    <BlockFrame
      label="mermaid"
      language="mermaid"
      actions={
        <>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-qmd-button=""
            aria-pressed={showSource}
            onClick={() => setShowSource((value) => !value)}
          >
            {showSource
              ? translate('components.chat.markdown.diagramToggle', 'Diagram')
              : translate('components.chat.markdown.diagramSourceToggle', 'Source')}
          </Button>
          <CopyButton code={code} />
        </>
      }
      state={{ 'data-qmd-data': 'mermaid' }}
    >
      {showSource ? (
        <pre className="qmd-source">{code}</pre>
      ) : (
        <div className="qmd-figure-body" dangerouslySetInnerHTML={{ __html: outcome.svg }} />
      )}
    </BlockFrame>
  )
}
