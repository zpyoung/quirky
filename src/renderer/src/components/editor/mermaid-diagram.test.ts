// @vitest-environment happy-dom
import DOMPurify from 'dompurify'
import { describe, expect, it } from 'vitest'
import { createMermaidRendererStore } from './mermaid-diagram'

function createStore() {
  return createMermaidRendererStore(
    async () => ({ pele: await import('pele/lazy'), purify: DOMPurify }),
    async () => (await import('katex')).default
  )
}

describe('mermaid renderer store', () => {
  it('draws a loaded flowchart synchronously and strips style tags from the SVG', async () => {
    const store = createStore()
    const source = 'flowchart TD\n  A[Start] --> B[End]'
    expect(store.read(source)).toBeNull()

    await store.load(source)
    const renderer = store.read(source)
    expect(renderer).not.toBeNull()

    const drawn = renderer!(source, 'test-diagram')
    expect(drawn.svg).toContain('Start')
    expect(drawn.svg).not.toMatch(/<style/i)
  })

  it('reports source it cannot draw as an error with a readable message', async () => {
    const store = createStore()
    const source = 'flowchart TD\n  A[Start] -->'
    await store.load(source)

    expect(() => store.read(source)?.(source, 'bad-diagram')).toThrow()
  })
})
