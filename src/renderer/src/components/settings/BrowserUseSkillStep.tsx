import { AgentSkillSetupPanel } from './AgentSkillSetupPanel'
import { StepBadge } from './SetupStepBadge'
import { translate } from '@/i18n/i18n'

type Props = {
  command: string
  skillDetected: boolean
  skillLoading: boolean
  skillError: string | null
  onBeforeOpenTerminal?: () => void | Promise<void>
  onRecheck: () => void | Promise<unknown>
}

export function BrowserUseSkillStep({
  command,
  skillDetected,
  skillLoading,
  skillError,
  onBeforeOpenTerminal,
  onRecheck
}: Props): React.JSX.Element {
  return (
    <AgentSkillSetupPanel
      variant="inline"
      title={translate(
        'auto.components.settings.BrowserUseSkillStep.459e24eebc',
        'Browser Use skill'
      )}
      description={translate(
        'auto.components.settings.BrowserUseSkillStep.0871b6998d',
        "Enables agents to navigate and verify pages in Quirky's browser."
      )}
      command={command}
      terminalTitle="Browser Use setup"
      terminalAriaLabel="Browser Use skill install terminal"
      terminalWorktreeId="settings-browser-use-skill-terminal"
      installed={skillDetected}
      loading={skillLoading}
      error={skillError}
      leading={<StepBadge index={1} state={skillDetected ? 'done' : 'pending'} />}
      onBeforeOpenTerminal={onBeforeOpenTerminal}
      onRecheck={onRecheck}
    />
  )
}
