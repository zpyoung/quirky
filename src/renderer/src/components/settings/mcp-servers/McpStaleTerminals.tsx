import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { McpHostList, StaleMcpTerminal } from '../../../../../shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { restartStaleMcpTerminal } from '@/runtime/mcp-terminal-restart'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'

export function McpStaleTerminals({
  host,
  list
}: {
  host: RuntimeClientTarget
  list: McpHostList
}) {
  const targetId = host.kind === 'environment' ? host.environmentId : null
  const [stale, setStale] = useState<StaleMcpTerminal[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const request = useRef(0)
  const operation = useRef(false)
  const mounted = useRef(false)
  const confirm = useConfirmationDialog()
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const generation = ++request.current
      const target: RuntimeClientTarget = targetId
        ? { kind: 'environment', environmentId: targetId }
        : { kind: 'local' }
      if (!list.reportsStaleTerminals) {
        return
      }
      try {
        const result = await callRuntimeRpc<StaleMcpTerminal[]>(
          target,
          'mcpServers.sessions.stale',
          undefined,
          { signal }
        )
        if (!signal?.aborted && generation === request.current) {
          setStale(result)
        }
      } catch {
        if (!signal?.aborted && generation === request.current) {
          setStale([])
        }
      }
    },
    [list, targetId]
  )
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    setStale([])
    const controller = new AbortController()
    void reload(controller.signal)
    return () => controller.abort()
  }, [reload])

  const restart = async (terminal: StaleMcpTerminal) => {
    if (operation.current) {
      return
    }
    operation.current = true
    setBusy(terminal.handle)
    try {
      if (
        !(await confirm({
          title: translate('components.settings.mcpServers.restartTitle', 'Restart {{name}}?', {
            name: terminal.title
          }),
          description: translate(
            'components.settings.mcpServers.restartNote',
            'Quirky will try to resume this conversation with the current MCP settings. Working terminals and unsent input are left alone.'
          ),
          confirmLabel: translate('components.settings.mcpServers.restart', 'Restart')
        }))
      ) {
        return
      }
      if (!mounted.current) {
        return
      }
      const outcome = await restartStaleMcpTerminal(host, terminal)
      if (outcome === 'changed') {
        toast.info(
          translate(
            'components.settings.mcpServers.restartUnavailable',
            'Could not verify a safe restart. The terminal was left running.'
          )
        )
      } else if (outcome === 'parked') {
        toast.info(
          translate(
            'components.settings.mcpServers.restartParked',
            'Open the terminal to resume with the updated MCP servers.'
          )
        )
      } else {
        toast.info(
          translate('components.settings.mcpServers.restartRequested', 'Terminal resume requested.')
        )
      }
      await reload()
    } catch (failure) {
      toast.error(
        failure instanceof Error
          ? failure.message
          : translate(
              'components.settings.mcpServers.restartFailed',
              'The terminal did not confirm the restart.'
            )
      )
    } finally {
      operation.current = false
      setBusy(null)
    }
  }

  if (!list.reportsStaleTerminals || stale.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <p className="text-sm font-medium">
        {translate(
          'components.settings.mcpServers.staleTerminals',
          'Terminals with older MCP settings ({{count}})',
          { count: stale.length }
        )}
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="self-start"
        disabled={busy !== null}
        onClick={() => void reload()}
      >
        {translate('components.settings.mcpServers.refreshTerminals', 'Refresh terminals')}
      </Button>
      <ul className="scrollbar-sleek max-h-48 space-y-1 overflow-y-auto">
        {stale.map((terminal) => (
          <li
            key={terminal.handle}
            className="flex min-w-0 items-center justify-between gap-2 text-sm"
          >
            <span className="truncate" title={terminal.title}>
              {terminal.title}
            </span>
            {terminal.idle ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void restart(terminal)}
              >
                {translate('components.settings.mcpServers.restart', 'Restart')}
              </Button>
            ) : (
              <span className="shrink-0 text-xs text-muted-foreground">
                {translate('components.settings.mcpServers.restartNotIdle', 'Not idle')}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
