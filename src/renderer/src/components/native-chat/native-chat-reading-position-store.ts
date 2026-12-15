// Where each chat was scrolled to, kept outside the chat view so a reload, a view swap or a
// release change gives the reader back their place. Writes are batched; the stored map is
// re-read at flush time so another window's positions are kept.

export type ChatReadingPosition =
  | { atBottom: true }
  | { atBottom: false; anchorItemId: string; offsetPx: number }

const STORAGE_KEY = 'quirky.chat.readingPosition.v1'
const MAX_SESSIONS = 200
const WRITE_DELAY_MS = 250

type StoredEntry = { position: ChatReadingPosition; savedAt: number }

const pending = new Map<string, StoredEntry>()
let writeTimer: ReturnType<typeof setTimeout> | null = null
let lastSavedAt = 0
let flushOnPageHide = false

function parsePosition(value: unknown): ChatReadingPosition | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const atBottom: unknown = Reflect.get(value, 'atBottom')
  const anchorItemId: unknown = Reflect.get(value, 'anchorItemId')
  const offsetPx: unknown = Reflect.get(value, 'offsetPx')
  if (atBottom === true) {
    return { atBottom: true }
  }
  if (
    atBottom === false &&
    typeof anchorItemId === 'string' &&
    anchorItemId !== '' &&
    typeof offsetPx === 'number' &&
    Number.isFinite(offsetPx)
  ) {
    return { atBottom: false, anchorItemId, offsetPx }
  }
  return null
}

function readStoredEntries(): Map<string, StoredEntry> {
  const entries = new Map<string, StoredEntry>()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return entries
    }
    for (const [sessionId, value] of Object.entries(parsed)) {
      if (typeof value !== 'object' || value === null) {
        continue
      }
      const savedAt: unknown = Reflect.get(value, 'savedAt')
      const position = parsePosition(Reflect.get(value, 'position'))
      if (position !== null && typeof savedAt === 'number' && Number.isFinite(savedAt)) {
        entries.set(sessionId, { position, savedAt })
      }
    }
  } catch {
    // unreadable storage reads as no saved positions
  }
  return entries
}

/** Writes every pending position now, evicting the least recently saved past the cap. */
function flush(): void {
  if (writeTimer !== null) {
    clearTimeout(writeTimer)
    writeTimer = null
  }
  if (pending.size === 0) {
    return
  }
  const entries = readStoredEntries()
  for (const [sessionId, entry] of pending) {
    entries.set(sessionId, entry)
  }
  pending.clear()
  const newestFirst = [...entries].sort(([, a], [, b]) => b.savedAt - a.savedAt)
  const stored: Record<string, StoredEntry> = {}
  for (const [sessionId, entry] of newestFirst.slice(0, MAX_SESSIONS)) {
    stored[sessionId] = entry
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // a full or blocked storage loses only the reading place
  }
}

/** The position last saved for the chat, or null when none is kept. Sees saves not yet written. */
export function readChatReadingPosition(sessionId: string): ChatReadingPosition | null {
  const entry = pending.get(sessionId) ?? readStoredEntries().get(sessionId)
  return entry?.position ?? null
}

/** Keeps the chat's position for the next time it opens; written to storage after a short delay. */
export function saveChatReadingPosition(sessionId: string, position: ChatReadingPosition): void {
  lastSavedAt = Math.max(Date.now(), lastSavedAt + 1)
  pending.set(sessionId, { position, savedAt: lastSavedAt })
  if (!flushOnPageHide && typeof window !== 'undefined') {
    flushOnPageHide = true
    window.addEventListener('pagehide', flush)
  }
  if (writeTimer === null) {
    writeTimer = setTimeout(flush, WRITE_DELAY_MS)
  }
}
