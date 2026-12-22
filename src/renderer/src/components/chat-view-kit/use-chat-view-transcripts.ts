import { useCallback, useEffect, useRef, useState } from 'react'
import {
  openStructuredSubagentTranscript,
  type StructuredSubagentTranscript
} from '@/runtime/structured-agent-session-subagent-transcript-client'
import type {
  ChatViewSubagent,
  ChatViewTranscript
} from '../../../../packages/plugin-sdk/chat-view'
import type { ChatViewKitState } from './chat-view-kit-store'

type Reading = {
  runId: string
  transcript: StructuredSubagentTranscript
  stream?: { close(): void }
  /** The object last handed out, renewed when the transcript changes. */
  handed?: { of: StructuredSubagentTranscript; view: ChatViewTranscript }
}

type Transcripts = ReadonlyMap<string, StructuredSubagentTranscript>

const NONE: Transcripts = new Map()

function closedTranscript(state: 'ended' | 'unsupported'): ChatViewTranscript {
  return { state, messages: [], close: () => {} }
}

/**
 * The transcripts one `useChatSubagents` caller has open. Each streams until the caller closes it,
 * unmounts or the host ends it; what was handed out always reads the newest state.
 */
export function useChatViewTranscripts(
  chat: ChatViewKitState['chat'],
  subagents: readonly ChatViewSubagent[]
): (id: string) => ChatViewTranscript {
  const [readings] = useState(() => new Map<string, Reading>())
  // What the caller last saw, so a change renews the function and with it the hook's result.
  const [seen, setSeen] = useState(NONE)
  const dropped = useRef(false)
  useEffect(() => {
    if (dropped.current) {
      dropped.current = false
      setSeen(new Map())
    }
    return () => {
      dropped.current = readings.size > 0
      for (const reading of readings.values()) {
        reading.stream?.close()
      }
      readings.clear()
    }
  }, [readings])

  return useCallback(
    (id: string): ChatViewTranscript => {
      const subagent = subagents.find((candidate) => candidate.id === id)
      if (!subagent) {
        return closedTranscript('ended')
      }
      const { runId } = subagent
      if (runId === undefined) {
        return closedTranscript('unsupported')
      }
      let reading = readings.get(id)
      if (reading?.runId !== runId) {
        reading?.stream?.close()
        const opened: Reading = { runId, transcript: { state: 'loading', messages: [] } }
        opened.stream = openStructuredSubagentTranscript({
          ...chat,
          runId,
          onChange: (transcript) => {
            opened.transcript = transcript
            setSeen((held) => new Map(held).set(id, transcript))
          }
        })
        readings.set(id, opened)
        reading = opened
      }
      const current = reading
      // Ahead of `seen` only between a frame and the redraw it asked for.
      const newest = seen.get(id) ?? current.transcript
      if (current.handed?.of === newest) {
        return current.handed.view
      }
      const view: ChatViewTranscript = {
        get state() {
          return current.transcript.state
        },
        get messages() {
          return current.transcript.messages
        },
        close() {
          if (readings.get(id) !== current) {
            return
          }
          current.stream?.close()
          current.transcript = { state: 'ended', messages: current.transcript.messages }
          readings.delete(id)
          setSeen((held) => {
            const next = new Map(held)
            next.delete(id)
            return next
          })
        }
      }
      current.handed = { of: newest, view }
      return view
    },
    [chat, subagents, readings, seen]
  )
}
