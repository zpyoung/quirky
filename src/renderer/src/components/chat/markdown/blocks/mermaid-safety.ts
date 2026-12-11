import DOMPurify from 'dompurify'

const ASSET_KEY = /@\{[^}]*?["']?\b(?:img|image|icon)["']?\s*:/i
const MARKUP_OPEN = '(?:<|&lt;|&#0*60;|&#x0*3c;|#60;|#lt;)'
const IMAGE_MARKUP = new RegExp(
  `${MARKUP_OPEN}\\s*/?\\s*(?:img|image|picture|source|video|audio|svg|object|embed|iframe|link|style|use|foreignobject)\\b`,
  'i'
)
const URL_ATTRIBUTE = new RegExp(
  `${MARKUP_OPEN}\\s*[a-z][^>]*?[\\s"'/;](?:background|poster|formaction|href|xlink:href|srcset|action|ping|data)\\s*=`,
  'i'
)
const CSS_FETCH = /url\s*\(|image-set\s*\(|@import|themeCSS|\bsrc\s*=/i

export function loadsImages(source: string): boolean {
  return (
    ASSET_KEY.test(source) ||
    URL_ATTRIBUTE.test(source) ||
    IMAGE_MARKUP.test(source) ||
    CSS_FETCH.test(source)
  )
}

const RESOURCE_TAGS = [
  'image',
  'feimage',
  'foreignobject',
  'style',
  'animate',
  'animatemotion',
  'animatetransform',
  'set'
]
const OFF_PAGE_VALUE = /^\s*(?:https?:)?\/\/|url\(\s*(?!["']?#)|image-set\s*\(|@import/i

/** Inspect the renderer's SVG in an inert fragment before the transcript mounts it. */
export function sanitizeSvg(svg: string): string {
  const clean = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: RESOURCE_TAGS
  })
  const holder = document.createElement('template')
  holder.innerHTML = clean
  for (const node of holder.content.querySelectorAll('*')) {
    for (const { name, value } of Array.from(node.attributes)) {
      const attribute = name.toLowerCase()
      if (attribute.startsWith('xmlns')) {
        continue
      }
      const link = attribute === 'href' || attribute === 'xlink:href' || attribute === 'src'
      if ((link && !value.trim().startsWith('#')) || OFF_PAGE_VALUE.test(value)) {
        node.removeAttribute(name)
      }
    }
  }
  return holder.innerHTML
}
