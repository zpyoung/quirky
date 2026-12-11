// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { loadsImages, sanitizeSvg } from './mermaid-safety'

describe('loadsImages', () => {
  it.each([
    'flowchart LR\n A@{ img: "https://example.invalid/diagram.png" }',
    'flowchart LR\n A["&lt;img src=diagram.png&gt;"]',
    'flowchart LR\n A --> B\n classDef x background:url(diagram.png)\n class A x',
    'mindmap\n  root((r))\n    a["<table background=\'diagram.png\'>x</table>"]'
  ])('refuses diagrams with resources: %j', (source) => {
    expect(loadsImages(source)).toBe(true)
  })

  it.each([
    'flowchart LR\n A[Start] --> B{Is a < b?}',
    'mindmap\n  root((r))\n    child',
    'flowchart LR\n A["a <b>bold</b>"] --> B'
  ])('allows ordinary diagram text: %j', (source) => {
    expect(loadsImages(source)).toBe(false)
  })
})

describe('sanitizeSvg', () => {
  it('drops SVG images, external links, and embedded HTML while keeping the label', () => {
    const clean = sanitizeSvg(
      '<svg viewBox="0 0 10 10"><image href="diagram.png"/><a href="/docs"><text>drawn</text></a><foreignObject><div>Label HTML</div></foreignObject></svg>'
    )
    expect(clean).toContain('drawn')
    expect(clean).not.toMatch(/diagram\.png|\/docs|foreignObject/i)
  })

  it('keeps the renderer’s internal marker references', () => {
    const clean = sanitizeSvg(
      '<svg viewBox="0 0 10 10"><defs><marker id="m"></marker></defs><path marker-end="url(#m)" d="M0 0L5 5"/></svg>'
    )
    expect(clean).toContain('url(#m)')
  })
})
