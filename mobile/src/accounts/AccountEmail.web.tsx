import { useMemo, useRef, useState, type ComponentRef } from 'react'
import { Text, type LayoutChangeEvent, type StyleProp, type TextStyle } from 'react-native'

let measureContext: CanvasRenderingContext2D | null | undefined
const graphemeSegmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined

function fitEmail(text: string, width: number, font: string): string {
  measureContext ??= document.createElement('canvas').getContext('2d')
  if (!measureContext || !font || width <= 0 || !Number.isFinite(width)) {
    return text
  }
  const context = measureContext
  context.font = font
  const fits = (value: string) => context.measureText(value).width <= width
  if (fits(text)) {
    return text
  }
  const at = text.lastIndexOf('@')
  const name = at > 0 ? text.slice(0, at + 1) : ''
  const prefix = name && fits(`${name}…`) ? name : ''
  const body = text.slice(prefix.length)
  const chars = graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(body), ({ segment }) => segment)
    : Array.from(body)
  let low = 0
  let high = chars.length - 1
  const candidate = (count: number) => {
    const left = Math.floor(count / 2)
    return `${prefix}${chars.slice(0, left).join('')}…${chars.slice(chars.length - (count - left)).join('')}`
  }
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(candidate(middle))) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return candidate(low)
}

export function AccountEmail({ text, style }: { text: string; style: StyleProp<TextStyle> }) {
  const ref = useRef<ComponentRef<typeof Text>>(null)
  const [box, setBox] = useState<{ width: number; font: string } | null>(null)
  const onLayout = ({
    nativeEvent: {
      layout: { width }
    }
  }: LayoutChangeEvent) => {
    if (!(ref.current instanceof HTMLElement)) {
      return
    }
    const font = getComputedStyle(ref.current).font
    setBox((current) =>
      current?.width === width && current.font === font ? current : { width, font }
    )
  }
  const shown = useMemo(() => (box ? fitEmail(text, box.width, box.font) : text), [box, text])
  return (
    <Text ref={ref} style={style} numberOfLines={1} onLayout={onLayout} accessibilityLabel={text}>
      {shown}
    </Text>
  )
}
