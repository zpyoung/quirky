import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onAppLeavingForeground } from '../device-store/app-foreground'
import { z } from 'zod'
import {
  NATIVE_CHAT_ROLES,
  NATIVE_CHAT_SOURCES,
  type NativeChatMessage
} from '../../../src/shared/native-chat-types'
import { readScreenSnapshot, saveScreenSnapshot } from '../cache/screen-snapshot'
import { deviceRowKey } from '../device-store/device-rows'
import { AVATAR_HOST_NOTE_PRESENTATION } from '../avatar/avatar-refresh-transcript'
import type { MobileNativeChatSession } from './use-mobile-native-chat-session'

const transcriptSchema = z.array(
  z.object({
    id: z.string(),
    role: z.enum(NATIVE_CHAT_ROLES),
    source: z.enum(NATIVE_CHAT_SOURCES),
    timestamp: z.number().nullable(),
    blocks: z.array(
      z.object({ type: z.literal('text'), text: z.string(), presentation: z.string().optional() })
    )
  })
)

export function useMobileChatTranscriptSnapshot(args: {
  hostId: string
  worktreeId: string
  sessionId: string | null
  enabled: boolean
  connected: boolean
  settled: boolean
  session: MobileNativeChatSession
}): { session: MobileNativeChatSession; savedAt: number | null } {
  const { hostId, worktreeId, sessionId, enabled, connected, settled, session } = args
  const key =
    enabled && sessionId ? deviceRowKey('chat-transcript-v1', worktreeId, sessionId) : null
  const [stored, setStored] = useState<{
    identity: string
    messages: NativeChatMessage[]
    at: number
  } | null>(null)
  const identity = `${hostId}\0${key ?? ''}`
  useEffect(() => {
    if (!key || !hostId) {
      return
    }
    let stale = false
    void readScreenSnapshot(hostId, key).then((snapshot) => {
      const parsed = transcriptSchema.safeParse(snapshot?.data)
      if (!stale && snapshot && parsed.success) {
        setStored({ identity, messages: parsed.data, at: snapshot.savedAt })
      }
    })
    return () => {
      stale = true
    }
  }, [hostId, identity, key])

  const written = useRef<{ identity: string; messages: NativeChatMessage[] } | null>(null)
  const save = useCallback(() => {
    if (!key || !hostId || !connected || session.status !== 'ready' || session.transcriptLoading) {
      return
    }
    const messages = session.messages
    if (written.current?.identity === identity && written.current.messages === messages) {
      return
    }
    let remaining = 320_000
    const tail: NativeChatMessage[] = []
    for (
      let index = messages.length - 1;
      index >= Math.max(0, messages.length - 500) && remaining > 0;
      index--
    ) {
      const row = messages[index]
      if (!row || row.awaitsRetry || row.queued || row.unsent) {
        continue
      }
      const blocks = row.blocks.flatMap((block) => {
        if (block.type !== 'text' || remaining <= 0) {
          return []
        }
        const text = block.text.slice(0, Math.min(16_000, remaining))
        remaining -= text.length
        // without its mark, Quirky's own note would come back as words you sent
        const { presentation } = block
        return [
          {
            type: 'text' as const,
            text,
            ...(presentation === AVATAR_HOST_NOTE_PRESENTATION ? { presentation } : {})
          }
        ]
      })
      if (blocks.length > 0) {
        tail.push({
          id: row.id,
          role: row.role,
          source: row.source,
          timestamp: row.timestamp,
          blocks
        })
      }
    }
    written.current = { identity, messages }
    saveScreenSnapshot(hostId, key, tail.toReversed())
  }, [
    connected,
    hostId,
    identity,
    key,
    session.messages,
    session.status,
    session.transcriptLoading
  ])

  useLayoutEffect(() => onAppLeavingForeground(save), [save])
  useEffect(() => {
    if (!settled) {
      return
    }
    const timer = setTimeout(save, 100)
    return () => {
      clearTimeout(timer)
    }
  }, [save, settled])
  return key &&
    stored?.identity === identity &&
    stored.messages.length > 0 &&
    (session.transcriptLoading ||
      (!connected && session.messages.length === 0) ||
      session.status === 'error')
    ? {
        session: {
          ...session,
          messages: stored.messages,
          hasMore: false,
          readFailedFinally: false
        },
        savedAt: stored.at
      }
    : { session, savedAt: null }
}
