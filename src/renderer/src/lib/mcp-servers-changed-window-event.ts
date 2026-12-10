/** Renderer-internal fan-out for a host's `mcpServersChanged`, so every MCP view re-reads. */
export const MCP_SERVERS_CHANGED_EVENT = 'quirky:mcp-servers-changed'

/** `environmentId` names the host whose list changed; null means this desktop's own. */
export type McpServersChangedWindowDetail = { environmentId: string | null }

export function emitMcpServersChangedWindowEvent(detail: McpServersChangedWindowDetail): void {
  window.dispatchEvent(
    new CustomEvent<McpServersChangedWindowDetail>(MCP_SERVERS_CHANGED_EVENT, { detail })
  )
}

/** Calls `listener` with the changed host's environment id (null for this desktop). */
export function onMcpServersChangedWindowEvent(
  listener: (environmentId: string | null) => void
): () => void {
  const handle = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail
    const environmentId =
      detail && typeof detail === 'object' && 'environmentId' in detail
        ? detail.environmentId
        : null
    listener(typeof environmentId === 'string' ? environmentId : null)
  }
  window.addEventListener(MCP_SERVERS_CHANGED_EVENT, handle)
  return () => window.removeEventListener(MCP_SERVERS_CHANGED_EVENT, handle)
}
