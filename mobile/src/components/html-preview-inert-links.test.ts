// @vitest-environment happy-dom
// The render check measures what a browser paints; this checks which attributes are removed.
import { describe, expect, it } from 'vitest'
import { htmlPreviewWithInertLinks } from './html-preview-inert-links'

/** The rewritten document, re-parsed, so every case reads a tree rather than a string. */
function inert(html: string): Document {
  return new DOMParser().parseFromString(htmlPreviewWithInertLinks(html), 'text/html')
}

const ARTIFACT =
  '<!doctype html><html><head><title>A</title></head><body>' +
  '<h1 id="marker">text</h1>' +
  '<a id="top" href="https://example.com/a" target="_top">tap</a>' +
  '<a id="blank" href="https://example.com/b" target="_blank">window</a>' +
  '<a id="root" href="/">root</a>' +
  '<a id="empty" href="">empty</a>' +
  '<a id="frag" href="#target" target="_top">contents</a>' +
  '<h2 id="target">T</h2>' +
  '<a id="named" name="anchor">named</a>' +
  '<img id="mapped" src="x.png" usemap="#m" />' +
  '<map name="m"><area id="area" href="https://example.com/c" shape="rect" coords="0,0,1,1" /></map>' +
  '<svg viewBox="0 0 1 1"><a id="svglink" href="https://example.com/d"><rect /></a></svg>' +
  '</body></html>'

describe('an artifact rendered for a shell that cannot open a link', () => {
  it('leaves no element a browser would treat as a link', () => {
    expect(inert(ARTIFACT).querySelectorAll('a[href], area[href]')).toHaveLength(0)
  })

  // Activating `#target` under `about:srcdoc` navigates the frame and loses the artifact.
  it('inerts a fragment link too, because a fragment is not a scroll in this frame', () => {
    const doc = inert(ARTIFACT)
    expect(doc.getElementById('frag')?.hasAttribute('href')).toBe(false)
    expect(doc.getElementById('frag')?.hasAttribute('target')).toBe(false)
    expect(doc.getElementById('frag')?.textContent).toBe('contents')
    expect(doc.getElementById('target')?.textContent).toBe('T')
    expect(doc.getElementById('empty')?.hasAttribute('href')).toBe(false)
  })

  it('keeps the text, the headings and the images the author wrote', () => {
    const doc = inert(ARTIFACT)
    expect(doc.getElementById('marker')?.textContent).toBe('text')
    expect(doc.getElementById('top')?.textContent).toBe('tap')
    expect(doc.getElementById('blank')?.textContent).toBe('window')
    expect(doc.getElementById('mapped')?.getAttribute('src')).toBe('x.png')
    expect(doc.title).toBe('A')
    expect([...doc.querySelectorAll('a')].map((one) => one.id)).toEqual([
      'top',
      'blank',
      'root',
      'empty',
      'frag',
      'named',
      'svglink'
    ])
  })

  it('drops the target with the href, so no non-link carries link markup', () => {
    const doc = inert(ARTIFACT)
    expect(doc.getElementById('top')?.hasAttribute('target')).toBe(false)
    expect(doc.getElementById('blank')?.hasAttribute('target')).toBe(false)
  })

  it('reaches an image map and an SVG link, which a pass over `a[href]` alone would not', () => {
    const doc = inert(ARTIFACT)
    expect(doc.getElementById('area')?.hasAttribute('href')).toBe(false)
    expect(doc.getElementById('area')?.getAttribute('shape')).toBe('rect')
    expect(doc.getElementById('svglink')?.hasAttribute('href')).toBe(false)
  })

  it('leaves an anchor that was never a link alone, which is most of what a document has', () => {
    expect(inert(ARTIFACT).getElementById('named')?.getAttribute('name')).toBe('anchor')
  })

  it('keeps the doctype whole, identifiers and all', () => {
    const doctypeOf = (html: string) => htmlPreviewWithInertLinks(html).split('>')[0] ?? ''
    expect(doctypeOf(ARTIFACT).toLowerCase()).toBe('<!doctype html')
    expect(
      doctypeOf('<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"><html><body>x')
    ).toBe('<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"')
    const strict =
      '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">'
    expect(htmlPreviewWithInertLinks(`${strict}<html><body>x`)).toContain(strict)
    expect(htmlPreviewWithInertLinks('<html><body>x</body></html>').toLowerCase()).not.toContain(
      '<!doctype'
    )
  })

  // A parser drops the first newline of these blocks and neither engine's serialiser restores it.
  it('writes back the leading newline the serialiser owes each preformatted block', () => {
    const out = htmlPreviewWithInertLinks(
      '<!doctype html><html><body><pre id="p">\n\nkept</pre>' +
        '<listing>\n\nalso</listing><textarea>\n\nfield</textarea>' +
        '<pre id="q">no newline</pre></body></html>'
    )
    expect(out).toContain('<pre id="p">\n\n\nkept</pre>')
    expect(out).toContain('<listing>\n\n\nalso</listing>')
    expect(out).toContain('<textarea>\n\n\nfield</textarea>')
    expect(out).toContain('<pre id="q">no newline</pre>')
  })

  it('does not run or fetch what the artifact carries, because nothing here has a context', () => {
    const out = htmlPreviewWithInertLinks(
      '<!doctype html><html><body><script>window.__ran = 1</script><a href="/x">a</a></body></html>'
    )
    expect(out).toContain('window.__ran = 1')
    expect('__ran' in globalThis).toBe(false)
  })

  it('leaves an href inside a comment where a regex pass would have found it', () => {
    const doc = inert(
      '<!doctype html><html><body><!-- <a href="https://example.com/x">c</a> -->' +
        '<a id="real" href="https://example.com/z">r</a></body></html>'
    )
    expect(doc.body.innerHTML).toContain('href="https://example.com/x"')
    expect(doc.getElementById('real')?.hasAttribute('href')).toBe(false)
  })

  // The frame attaches a declarative shadow root, but `querySelectorAll` skips template content.
  it('reaches a link inside a declarative shadow root, and inside one nested in it', () => {
    const doc = inert(
      '<!doctype html><html><body><div id="host">' +
        '<template shadowrootmode="open">' +
        '<a id="shadow" href="https://example.com/s" target="_top">s</a>' +
        '<div><template shadowrootmode="open">' +
        '<a id="deep" href="https://example.com/d">d</a>' +
        '<a id="deepfrag" href="#inside">f</a>' +
        '</template></div>' +
        '</template></div></body></html>'
    )
    const outer = doc.querySelector('template')?.content
    expect(outer?.getElementById('shadow')?.hasAttribute('href')).toBe(false)
    expect(outer?.getElementById('shadow')?.hasAttribute('target')).toBe(false)
    expect(outer?.getElementById('shadow')?.textContent).toBe('s')
    const inner = outer?.querySelector('template')?.content
    expect(inner?.getElementById('deep')?.hasAttribute('href')).toBe(false)
    expect(inner?.getElementById('deepfrag')?.hasAttribute('href')).toBe(false)
  })
})
