import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import {
  describeOverriddenOptionIds,
  type AgentLaunchOptionSelection
} from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { TuiAgent } from '../../../../shared/tui-agent'

export function SourceControlRecipeArguments({
  id,
  agent,
  value,
  launchOptions,
  placeholder,
  inheritedValue,
  disabled,
  onChange
}: {
  id: string
  agent?: TuiAgent | null
  value: string
  launchOptions?: AgentLaunchOptionSelection
  placeholder?: string
  inheritedValue?: string | null
  disabled?: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const overridden = agent
    ? describeOverriddenOptionIds(agent, {
        ...launchOptions,
        agentArgs: value
      }).filter((id) =>
        id === 'model'
          ? Boolean(launchOptions?.model)
          : launchOptions?.optionValues?.[id] !== undefined
      )
    : []
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {translate(
          'auto.components.agent.launch.AgentLaunchOverridesFields.cliArguments',
          'CLI arguments'
        )}
      </Label>
      <Input
        id={id}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        disabled={disabled}
        className="h-8 font-mono text-xs"
        onChange={(event) => onChange(event.target.value)}
      />
      {overridden.length > 0 ? (
        <p className="text-2xs text-muted-foreground">
          {translate(
            'auto.components.agent.launch.AgentLaunchOverridesFields.setByCliArguments',
            'Set by CLI arguments'
          )}
          : {overridden.join(', ')}
        </p>
      ) : inheritedValue ? (
        <p className="text-2xs text-muted-foreground">
          {translate(
            'auto.components.agent.launch.AgentLaunchOverridesFields.inheritedHint',
            'Default: {{value0}}',
            { value0: inheritedValue }
          )}
        </p>
      ) : null}
    </div>
  )
}
