import { useEffect, useMemo, useRef, useState } from 'react'
import { createMathPlugin } from '@streamdown/math'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import remarkBreaks from 'remark-breaks'
import remarkGemoji from 'remark-gemoji'
import remarkGfm from 'remark-gfm'
import { Streamdown, defaultRemarkPlugins } from 'streamdown'
import type {
  ControlsConfig,
  CustomRenderer,
  LinkSafetyConfig,
  PluginConfig,
  StreamdownProps
} from 'streamdown'
import { codePlugin } from './blocks/CodeBlock'
import {
  BUILT_IN_RENDERERS,
  CHAT_COMPONENTS,
  OpenFenceContext,
  RenderersContext,
  StreamingContext
} from './components'
import { collectChartSources, collectLocalImageSources, openFenceAtEnd } from './fences'
import { MATH_ERROR_COLOR } from './math-errors'
import { remarkHtmlAllowlist } from './remark-html-allowlist'
import { remarkLooseDollars } from './remark-loose-dollars'
import { remarkMark } from './remark-mark'
import { collectChipTargets, remarkChips, writtenPath } from './remark-chips'
import { UNTRUSTED_SCHEMA, rehypeUndoubleClobber, schemaWithExtension } from './sanitize'
import {
  ChartSourcesContext,
  ChipsContext,
  FilesContext,
  ImagesContext,
  RuntimeContext
} from './runtime'
import type {
  ChartSources,
  ChipResolutions,
  FileResolutions,
  ImageResolutions,
  MarkdownRuntime
} from './runtime'
import { nativeChatChipKey } from '../../../../../shared/native-chat-chip-scan'
import type { ChatMarkdownAssets, ChatMarkdownChipTarget, ChatMarkdownProps } from './types'
import './chat-markdown.css'

type Remark = NonNullable<ChatMarkdownProps['remarkPlugins']>
type Rehype = NonNullable<StreamdownProps['rehypePlugins']>

const LINK_SAFETY: LinkSafetyConfig = { enabled: false }
const CONTROLS: ControlsConfig = {
  code: { copy: true, download: false },
  table: false,
  mermaid: false,
  image: false
}
const MATH_OPTIONS = { singleDollarTextMath: true, errorColor: MATH_ERROR_COLOR }
const MATH = createMathPlugin(MATH_OPTIONS)
const REHYPE: Rehype = [rehypeRaw, [rehypeSanitize, UNTRUSTED_SCHEMA], rehypeUndoubleClobber]
const CODE_META = defaultRemarkPlugins.codeMeta
const EMPTY_SOURCES: ChartSources = {}
const PLUGINS: PluginConfig = { code: codePlugin, math: MATH }
const NO_STRINGS: string[] = []
const NO_CHIPS: ChatMarkdownChipTarget[] = []
/** How long a lookup that could not answer waits before it is asked again. */
const RETRY_UNANSWERED_LOOKUP_MS = 15_000

type AssetCache = {
  files: Map<string, { line?: number } | null>
  images: Map<string, string | null>
  chips: Map<string, boolean | null>
  pending: Map<string, Promise<void>>
  /** When each `kind:key` lookup last went unanswered; it is not cached, so it is asked again. */
  unansweredAt: Map<string, number>
}

const caches = new WeakMap<ChatMarkdownAssets, AssetCache>()

function cacheFor(assets: ChatMarkdownAssets): AssetCache {
  let cache = caches.get(assets)
  if (!cache) {
    cache = {
      files: new Map(),
      images: new Map(),
      chips: new Map(),
      pending: new Map(),
      unansweredAt: new Map()
    }
    caches.set(assets, cache)
  }
  return cache
}

function settle<T>(
  cache: AssetCache,
  kind: 'file' | 'image' | 'chip',
  keys: string[],
  store: Map<string, T | null>,
  request: (missing: string[]) => Promise<Record<string, T | null>>
): Promise<void>[] {
  const now = Date.now()
  const fresh = keys.filter((key) => {
    const unansweredAt = cache.unansweredAt.get(`${kind}:${key}`)
    return (
      !store.has(key) &&
      !cache.pending.has(`${kind}:${key}`) &&
      (unansweredAt === undefined || now - unansweredAt >= RETRY_UNANSWERED_LOOKUP_MS)
    )
  })
  if (fresh.length > 0) {
    const unanswered = (key: string) => cache.unansweredAt.set(`${kind}:${key}`, Date.now())
    const batch = Promise.resolve()
      .then(() => request(fresh))
      .then((result) => {
        for (const key of fresh) {
          if (Object.hasOwn(result, key)) {
            store.set(key, result[key] ?? null)
            cache.unansweredAt.delete(`${kind}:${key}`)
          } else {
            unanswered(key)
          }
        }
      })
      .catch(() => {
        for (const key of fresh) {
          unanswered(key)
        }
      })
      .finally(() => {
        for (const key of fresh) {
          cache.pending.delete(`${kind}:${key}`)
        }
      })
    for (const key of fresh) {
      cache.pending.set(`${kind}:${key}`, batch)
    }
  }
  return keys.flatMap((key) => {
    const batch = store.has(key) ? undefined : cache.pending.get(`${kind}:${key}`)
    return batch ? [batch] : []
  })
}

function requestChips(
  assets: ChatMarkdownAssets,
  targets: ChatMarkdownChipTarget[],
  missing: string[]
): Promise<Record<string, boolean | null>> {
  const resolveChips = assets.resolveChips
  if (!resolveChips) {
    return Promise.resolve(Object.fromEntries(missing.map((key) => [key, false])))
  }
  const wanted = new Set(missing)
  return resolveChips(targets.filter((target) => wanted.has(nativeChatChipKey(target))))
}

/**
 * Resolves path candidates, chip targets and image sources through the caller's assets, caching per
 * assets instance; a new assets instance (another workspace) starts empty, so a late answer for the
 * previous workspace never reaches this one. A lookup the assets could not answer stays unresolved
 * and is asked again after a pause. While the stream is not settled, resolutions already cached (or
 * already in flight) for this assets instance still show, but no new lookup starts until it settles.
 */
function useAssetResolutions(
  assets: ChatMarkdownAssets | undefined,
  files: string[],
  chipTargets: ChatMarkdownChipTarget[],
  images: string[],
  settled: boolean
) {
  const chips = useMemo(() => chipTargets.map(nativeChatChipKey), [chipTargets])
  const [version, setVersion] = useState(0)
  const [retryRound, setRetryRound] = useState(0)
  useEffect(() => {
    if (!assets || (files.length === 0 && chips.length === 0 && images.length === 0)) {
      return
    }
    const cache = cacheFor(assets)
    if (!settled) {
      const waiting = [
        ...files.map((key) => cache.pending.get(`file:${key}`)),
        ...chips.map((key) => cache.pending.get(`chip:${key}`)),
        ...images.map((key) => cache.pending.get(`image:${key}`))
      ].flatMap((batch) => (batch ? [batch] : []))
      if (waiting.length === 0) {
        return
      }
      let live = true
      void Promise.all(waiting).then(() => {
        if (live) {
          setVersion((value) => value + 1)
        }
      })
      return () => {
        live = false
      }
    }
    let retry: ReturnType<typeof setTimeout> | undefined
    const scheduleRetry = () => {
      const unansweredAt = [
        ...files.map((key) => `file:${key}`),
        ...chips.map((key) => `chip:${key}`),
        ...images.map((key) => `image:${key}`)
      ].flatMap((id) => {
        const at = cache.unansweredAt.get(id)
        return at === undefined ? [] : [at]
      })
      if (unansweredAt.length > 0) {
        const due = Math.min(...unansweredAt) + RETRY_UNANSWERED_LOOKUP_MS - Date.now()
        retry = setTimeout(() => setRetryRound((round) => round + 1), Math.max(0, due))
      }
    }
    const waiting = [
      ...settle(cache, 'file', files, cache.files, (missing) => assets.resolveFiles(missing)),
      ...settle(cache, 'chip', chips, cache.chips, (missing) =>
        requestChips(assets, chipTargets, missing)
      ),
      ...settle(cache, 'image', images, cache.images, (missing) => assets.resolveImages(missing))
    ]
    if (waiting.length === 0) {
      setVersion((value) => value + 1)
      scheduleRetry()
      return () => clearTimeout(retry)
    }
    let live = true
    void Promise.all(waiting).then(() => {
      if (live) {
        setVersion((value) => value + 1)
        scheduleRetry()
      }
    })
    return () => {
      live = false
      clearTimeout(retry)
    }
  }, [assets, files, chips, chipTargets, images, retryRound, settled])
  return useMemo(() => {
    const resolved: { files: FileResolutions; chips: ChipResolutions; images: ImageResolutions } = {
      files: {},
      chips: {},
      images: {}
    }
    const cache = assets ? caches.get(assets) : undefined
    if (!cache) {
      return resolved
    }
    for (const key of files) {
      if (cache.files.has(key)) {
        resolved.files[key] = cache.files.get(key) ?? null
      }
    }
    for (const key of chips) {
      if (cache.chips.get(key) === true) {
        resolved.chips[key] = true
      }
    }
    for (const key of images) {
      if (cache.images.has(key)) {
        resolved.images[key] = cache.images.get(key) ?? null
      }
    }
    return resolved
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- version changes when a request settles and fills the cache
  }, [assets, files, chips, images, version])
}

/** Keeps the chart-source context identical while the sources themselves are unchanged. */
function useStableSources(sources: ChartSources): ChartSources {
  const key = JSON.stringify(sources)
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- the serialized key stands for the sources' content
  return useMemo(() => (key === '{}' ? EMPTY_SOURCES : sources), [key])
}

/**
 * The chat transcript's markdown renderer for agent text: markdown only, raw HTML as text except a few
 * attribute-free tags, links and remote images handed to the caller, file paths and workspace images
 * resolved through `assets`.
 */
export function ChatMarkdown({
  text,
  streaming = false,
  onOpenLink,
  assets,
  remarkPlugins,
  components,
  renderers,
  extension,
  className
}: ChatMarkdownProps) {
  const runtime = useRef<MarkdownRuntime>({ onOpenLink, assets })
  runtime.current = { onOpenLink, assets }

  const hasAssets = assets !== undefined

  const config = useMemo(
    () => ({
      remark: [
        remarkLooseDollars,
        CODE_META,
        remarkGfm,
        remarkBreaks,
        remarkMark,
        remarkGemoji,
        remarkHtmlAllowlist,
        ...(hasAssets ? [remarkChips] : []),
        ...(remarkPlugins ?? []),
        ...(extension?.remarkPlugins ?? [])
      ] satisfies Remark,
      rehype: extension
        ? ([
            rehypeRaw,
            [rehypeSanitize, schemaWithExtension(extension.sanitize)],
            rehypeUndoubleClobber
          ] satisfies Rehype)
        : REHYPE,
      components: { ...CHAT_COMPONENTS, ...components, ...extension?.components },
      renderers: [...(renderers ?? []), ...BUILT_IN_RENDERERS] satisfies CustomRenderer[]
    }),
    [hasAssets, remarkPlugins, components, renderers, extension]
  )

  const settled = hasAssets && !streaming
  const targets = useMemo(() => (hasAssets ? collectChipTargets(text) : []), [hasAssets, text])
  const files = useMemo(
    () =>
      targets.length === 0
        ? NO_STRINGS
        : targets.flatMap((target) => (target.kind === 'path' ? [writtenPath(target)] : [])),
    [targets]
  )
  const chipTargets = useMemo(() => {
    const others = targets.filter(
      (target): target is ChatMarkdownChipTarget => target.kind !== 'path'
    )
    return others.length === 0 ? NO_CHIPS : others
  }, [targets])
  const images = useMemo(
    () => (hasAssets ? collectLocalImageSources(text) : NO_STRINGS),
    [hasAssets, text]
  )
  const resolved = useAssetResolutions(assets, files, chipTargets, images, settled)
  const sources = useStableSources(useMemo(() => collectChartSources(text), [text]))
  const openFence = useMemo(() => (streaming ? openFenceAtEnd(text) : null), [streaming, text])
  const caretInBlock = openFence !== null

  return (
    <div
      className={className ? `qmd ${className}` : 'qmd'}
      data-streaming={streaming ? 'true' : undefined}
    >
      <RuntimeContext.Provider value={runtime}>
        <StreamingContext.Provider value={streaming}>
          <OpenFenceContext.Provider value={openFence}>
            <FilesContext.Provider value={resolved.files}>
              <ChipsContext.Provider value={resolved.chips}>
                <ImagesContext.Provider value={resolved.images}>
                  <ChartSourcesContext.Provider value={sources}>
                    <RenderersContext.Provider value={config.renderers}>
                      <Streamdown
                        mode={streaming ? 'streaming' : 'static'}
                        isAnimating={streaming}
                        parseIncompleteMarkdown
                        prefix="sd"
                        linkSafety={LINK_SAFETY}
                        controls={CONTROLS}
                        tableMaxHeight="none"
                        plugins={PLUGINS}
                        remarkPlugins={config.remark}
                        rehypePlugins={config.rehype}
                        components={config.components}
                        data-qmd-body=""
                      >
                        {text}
                      </Streamdown>
                    </RenderersContext.Provider>
                  </ChartSourcesContext.Provider>
                </ImagesContext.Provider>
              </ChipsContext.Provider>
            </FilesContext.Provider>
          </OpenFenceContext.Provider>
        </StreamingContext.Provider>
      </RuntimeContext.Provider>
      {streaming && !caretInBlock ? (
        <span className="qmd-caret" aria-hidden="true">
          ▍
        </span>
      ) : null}
    </div>
  )
}
