import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { MarkdownText } from './mobile-markdown-text'

export function MobileMarkdownMath({
  source,
  display = false
}: {
  source: string
  display?: boolean
}) {
  const key = `${display ? 'block' : 'inline'}:${source}`
  const [result, setResult] = useState<{ key: string; mathml: string }>()
  useEffect(() => {
    if (Platform.OS !== 'web' || source.length > 4096) {
      return
    }
    let active = true
    void import('temml')
      .then(({ default: temml }) => {
        if (active) {
          const mathml = temml.renderToString(source, {
            displayMode: display,
            trust: false,
            maxExpand: 100,
            maxSize: [20, 20],
            throwOnError: true
          })
          setResult({ key, mathml })
        }
      })
      .catch(() => {
        // Invalid math stays selectable as source.
      })
    return () => {
      active = false
    }
  }, [display, key, source])

  if (result?.key !== key) {
    return <MarkdownText selectable>{source}</MarkdownText>
  }
  // Temml emits MathML with trust disabled; this span never receives raw document HTML.
  return (
    <span
      style={display ? { display: 'block', overflowX: 'auto' } : undefined}
      dangerouslySetInnerHTML={{ __html: result.mathml }}
    />
  )
}
