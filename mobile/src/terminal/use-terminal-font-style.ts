import { useEffect, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from '../storage/mirrored-storage-keys'
import {
  DEFAULT_TERMINAL_FONT_STYLE,
  normalizeTerminalFontStyle,
  type TerminalFontStyle
} from './terminal-display-options'

const KEY = 'quirky:terminal-font-style'

function parseFontStyle(raw: string | null): TerminalFontStyle {
  try {
    return normalizeTerminalFontStyle(JSON.parse(raw ?? 'null'))
  } catch {
    return DEFAULT_TERMINAL_FONT_STYLE
  }
}

export function useTerminalFontStyle() {
  const [style, setStyle] = useState(DEFAULT_TERMINAL_FONT_STYLE)
  useEffect(() => {
    let stale = false
    let written = false
    const unsubscribe = subscribeMirroredKey(KEY, (raw) => {
      written = true
      setStyle(parseFontStyle(raw))
    })
    void AsyncStorage.getItem(KEY).then(
      (raw) => {
        if (!stale && !written) {
          setStyle(parseFontStyle(raw))
        }
      },
      () => {}
    )
    return () => {
      stale = true
      unsubscribe()
    }
  }, [])
  return { style, save: (next: TerminalFontStyle) => persistMirrored(KEY, JSON.stringify(next)) }
}
