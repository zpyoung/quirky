import { useEffect, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from '../storage/mirrored-storage-keys'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage-keys'

const STORAGE_KEY = 'quirky:terminal-input-history'
const HISTORY_LIMIT = 50

type Entry = { text: string; source: 'dictation' | 'chat' }

function isEntry(value: unknown): value is Entry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'text' in value &&
    typeof value.text === 'string' &&
    'source' in value &&
    (value.source === 'dictation' || value.source === 'chat')
  )
}

function parseHistory(raw: string | null): Entry[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(value) ? value.filter(isEntry).slice(0, HISTORY_LIMIT) : []
  } catch {
    return []
  }
}

let writeTurn: Promise<void> = Promise.resolve()

function updateHistory(change: (entries: Entry[]) => Entry[]): Promise<void> {
  const writing = writeTurn.then(async () => {
    const entries = change(parseHistory(await AsyncStorage.getItem(STORAGE_KEY))).slice(
      0,
      HISTORY_LIMIT
    )
    let raw = JSON.stringify(entries)
    while (raw.length > PAGE_STORAGE_MAX_VALUE_CHARS && entries.length > 0) {
      entries.pop()
      raw = JSON.stringify(entries)
    }
    await persistMirrored(STORAGE_KEY, raw)
  })
  writeTurn = writing.catch(() => {})
  return writing
}

export function recordTerminalInputHistory(text: string, source: Entry['source']): void {
  const entry = { text, source }
  if (text.trim() && JSON.stringify(entry).length <= PAGE_STORAGE_MAX_VALUE_CHARS / 4) {
    void updateHistory((entries) => [
      entry,
      ...entries.filter((saved) => saved.text !== text)
    ]).catch(() => {})
  }
}

export function clearTerminalInputHistory(): Promise<void> {
  return updateHistory(() => [])
}

export function useTerminalInputHistory(open: boolean): Entry[] {
  const [entries, setEntries] = useState<Entry[]>([])
  useEffect(() => {
    if (!open) {
      return
    }
    let stale = false
    let written = false
    const unsubscribe = subscribeMirroredKey(STORAGE_KEY, (raw) => {
      written = true
      setEntries(parseHistory(raw))
    })
    void AsyncStorage.getItem(STORAGE_KEY).then(
      (raw) => {
        if (!stale && !written) {
          setEntries(parseHistory(raw))
        }
      },
      () => {}
    )
    return () => {
      stale = true
      unsubscribe()
    }
  }, [open])
  return entries
}
