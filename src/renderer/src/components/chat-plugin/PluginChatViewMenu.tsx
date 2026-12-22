import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { isChatViewChoice } from '@/lib/plugin-chat-view-session-choice'
import { openPluginChatViewSettings } from '@/lib/plugin-chat-view-settings-target'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { AgentType } from '../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { ChatViewChoice } from '../../../../shared/plugins/plugin-approval'
import type { ReadyPluginChatView } from './plugin-chat-view-selection'

/** The slot's own way to switch one chat's view, outside anything the view draws. */
export function PluginChatViewMenu({
  views,
  current,
  agent,
  target,
  onChoose
}: {
  views: readonly ReadyPluginChatView[]
  current: ReadyPluginChatView | null
  agent: AgentType
  target: RuntimeClientTarget
  onChoose: (choice: ChatViewChoice) => void
}): React.JSX.Element {
  return (
    <div className="flex shrink-0 justify-end border-b border-border px-2 py-0.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="xs">
            {translate('components.chatPlugin.pluginView.menu', 'View: {{name}}', {
              name:
                current?.title ?? translate('components.chatPlugin.pluginView.builtIn', 'Built-in')
            })}
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={current?.viewKey ?? 'builtin'}
            onValueChange={(value) => {
              if (isChatViewChoice(value)) {
                onChoose(value)
              }
            }}
          >
            {views.map((view) => (
              <DropdownMenuRadioItem key={view.viewKey} value={view.viewKey}>
                {view.title}
              </DropdownMenuRadioItem>
            ))}
            <DropdownMenuRadioItem value="builtin">
              {translate(
                'components.chatPlugin.pluginView.builtInForChat',
                'Built-in, for this chat'
              )}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={openPluginChatViewSettings}>
            {translate(
              'components.chatPlugin.pluginView.chooseForAgent',
              'Choose for all {{agent}} chats…',
              { agent: structuredAgentLabel(agent, executionHostIdForStructuredTarget(target)) }
            )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
