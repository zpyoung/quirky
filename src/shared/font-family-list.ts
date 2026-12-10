const CSS_FONT_KEYWORDS: Record<string, true> = {
  serif: true,
  'sans-serif': true,
  monospace: true,
  cursive: true,
  fantasy: true,
  'system-ui': true,
  'ui-serif': true,
  'ui-sans-serif': true,
  'ui-monospace': true,
  'ui-rounded': true,
  emoji: true,
  math: true,
  fangsong: true,
  blinkmacsystemfont: true
}

function quoteFontFamily(name: string): string {
  return name.startsWith('-') || Object.hasOwn(CSS_FONT_KEYWORDS, name.toLowerCase())
    ? name
    : JSON.stringify(name)
}

export function splitFontFamilyList(fontFamily: string): string[] {
  const names: string[] = []
  for (const part of fontFamily.split(',')) {
    const name = part.trim()
    let start = 0
    let end = name.length
    while (start < end && (name[start] === '"' || name[start] === "'")) {
      start++
    }
    while (end > start && (name[end - 1] === '"' || name[end - 1] === "'")) {
      end--
    }
    const unquoted = name.slice(start, end).trim()
    if (unquoted) {
      names.push(unquoted)
    }
  }
  return names
}

export function fontFamilyListBuilder(
  fallbacks: readonly string[],
  { legacySingleFamily = false }: { legacySingleFamily?: boolean } = {}
): (fontFamily: string | null | undefined) => string {
  const prepared = fallbacks.map((family) => ({
    lower: family.toLowerCase(),
    css: quoteFontFamily(family)
  }))
  const defaultStack = prepared.map(({ css }) => css).join(', ')

  return (fontFamily) => {
    const names = splitFontFamilyList(fontFamily ?? '')
    const first = names[0]
    if (first === undefined) {
      return defaultStack
    }
    const legacy = legacySingleFamily && names.length === 1
    const listed = names.map((name) => name.toLowerCase())
    let stack = legacy ? JSON.stringify(first) : names.map(quoteFontFamily).join(', ')
    for (const { lower, css } of prepared) {
      if (!(legacy ? listed[0]?.includes(lower) : listed.includes(lower))) {
        stack += `, ${css}`
      }
    }
    return stack
  }
}
