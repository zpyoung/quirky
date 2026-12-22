import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import { pluginAgentStatusReason, type PluginAgentStatus } from '@/lib/plugin-agent-status'

/**
 * How to get a plugin agent's program onto a host: the plugin's own command to copy, which Quirky
 * never runs, and a way to check again.
 */
export function PluginAgentInstallBox({
  agentName,
  hostLabel,
  status,
  reasonShown = false,
  onCheckAgain
}: {
  agentName: string
  hostLabel: string
  status: Extract<PluginAgentStatus, { kind: 'program-missing' | 'version-unsupported' }>
  /** The surface around the box already says why. */
  reasonShown?: boolean
  onCheckAgain: () => void
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const { install } = status
  return (
    <Card className="gap-0 py-3" data-plugin-agent-install={status.kind}>
      <CardContent className="space-y-2 px-3">
        <p className="text-sm font-medium">
          {status.kind === 'program-missing'
            ? translate(
                'components.chat.pluginAgent.installTitle',
                'Install {{agent}} on {{host}}',
                {
                  agent: agentName,
                  host: hostLabel
                }
              )
            : translate('components.chat.pluginAgent.updateTitle', 'Update {{agent}}', {
                agent: agentName
              })}
        </p>
        {status.kind === 'version-unsupported' && !reasonShown ? (
          <p className="text-xs text-muted-foreground">
            {pluginAgentStatusReason(status, agentName, hostLabel)}
          </p>
        ) : null}
        {install ? (
          <>
            <code className="block rounded-md bg-muted px-2 py-1 font-mono text-xs [overflow-wrap:anywhere]">
              {install}
            </code>
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.chat.pluginAgent.installNote',
                'The plugin supplied this command. Quirky doesn’t run it for you.'
              )}
            </p>
          </>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {install ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() =>
                void window.api.ui.writeClipboardText(install).then(() => setCopied(true))
              }
            >
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied
                ? translate('components.chat.pluginAgent.copied', 'Copied')
                : translate('components.chat.pluginAgent.copy', 'Copy')}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="xs" onClick={onCheckAgain}>
            {translate('components.chat.pluginAgent.checkAgain', 'Check again')}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
