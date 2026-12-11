import { useEffect, useState } from 'react'
import { Puzzle } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { ensurePluginTab } from '@/lib/ensure-plugin-tab'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { useWorktreeRuntimeTarget } from '@/runtime/use-worktree-runtime-target'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host'
import { PLUGIN_RUNTIME_PANELS_CAPABILITY } from '../../../../shared/host-runtime-capabilities'
import {
  readRuntimeMainPluginPanels,
  type RuntimePluginPanel
} from '../../../../shared/plugins/runtime-plugin-panels'
import { RUNTIME_PLUGIN_TAB_PREFIX } from '../../../../shared/plugins/plugin-tab-key'

export function RuntimePluginTabMenu({
  worktreeId,
  groupId
}: {
  worktreeId: string
  groupId?: string
}) {
  const target = useWorktreeRuntimeTarget(worktreeId)
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const [loaded, setLoaded] = useState<{ id: string; panels: RuntimePluginPanel[] } | null>(null)

  useEffect(() => {
    if (!environmentId) {
      return
    }
    const abort = new AbortController()
    void (async () => {
      if (
        !(await runtimeEnvironmentSupportsCapability(
          environmentId,
          PLUGIN_RUNTIME_PANELS_CAPABILITY
        )) ||
        abort.signal.aborted
      ) {
        return
      }
      const result = await callRuntimeRpc(
        { kind: 'environment', environmentId },
        'plugins.list',
        undefined,
        { signal: abort.signal }
      )
      if (!abort.signal.aborted) {
        setLoaded({ id: environmentId, panels: readRuntimeMainPluginPanels(result) })
      }
    })().catch(() => {
      if (!abort.signal.aborted) {
        setLoaded(null)
      }
    })
    return () => abort.abort()
  }, [environmentId])

  if (!environmentId || loaded?.id !== environmentId || loaded.panels.length === 0) {
    return null
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  return (
    <>
      <DropdownMenuSeparator />
      {loaded.panels.map((panel) => (
        <DropdownMenuItem
          key={panel.tabKey}
          onSelect={() =>
            ensurePluginTab(worktreeId, `${RUNTIME_PLUGIN_TAB_PREFIX}${panel.tabKey}`, {
              executionHostId: hostId,
              targetGroupId: groupId,
              label: panel.title
            })
          }
        >
          <Puzzle className="size-4 text-muted-foreground" />
          <span className="truncate">
            {translate('plugins.runtimePanel.menu', 'Host plugin: {{name}}', { name: panel.title })}
          </span>
        </DropdownMenuItem>
      ))}
    </>
  )
}
