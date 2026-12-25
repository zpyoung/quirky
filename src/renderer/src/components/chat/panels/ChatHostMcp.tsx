import { useState } from 'react'
import { Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { useHostStructuredAgent } from '@/runtime/use-host-structured-agent'
import { useMcpServers } from '@/components/settings/mcp-servers/use-mcp-servers'
import { CHAT_HOST_MCP_RUNTIME_CAPABILITY } from '../../../../../shared/mcp-servers/mcp-servers-capability'
import { chatMcpServers } from '../../../../../shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

type Props = { target: RuntimeClientTarget; worktreeId: string; agent: string }

function HostMcpList({ target, agent, worktreeId }: Props): React.JSX.Element {
  const { state, reload } = useMcpServers(target)
  if (state.status === 'loading') {
    return (
      <p className="text-xs text-muted-foreground">
        {translate('components.settings.mcpServers.loading', 'Loading MCP servers…')}
      </p>
    )
  }
  if (state.status !== 'ready') {
    return (
      <Button variant="ghost" size="xs" onClick={() => void reload()}>
        {translate('components.chat.mcp.retry', 'Retry loading MCP servers')}
      </Button>
    )
  }
  const servers = chatMcpServers(state.list, agent, worktreeId)
  return (
    <div className="space-y-2">
      {servers.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('components.chat.mcp.empty', 'No host MCP servers are enabled for this chat.')}
        </p>
      ) : (
        <ul className="max-h-48 space-y-1 overflow-y-auto scrollbar-sleek text-xs">
          {servers.map(({ id, name }) => (
            <li key={id}>{name}</li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.chat.mcp.nextStart',
          'Manage these in Settings → MCP Servers. Changes apply when the chat engine next starts.'
        )}
      </p>
    </div>
  )
}

export function ChatHostMcp(props: Props): React.JSX.Element | null {
  const supported = useStructuredAgentSessionHostCapability(
    props.target,
    CHAT_HOST_MCP_RUNTIME_CAPABILITY
  )
  const driver = useHostStructuredAgent(props.target, props.agent)?.driver
  const [open, setOpen] = useState(false)
  // Neither Pi nor a plugin agent on its protocol takes MCP servers.
  if (!supported || props.agent === 'pi' || driver === 'pi-rpc' || driver === 'pi-durable') {
    return null
  }
  const title = translate('components.settings.mcpServers.title', 'MCP Servers')
  return (
    <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 sm:px-4">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="xs" className="text-muted-foreground">
            <Server aria-hidden />
            {title}
          </Button>
        </PopoverTrigger>
        {open ? (
          <PopoverContent aria-label={title} align="start" className="space-y-2">
            <p className="text-sm font-medium">{title}</p>
            <HostMcpList {...props} />
          </PopoverContent>
        ) : null}
      </Popover>
    </div>
  )
}
