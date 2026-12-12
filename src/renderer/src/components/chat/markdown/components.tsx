import { translate } from '@/i18n/i18n'
import { Children, Fragment, cloneElement, createContext, isValidElement, useContext } from 'react'
import type { ComponentProps, MouseEvent, ReactNode } from 'react'
import type { Components, CustomRenderer, ExtraProps } from 'streamdown'
import { useIsCodeFenceIncomplete } from 'streamdown'
import { routeNativeChatHref } from '../../../../../shared/native-chat-href-routing'
import { Blockquote } from './blocks/Alert'
import { CodeBlock } from './blocks/CodeBlock'
import { ChartFence, JsonFence, TableFence } from './blocks/DataBlocks'
import { MermaidFence } from './blocks/MermaidBlock'
import { TargetChip } from './blocks/TargetChip'
import { RemoteImageChip } from './blocks/RemoteImageChip'
import { RenderError } from './blocks/RenderError'
import { TableFrame } from './blocks/TableFrame'
import type { OpenFenceAtEnd } from './fences'
import { explainMath, readMathFailure } from './math-errors'
import {
  nativeChatChipKey,
  parseNativeChatChipKey
} from '../../../../../shared/native-chat-chip-scan'
import type { NativeChatChipTarget } from '../../../../../shared/native-chat-chip-scan'
import { CHIP_ATTRIBUTE, inlineCodeChip, writtenPath } from './remark-chips'
import { ChipsContext, FilesContext, ImagesContext, RuntimeContext } from './runtime'
import { useChatMediaTrigger } from '../chat-media-gallery-context'

export const BUILT_IN_RENDERERS: CustomRenderer[] = [
  { language: 'mermaid', component: MermaidFence },
  { language: ['csv', 'tsv'], component: TableFence },
  { language: 'json', component: JsonFence },
  { language: 'chart', component: ChartFence }
]

/** The fence renderers in priority order: the caller's first, then the built-ins. */
export const RenderersContext = createContext<CustomRenderer[]>(BUILT_IN_RENDERERS)

/** True while the message is still arriving, when a block that cannot render yet shows as source instead of an error. */
export const StreamingContext = createContext(false)

/** The code block still being written at the end of a streaming message, which streamdown cannot see inside a blockquote. */
export const OpenFenceContext = createContext<OpenFenceAtEnd | null>(null)

export function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return ''
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(textOf).join('')
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return textOf(node.props.children)
  }
  return ''
}

function jumpToFragment(event: MouseEvent<HTMLAnchorElement>, href: string) {
  event.preventDefault()
  let id = href.slice(1)
  try {
    id = decodeURIComponent(id)
  } catch {
    // keep the raw fragment
  }
  const root = event.currentTarget.closest('.qmd')
  const target = Array.from(root?.querySelectorAll('[id]') ?? []).find(
    (element) => element.id === id
  )
  target?.scrollIntoView?.({ block: 'nearest' })
}

/** The id and aria attributes a footnote reference or backref needs to be reachable from the other end. */
function anchorAttributes(props: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(props)) {
    if (name === 'id' || name.startsWith('aria-')) {
      kept[name] = value
    }
  }
  return kept
}

/** True inside a link label, where inline code is ordinary code and never a path chip. */
const InsideLinkContext = createContext(false)

/** Navigate trusted fragments in place and delegate web and workspace file opens to the caller. */
function Link({ href, children, node: _node, ...rest }: ComponentProps<'a'> & ExtraProps) {
  const runtime = useContext(RuntimeContext)
  const label = <InsideLinkContext.Provider value={true}>{children}</InsideLinkContext.Provider>
  if (typeof href === 'string' && /^https?:\/\//i.test(href)) {
    const open = (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault()
      runtime.current.onOpenLink(href)
    }
    return (
      <a data-streamdown="link" href={href} rel="noreferrer" onClick={open} onAuxClick={open}>
        {label}
      </a>
    )
  }
  if (
    runtime.current.assets &&
    typeof href === 'string' &&
    !href.startsWith('//') &&
    routeNativeChatHref(href).kind === 'file'
  ) {
    return (
      <button type="button" data-streamdown="link" onClick={() => runtime.current.onOpenLink(href)}>
        {label}
      </button>
    )
  }
  if (typeof href === 'string' && href.length > 1 && href.startsWith('#')) {
    return (
      <a
        data-streamdown="link"
        href={href}
        {...anchorAttributes(rest)}
        onClick={(event) => jumpToFragment(event, href)}
      >
        {label}
      </a>
    )
  }
  return label
}

const REMOTE_SRC = /^(?:https?:)?\/\//i
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:/i

function decodedPath(src: string): string {
  try {
    return decodeURIComponent(src)
  } catch {
    return src
  }
}

function WorkspaceMarkdownImage({
  url,
  written,
  alt
}: {
  url: string
  written: string
  alt?: string
}) {
  const runtime = useContext(RuntimeContext)
  const name = alt || written
  const entry = {
    name,
    image: true,
    resolveImage: async () =>
      (await runtime.current.assets?.resolveImages([written]))?.[written] ?? null
  }
  const { gallery, trigger } = useChatMediaTrigger(entry)
  const image = <img src={url} alt={alt ?? ''} loading="lazy" />
  return (
    <figure className="qmd-figure" data-streamdown="image-wrapper">
      {gallery ? (
        <button
          type="button"
          ref={trigger}
          data-chat-media-image=""
          className="block max-w-full rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={translate(
            'auto.components.chat.markdown.components.ba3aec0cc0',
            'Preview {{value0}}',
            { value0: name }
          )}
          onClick={(event) => gallery.open(event.currentTarget, entry)}
        >
          {image}
        </button>
      ) : (
        image
      )}
      <figcaption>{written}</figcaption>
    </figure>
  )
}

function Image({ src, alt }: ComponentProps<'img'> & ExtraProps) {
  const images = useContext(ImagesContext)
  if (typeof src !== 'string' || src === '') {
    return <>{alt ?? ''}</>
  }
  if (REMOTE_SRC.test(src)) {
    return <RemoteImageChip src={src} alt={alt} />
  }
  if (OTHER_SCHEME.test(src)) {
    return <>{alt ?? ''}</>
  }
  // the parser percent-encodes the destination, while the lookup keys are the path as written
  const written = images[src] ? src : decodedPath(src)
  const url = images[written]
  if (!url) {
    return <>{alt ?? ''}</>
  }
  return <WorkspaceMarkdownImage url={url} written={written} alt={alt} />
}

/** A paragraph holding an image is a div, because a local image renders as a figure and a figure cannot sit in a p. */
function Paragraph({ children, node, ...rest }: ComponentProps<'p'> & ExtraProps) {
  const holdsImage =
    node?.children?.some((child) => child.type === 'element' && child.tagName === 'img') ?? false
  if (!holdsImage) {
    return <p {...rest}>{children}</p>
  }
  const meaningful = Children.toArray(children).filter(
    (child) => !(typeof child === 'string' && child.trim() === '')
  )
  if (meaningful.length === 1 && Object.keys(rest).length === 0) {
    return <>{children}</>
  }
  return (
    <div className="qmd-p" {...rest}>
      {children}
    </div>
  )
}

function katexMessage(title: string | undefined): string {
  const message = (title ?? 'invalid math')
    .replace(/^ParseError:\s*/, '')
    .replace(/^KaTeX parse error:\s*/, '')
  return message
    .replace(/\s+at position \d+:[\s\S]*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * KaTeX never throws here: a bad formula comes out as red text inside `.katex`, or as a `katex-error`
 * span. Both become the shared error note with the source underneath.
 */
function Span({ children, node, ...rest }: ComponentProps<'span'> & ExtraProps) {
  const streaming = useContext(StreamingContext)
  const classes = typeof rest.className === 'string' ? rest.className.split(/\s+/) : []
  if (classes.includes('katex-error')) {
    if (streaming) {
      return <span className="qmd-source">{textOf(children)}</span>
    }
    return (
      <RenderError
        inline
        message={translate(
          'components.chat.markdown.typesetFailedKatex',
          "Couldn't typeset: {{reason}}",
          {
            reason: katexMessage(rest.title)
          }
        )}
      >
        <span className="qmd-source">{textOf(children)}</span>
      </RenderError>
    )
  }
  const failure = classes.includes('katex') ? readMathFailure(node) : null
  if (failure) {
    if (streaming) {
      return <span className="qmd-source">{failure.tex}</span>
    }
    return (
      <RenderError
        inline
        message={translate(
          'components.chat.markdown.typesetFailedMath',
          "Couldn't typeset: {{reason}}",
          {
            reason: explainMath(failure.tex)
          }
        )}
      >
        <span className="qmd-source">{failure.tex}</span>
      </RenderError>
    )
  }
  return <span {...rest}>{children}</span>
}

function markedChip(rest: object): NativeChatChipTarget | null | undefined {
  const marked: unknown = CHIP_ATTRIBUTE in rest ? Reflect.get(rest, CHIP_ATTRIBUTE) : undefined
  return typeof marked === 'string' ? parseNativeChatChipKey(marked) : undefined
}

function InlineCode({ children, ...rest }: ComponentProps<'code'> & ExtraProps) {
  const files = useContext(FilesContext)
  const chips = useContext(ChipsContext)
  const insideLink = useContext(InsideLinkContext)
  const text = textOf(children)
  const marked = markedChip(rest)
  const target = marked === undefined ? (insideLink ? null : inlineCodeChip(text)?.target) : marked
  if (target?.kind === 'path') {
    const resolved = files[writtenPath(target)]
    if (resolved) {
      return <TargetChip text={text} target={target} line={resolved.line} />
    }
  } else if (target && chips[nativeChatChipKey(target)] === true) {
    return <TargetChip text={text} target={target} />
  }
  // a mention split out of prose that did not resolve is prose again; only written inline code stays code
  if (marked !== undefined) {
    return <>{children}</>
  }
  return <code data-streamdown="inline-code">{children}</code>
}

function hasElement(node: ReactNode): boolean {
  if (Array.isArray(node)) {
    return node.some(hasElement)
  }
  return isValidElement(node)
}

/** Splits rendered code children at newlines, repeating an element that spans a break on each line it covers. */
function splitLines(node: ReactNode): ReactNode[][] {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return [[]]
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
      .split('\n')
      .map((part) => [part])
  }
  if (Array.isArray(node)) {
    const lines: ReactNode[][] = []
    let current: ReactNode[] = []
    for (const child of node) {
      const [first = [], ...rest] = splitLines(child)
      current.push(...first)
      for (const line of rest) {
        lines.push(current)
        current = line
      }
    }
    lines.push(current)
    return lines
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return splitLines(node.props.children).map((line, index) => [
      cloneElement(node, { key: index }, ...line)
    ])
  }
  return [[]]
}

/**
 * The per-line markup of a fence whose children a plugin marked up (an element among the text), or
 * undefined for plain text. The hast text of a fence ends in the newline markdown adds, which is dropped.
 */
function markedLines(children: ReactNode): ReactNode[] | undefined {
  if (!hasElement(children)) {
    return undefined
  }
  const lines = splitLines(children)
  if (textOf(lines.at(-1)) === '') {
    lines.pop()
  }
  return lines.map((line, index) => <Fragment key={index}>{line}</Fragment>)
}

/** True for the code node the open fence was found as: same place in its block, same length, same language and code. */
function isOpenFence(
  open: OpenFenceAtEnd | null,
  node: ExtraProps['node'],
  language: string,
  code: string
): boolean {
  const { start, end } = node?.position ?? {}
  return (
    open !== null &&
    start?.offset === open.start &&
    end?.offset !== undefined &&
    end.offset - start.offset === open.extent &&
    language === open.language &&
    code === open.code
  )
}

function FenceCode({ node, className, children }: ComponentProps<'code'> & ExtraProps) {
  const renderers = useContext(RenderersContext)
  const openFence = useContext(OpenFenceContext)
  const streamdownIncomplete = useIsCodeFenceIncomplete()
  const language = /language-([^\s]+)/.exec(className ?? '')?.[1]?.toLowerCase() ?? ''
  const metaValue = node?.properties?.metastring
  const meta = typeof metaValue === 'string' ? metaValue : undefined
  const code = textOf(children).replace(/\n$/, '')
  const isIncomplete = streamdownIncomplete || isOpenFence(openFence, node, language, code)
  const renderer =
    language === ''
      ? undefined
      : renderers.find((entry) =>
          Array.isArray(entry.language)
            ? entry.language.includes(language)
            : entry.language === language
        )
  if (renderer) {
    const Component = renderer.component
    return <Component code={code} isIncomplete={isIncomplete} language={language} meta={meta} />
  }
  return (
    <CodeBlock
      code={code}
      language={language}
      meta={meta}
      isIncomplete={isIncomplete}
      lineNodes={markedLines(children)}
    />
  )
}

function Code(props: ComponentProps<'code'> & ExtraProps) {
  return 'data-block' in Object(props) ? <FenceCode {...props} /> : <InlineCode {...props} />
}

/** A GFM table in the frame `csv` fences use, so it scrolls on its own and opens full size. */
function Table({ children }: ComponentProps<'table'> & ExtraProps) {
  return <TableFrame>{children}</TableFrame>
}

/** The Streamdown component overrides that carry the chat's rules. Module-level so the map keeps one identity. */
export const CHAT_COMPONENTS = {
  a: Link,
  img: Image,
  p: Paragraph,
  blockquote: Blockquote,
  span: Span,
  code: Code,
  table: Table
} satisfies Partial<Components>
