import { Check } from 'lucide-react'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { AgentCatalogEntry } from '@/lib/agent-catalog'
import { AgentIcon, ChatProviderIcon, getAgentLabel } from '@/lib/agent-catalog'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { SettingsSubsectionHeader } from './SettingsFormControls'

function DefaultAgentPill({
  active,
  onClick,
  children
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
        active
          ? 'border-muted-foreground/40 bg-accent font-medium text-accent-foreground'
          : 'border-border bg-background/50 text-muted-foreground hover:border-muted-foreground/35 hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}

export function AgentDefaultSetting({
  defaultAgent,
  automaticAgent,
  enabledDetectedAgents,
  description,
  chat,
  onSetDefault
}: {
  defaultAgent: TuiAgent | 'blank' | null
  automaticAgent: TuiAgent | null | undefined
  enabledDetectedAgents: AgentCatalogEntry[]
  description: string
  /** Offered where Chat can be the default agent; selecting it leaves the stored agent alone. */
  chat?: { selected: boolean; onSelect: () => void }
  onSetDefault: (agent: TuiAgent | 'blank' | null) => void
}): React.JSX.Element {
  const chatSelected = chat?.selected === true
  const autoActive = !chatSelected && defaultAgent === null

  return (
    <section data-settings-row="" className="space-y-4">
      <SettingsSubsectionHeader
        settingKeys={chat ? ['defaultTuiAgent', 'defaultAgentOpensChat'] : undefined}
        title={translate('auto.components.settings.AgentsPane.385212c7a1', 'Default Agent')}
        description={description}
      />
      <div className="flex flex-wrap gap-2">
        <DefaultAgentPill
          active={autoActive}
          onClick={() => onSetDefault(autoActive ? 'blank' : null)}
        >
          {autoActive && <Check className="size-3.5" />}
          {translate('auto.components.settings.AgentsPane.92033495ff', 'Auto')}
        </DefaultAgentPill>
        {chat ? (
          <DefaultAgentPill active={chatSelected} onClick={chat.onSelect}>
            <ChatProviderIcon engine={null} size={14} />
            {translate('settings.agents.defaultChat', 'Chat')}
            {chatSelected && <Check className="size-3.5" />}
          </DefaultAgentPill>
        ) : null}
        {enabledDetectedAgents.map((agent) => {
          const isActive = !chatSelected && defaultAgent === agent.id
          return (
            <DefaultAgentPill
              key={agent.id}
              active={isActive}
              onClick={() => onSetDefault(isActive ? 'blank' : agent.id)}
            >
              <AgentIcon agent={agent.id} size={14} />
              {agent.label}
              {isActive && <Check className="size-3.5" />}
            </DefaultAgentPill>
          )
        })}
      </div>
      {automaticAgent !== undefined && (
        <p className="text-xs text-muted-foreground">
          {automaticAgent === null
            ? translate(
                'settings.agents.noAutomaticDefault',
                'No enabled agents detected on this host.'
              )
            : translate('settings.agents.automaticDefault', 'Automatic choice: {{agent}}', {
                agent: getAgentLabel(automaticAgent)
              })}
        </p>
      )}
    </section>
  )
}
