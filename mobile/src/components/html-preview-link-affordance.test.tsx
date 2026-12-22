// @vitest-environment happy-dom
// The node resolver picks the native grant hook (always true), so it is mocked to reach both arms.
import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'

const shell = { opensLinks: true }

vi.mock('./use-html-preview-link-grant', () => ({
  useHtmlPreviewLinkGrant: () => shell.opensLinks
}))

const { MobileHtmlPreview, MOBILE_HTML_PREVIEW_SANDBOX, MOBILE_HTML_PREVIEW_SEALED_SANDBOX } =
  await import('./MobileHtmlPreview')

const ARTIFACT =
  '<!doctype html><html><body><a id="x" href="https://example.com/a">tap</a></body></html>'

function findHosts(renderer: ReactTestRenderer, tag: string) {
  return renderer.root.findAll((node) => String(node.type) === tag)
}

const mount = (): ReactTestRenderer =>
  mountTree(
    createElement(MobileHtmlPreview, {
      html: ARTIFACT,
      renderSource: () => createElement('SourceView', null)
    })
  )

function frameOf(opensLinks: boolean) {
  shell.opensLinks = opensLinks
  const frames = findHosts(mount(), 'iframe')
  expect(frames).toHaveLength(1)
  return frames[0]?.props
}

afterEach(() => {
  shell.opensLinks = true
})

describe('the frame the preview mounts for each answer the shell gives', () => {
  it('hands the artifact over untouched when the shell can open a link', () => {
    const frame = frameOf(true)
    expect(frame?.srcDoc).toBe(ARTIFACT)
    expect(frame?.sandbox).toBe(MOBILE_HTML_PREVIEW_SANDBOX)
  })

  it('hands over an artifact with no link, in a frame that cannot navigate, when it cannot', () => {
    const frame = frameOf(false)
    expect(frame?.sandbox).toBe(MOBILE_HTML_PREVIEW_SEALED_SANDBOX)
    expect(frame?.srcDoc).not.toContain('href')
    expect(frame?.srcDoc).toContain('tap')
    expect(frame?.srcDoc).toContain('id="x"')
  })

  // No `sandbox` attribute at all would grant every capability.
  it('seals the frame with a sandbox that grants nothing, rather than dropping the attribute', () => {
    expect(MOBILE_HTML_PREVIEW_SEALED_SANDBOX).toBe('')
    expect(frameOf(false)?.sandbox).toBe('')
    expect(MOBILE_HTML_PREVIEW_SANDBOX.split(' ')).toContain(
      'allow-top-navigation-by-user-activation'
    )
  })

  it('takes the frame away when Source is showing, on either answer', () => {
    for (const opensLinks of [true, false]) {
      shell.opensLinks = opensLinks
      const renderer = mount()
      expect(findHosts(renderer, 'iframe'), String(opensLinks)).toHaveLength(1)
      const toSource = findHosts(renderer, 'Pressable').find(
        (node) => node.props.accessibilityLabel === 'View HTML source'
      )
      expect(toSource, String(opensLinks)).toBeDefined()
      act(() => toSource?.props.onPress())
      expect(findHosts(renderer, 'SourceView'), String(opensLinks)).toHaveLength(1)
      expect(findHosts(renderer, 'iframe'), String(opensLinks)).toHaveLength(0)
    }
  })
})
