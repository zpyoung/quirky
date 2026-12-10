import { useCallback, useEffect, useRef, useState } from 'react'
import type { McpHostList } from '../../../../../shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { onMcpServersChangedWindowEvent } from '@/lib/mcp-servers-changed-window-event'
import { hostHasMcpServers, listMcpServers } from '@/runtime/mcp-servers-client'

export type McpServersState =
  | { status: 'loading' }
  | { status: 'unsupported' }
  | { status: 'error'; message: string }
  | { status: 'ready'; list: McpHostList }

function targetKey(target: RuntimeClientTarget): string | null {
  return target.kind === 'local' ? null : target.environmentId
}

/** The host's MCP server list, re-read whenever any client changes it. */
export function useMcpServers(target: RuntimeClientTarget): {
  state: McpServersState
  reload: () => Promise<void>
} {
  const [state, setState] = useState<McpServersState>({ status: 'loading' })
  const key = targetKey(target)
  const generation = useRef(0)

  const reload = useCallback(async () => {
    const current = ++generation.current
    const host: RuntimeClientTarget =
      key === null ? { kind: 'local' } : { kind: 'environment', environmentId: key }
    try {
      if (!(await hostHasMcpServers(host))) {
        if (current === generation.current) {
          setState({ status: 'unsupported' })
        }
        return
      }
      const list = await listMcpServers(host)
      if (current === generation.current) {
        setState({ status: 'ready', list })
      }
    } catch (error) {
      if (current === generation.current) {
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }, [key])

  useEffect(() => {
    setState({ status: 'loading' })
    void reload()
    const stopWindow = onMcpServersChangedWindowEvent((environmentId) => {
      if (environmentId === key) {
        void reload()
      }
    })
    // The desktop's own host announces over IPC; a web client has no such bridge.
    const stopLocal =
      key === null && window.api.mcpServers
        ? window.api.mcpServers.onChanged(() => void reload())
        : null
    return () => {
      stopWindow()
      stopLocal?.()
    }
  }, [key, reload])

  return { state, reload }
}
