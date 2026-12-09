import { useCallback, useMemo, useRef, useState } from 'react'
import type { AgentChildWorkView } from '../../../../../shared/agent-status-child-work-view'
import { indexNativeChatSubagentDetails } from '../../../../../shared/native-chat-subagent-details'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../shared/native-chat-types'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'

const NO_ENTRIES: readonly NativeChatSubagentEntry[] = []

export function useChatSubagentSheet(
  scope: string,
  messages: readonly NativeChatMessage[],
  roster: StructuredAgentSubagentRoster,
  children: readonly AgentChildWorkView[] | undefined
) {
  const [pane, setPane] = useState<HTMLDivElement | null>(null)
  const [selected, setSelected] = useState<{ scope: string; id: string } | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const details = useMemo(
    () => indexNativeChatSubagentDetails(messages, children),
    [messages, children]
  )
  const select = useCallback((id: string) => setSelected({ scope, id }), [scope])
  const context = useMemo(
    () => ({
      details,
      open(id: string, source: HTMLElement) {
        if (!source.closest('[data-chat-subagent-sheet]')) {
          opener.current = source
        }
        select(id)
      }
    }),
    [details, select]
  )
  const id = selected?.scope === scope ? selected.id : undefined
  const entry = id === undefined ? undefined : (roster.get(id)?.entry ?? details.get(id)?.entry)
  if (selected && entry === undefined) {
    setSelected(null)
  }
  const shown = entry !== undefined
  const entries = useMemo(() => {
    if (!shown) {
      return NO_ENTRIES
    }
    const all = [...roster.values()].map((row) => row.entry)
    for (const [id, detail] of details) {
      if (detail.entry && !roster.has(id)) {
        all.push(detail.entry)
      }
    }
    return all
  }, [shown, roster, details])
  return {
    pane,
    setPane,
    entry,
    entries,
    context,
    select,
    close: () => setSelected(null),
    restoreFocus() {
      if (document.activeElement === document.body || pane?.contains(document.activeElement)) {
        const source = opener.current
        const target = source?.isConnected && !source.closest('[hidden], [inert]') ? source : pane
        target?.focus({ preventScroll: true })
      }
      opener.current = null
    }
  }
}
