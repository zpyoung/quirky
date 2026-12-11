import { useRef, useState } from 'react'
import { toast } from 'sonner'
import type { McpAgentConfigDelivery } from '../../../../../shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'

const LABELS = { cursor: 'Cursor', grok: 'Grok', droid: 'Droid', antigravity: 'Antigravity' }

export function McpAgentFileDelivery({
  host,
  configs
}: {
  host: RuntimeClientTarget
  configs: readonly McpAgentConfigDelivery[]
}) {
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const confirm = useConfirmationDialog()
  const setEnabled = async (config: McpAgentConfigDelivery, enabled: boolean) => {
    if (pending.current) {
      return
    }
    pending.current = true
    setBusy(true)
    try {
      if (
        enabled &&
        !config.enabled &&
        !(await confirm({
          title: translate(
            'components.settings.mcpServers.fileConsent',
            'Allow Quirky to update {{agent}}’s MCP file?',
            { agent: LABELS[config.agent] }
          ),
          description: translate(
            'components.settings.mcpServers.fileConsentDescription',
            'Quirky adds its own entries to {{path}}. It does not put secrets in the file. Entries only give tools to terminals Quirky launches, and you can turn this off at any time.',
            { path: config.path }
          ),
          confirmLabel: translate(
            'components.settings.mcpServers.fileConsentAllow',
            'Allow file updates'
          )
        }))
      ) {
        return
      }
      const result = await callRuntimeRpc<McpAgentConfigDelivery>(
        host,
        'mcpServers.setAgentConfigDelivery',
        {
          agent: config.agent,
          path: config.path,
          enabled
        }
      )
      if (result.needsReview) {
        toast.warning(
          translate(
            'components.settings.mcpServers.fileConsentReview',
            'Quirky did not overwrite an edited or unreadable agent config. Review the file before trying again.'
          )
        )
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : translate(
              'components.settings.mcpServers.fileConsentError',
              'Could not change file delivery on this host.'
            )
      )
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <section className="space-y-1">
      <h4 className="text-sm font-medium">
        {translate(
          'components.settings.mcpServers.fileTitle',
          'Agents that use their own config files'
        )}
      </h4>
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.settings.mcpServers.fileDescription',
          'Turning this off removes Quirky’s unchanged entries. Your other entries and edits stay in place.'
        )}
      </p>
      {configs.map((config) => (
        <div
          key={config.agent}
          className="flex items-center justify-between gap-3 rounded-md px-2 py-2 hover:bg-accent/60"
        >
          <div className="min-w-0">
            <p className="text-sm">{LABELS[config.agent]}</p>
            <p className="break-all font-mono text-xs text-muted-foreground">{config.path}</p>
          </div>
          {config.needsReview ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void setEnabled(config, config.enabled)}
            >
              {translate('components.settings.mcpServers.fileRetry', 'Retry')}
            </Button>
          ) : null}
          <Switch
            aria-label={translate(
              'components.settings.mcpServers.fileDeliveryFor',
              'Enable file delivery for {{agent}}',
              { agent: LABELS[config.agent] }
            )}
            checked={config.enabled}
            disabled={busy}
            onCheckedChange={(enabled) => void setEnabled(config, enabled)}
          />
        </div>
      ))}
    </section>
  )
}
