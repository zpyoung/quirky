export type LinearInlineMediaSource = 'description' | 'comment' | 'child-description'

export type LinearInlineMedia = {
  source: LinearInlineMediaSource
  sourceId?: string
  url: string
  altText?: string | null
  fileName?: string | null
  linearUpload: boolean
}

const markdownImage = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+['"][^'"]*['"])?\s*\)/g
const htmlMedia = /<(?:audio|img|source|video)\b[^>]*\bsrc=['"]([^'"]+)['"][^>]*>/gi

/** Collect unique media URLs, preferring Markdown alt text when an HTML tag repeats a URL. */
export function extractLinearInlineMedia(
  markdown: string | null | undefined,
  source: LinearInlineMediaSource,
  sourceId?: string
): LinearInlineMedia[] {
  if (!markdown) {
    return []
  }
  const media: LinearInlineMedia[] = []
  const seen = new Set<string>()

  function add(rawUrl: string, altText: string | null): void {
    const url = rawUrl.trim()
    if (seen.has(url)) {
      return
    }
    let fileName: string | null = null
    let linearUpload = false
    if (!url.startsWith('data:image/') && !url.startsWith('data:video/')) {
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        return
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return
      }
      linearUpload = parsed.hostname === 'uploads.linear.app'
      const segment = parsed.pathname.split('/').findLast(Boolean)
      if (segment) {
        try {
          fileName = decodeURIComponent(segment)
        } catch {
          // A malformed escape in the file name leaves the media URL usable.
        }
      }
    }
    seen.add(url)
    media.push({ source, ...(sourceId ? { sourceId } : {}), url, altText, fileName, linearUpload })
  }

  for (const [, alt, raw] of markdown.matchAll(markdownImage)) {
    const url = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw
    add(url, alt || null)
  }
  for (const [, raw] of markdown.matchAll(htmlMedia)) {
    add(raw, null)
  }
  return media
}
