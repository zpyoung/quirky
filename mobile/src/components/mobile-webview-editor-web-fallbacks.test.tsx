// Importing `react-native-webview` on the page throws, so these pin the web siblings' shape.
import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
vi.mock('react-native', async () => {
  const React = await import('react')
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement(name, props, children)
  const TextInput = React.forwardRef<unknown, { children?: React.ReactNode }>(
    ({ children, ...props }, ref) => React.createElement('TextInput', { ...props, ref }, children)
  )
  return (await import('../test-support/native-module-stubs')).reactNativeStub({
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput,
    View: host('View')
  })
})

vi.mock('./TextInputModal', async () => {
  const React = await import('react')
  return {
    TextInputModal: (props: Record<string, unknown>) => React.createElement('TextInputModal', props)
  }
})

import { MobileHtmlPreview, MOBILE_HTML_PREVIEW_SANDBOX } from './MobileHtmlPreview'
import { MobileRichMarkdownEditor } from './MobileRichMarkdownEditor'

function findHosts(renderer: ReactTestRenderer, type: string) {
  return renderer.root.findAll((node) => String(node.type) === type)
}

type EditorProps = React.ComponentProps<typeof MobileRichMarkdownEditor>

function renderEditor(props: Partial<EditorProps> = {}): ReactTestRenderer {
  const editorProps: EditorProps = {
    content: 'body',
    editable: true,
    onChange: vi.fn(),
    ...props
  }
  return mountTree(createElement(MobileRichMarkdownEditor, editorProps))
}

const renderSourceMarker = () => createElement('SourceView', null)

function renderPreview(
  html = '<h1>hi</h1>',
  renderSource: () => React.ReactElement = renderSourceMarker
): ReactTestRenderer {
  return mountTree(createElement(MobileHtmlPreview, { html, renderSource }))
}

describe('the rich markdown editor on the page', () => {
  it('renders no plain field, because the document it degraded to is gone', () => {
    const renderer = renderEditor({ content: '# Title\n\nbody' })
    expect(findHosts(renderer, 'TextInput')).toEqual([])
  })

  it('renders the fifteen-command toolbar the phone renders', () => {
    const renderer = renderEditor()
    const buttons = findHosts(renderer, 'Pressable')
    expect(buttons).toHaveLength(15)
    expect(buttons.map((node) => node.props.accessibilityLabel)).toContain('Image')
    expect(buttons.filter((node) => node.props.disabled === true)).toEqual([])
  })

  it('disables every command against a document that cannot be edited', () => {
    const renderer = renderEditor({ editable: false })
    const buttons = findHosts(renderer, 'Pressable')
    expect(buttons).toHaveLength(15)
    expect(buttons.filter((node) => node.props.disabled !== true)).toEqual([])
  })

  it('keeps the URL modal mounted and closed until a command asks for one', () => {
    // Both shells cancel `window.prompt` unseen, so the page carries its own modal.
    const renderer = renderEditor()
    const modals = findHosts(renderer, 'TextInputModal')
    expect(modals).toHaveLength(1)
    expect(modals[0]?.props.visible).toBe(false)
  })

  it('never calls onKeyboardInsetChange, because the screen measures the same viewport', () => {
    const onKeyboardInsetChange = vi.fn()
    renderEditor({ onKeyboardInsetChange })
    expect(onKeyboardInsetChange).not.toHaveBeenCalled()
  })
})

describe('the html preview on the page', () => {
  it('renders the artifact in a frame that can run nothing, and keeps the toggle', () => {
    const renderer = renderPreview()
    const frames = findHosts(renderer, 'iframe')
    expect(frames).toHaveLength(1)
    expect(frames[0]?.props.srcDoc).toBe('<h1>hi</h1>')
    expect(frames[0]?.props.sandbox).toBe(MOBILE_HTML_PREVIEW_SANDBOX)
    expect(MOBILE_HTML_PREVIEW_SANDBOX.split(' ')).not.toContain('allow-scripts')
    expect(MOBILE_HTML_PREVIEW_SANDBOX.split(' ')).not.toContain('allow-same-origin')
    expect(findHosts(renderer, 'Pressable')).toHaveLength(2)
  })

  it('shows the source when the toggle is flipped, and takes the frame away with it', () => {
    const renderSource = vi.fn(renderSourceMarker)
    const renderer = renderPreview('<h1>hi</h1>', renderSource)
    expect(findHosts(renderer, 'SourceView')).toHaveLength(0)

    const toSource = findHosts(renderer, 'Pressable').find(
      (node) => node.props.accessibilityLabel === 'View HTML source'
    )
    expect(toSource).toBeDefined()
    act(() => toSource?.props.onPress())

    expect(findHosts(renderer, 'SourceView')).toHaveLength(1)
    expect(renderSource).toHaveBeenCalled()
    expect(findHosts(renderer, 'iframe')).toHaveLength(0)
  })

  it('says which side of the toggle is showing', () => {
    const renderer = renderPreview()
    const toggles = () => findHosts(renderer, 'Pressable')
    expect(toggles()).toHaveLength(2)
    expect(toggles().map((node) => node.props.accessibilityRole)).toEqual(['tab', 'tab'])
    expect(
      findHosts(renderer, 'View').filter((node) => node.props.accessibilityRole === 'tablist')
    ).toHaveLength(1)
    expect(toggles().map((node) => node.props.accessibilityState?.selected)).toEqual([true, false])

    act(() => toggles()[1]?.props.onPress())
    expect(toggles().map((node) => node.props.accessibilityState?.selected)).toEqual([false, true])
  })

  it('never puts the artifact anywhere but the frame', () => {
    const renderer = renderPreview('<script>alert(1)</script>')
    const tree = JSON.stringify(renderer.toJSON())
    expect(findHosts(renderer, 'iframe')[0]?.props.srcDoc).toBe('<script>alert(1)</script>')
    expect(tree.split('alert(1)')).toHaveLength(2)
    expect(tree).not.toContain('dangerouslySetInnerHTML')
  })
})
