import { useMemo } from 'react'
import type {
  ChatViewAgentData,
  ChatViewTranscript
} from '../../../../packages/plugin-sdk/chat-view'
import { useChatViewKitSlice, type ChatViewKitState } from './chat-view-kit-store'
import { useChatViewTranscripts } from './use-chat-view-transcripts'
import { sameList, useStableByContent } from './use-stable-by-content'

export function useChatItems(): ChatViewKitState['items'] {
  return useChatViewKitSlice('items')
}

export function useChatTurn(): ChatViewKitState['turn'] {
  return useChatViewKitSlice('turn')
}

export function useChatSend(): ChatViewKitState['send'] {
  return useChatViewKitSlice('send')
}

export function useChatRequests(): ChatViewKitState['requests'] {
  return useChatViewKitSlice('requests')
}

export function useChatOptions(): ChatViewKitState['options'] {
  return useChatViewKitSlice('options')
}

export function useChatSubagents(): {
  subagents: ChatViewKitState['subagents']
  openTranscript(id: string): ChatViewTranscript
} {
  const held = useChatViewKitSlice('subagents')
  const openTranscript = useChatViewTranscripts(useChatViewKitSlice('chat'), held)
  // Copies, so a caller's edit never reaches the list a run is opened from.
  const subagents = useMemo(() => held.map((subagent) => ({ ...subagent })), [held])
  return useMemo(() => ({ subagents, openTranscript }), [subagents, openTranscript])
}

/** The agent's published values, or those whose key starts with `prefix`. */
export function useAgentData(prefix?: string): readonly ChatViewAgentData[] {
  const all = useChatViewKitSlice('agentData')
  const matching = useMemo(
    () => (prefix === undefined ? all : all.filter((datum) => datum.key.startsWith(prefix))),
    [all, prefix]
  )
  return useStableByContent(matching, sameList)
}
