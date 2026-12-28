import { useState } from 'react'
import { Bot } from 'lucide-react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import {
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import type { AgentLaunchOverrides } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { NewTabAgentMenuRow } from '@/lib/new-tab-agent-menu-rows'
import type { NewTabAgentMenuModel } from './use-new-tab-agent-menu-rows'
import { translate } from '@/i18n/i18n'

export function NewAgentLaunchMenu({
  worktreeId,
  model,
  runLaunch,
  onBlank,
  onDone,
  disabled
}: {
  worktreeId: string
  model: NewTabAgentMenuModel
  runLaunch: (row: NewTabAgentMenuRow, overrides?: AgentLaunchOverrides) => void
  onBlank?: () => void
  onDone?: () => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const preferChat = useAppStore((state) => state.settings?.defaultAgentOpensChat === true)
  const rows = model.state === 'settled' ? model.rows : []
  const chat = rows.find((row) => row.kind === 'chat')
  const firstTerminal = rows.find((row) => row.kind === 'terminal')
  const selected =
    preferChat && chat?.engine
      ? { agent: 'chat' as const, engine: chat.engine }
      : !firstTerminal && chat?.engine === PI_BOLT_AGENT_ID
        ? { agent: 'chat' as const, engine: PI_BOLT_AGENT_ID }
        : { agent: firstTerminal?.agent ?? null }
  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger disabled={disabled}>
        <Bot className="size-4" />
        {translate('auto.components.tab.bar.NewAgentLaunchMenu.4677813597', 'New agent')}
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          className="w-[26rem] max-w-[calc(100vw-1rem)] border-border bg-popover p-0 shadow-floating dark:bg-popover"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') {
              event.stopPropagation()
            }
          }}
        >
          {open && (
            <AgentLaunchPicker
              embedded
              worktreeId={worktreeId}
              value={selected}
              allowChat
              inheritChatDefaults
              allowBlankTerminal={!!onBlank}
              onValueChange={(pick) => {
                setOpen(false)
                if (pick.agent === 'chat' && pick.engine) {
                  runLaunch(
                    { kind: 'chat', engine: pick.engine, executionHostId: chat?.executionHostId },
                    pick.overrides
                  )
                } else if (isTuiAgent(pick.agent)) {
                  const row = rows.find(
                    (candidate) => candidate.kind === 'terminal' && candidate.agent === pick.agent
                  )
                  runLaunch(row ?? { kind: 'terminal', agent: pick.agent }, pick.overrides)
                } else if (pick.agent === null) {
                  onBlank?.()
                }
                onDone?.()
              }}
            />
          )}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}
