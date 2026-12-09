import { useId, useMemo, useState } from 'react'
import { Terminal } from 'lucide-react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../shared/global-settings-types'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control-ai-types'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control-ai'
import { setSourceControlActionDefault } from '../../../../../shared/source-control-ai-actions'
import { CUSTOM_AGENT_ID } from '../../../../../shared/commit-message-agent-spec'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import {
  DEFAULT_DICTATION_CORRECTION_WORD,
  dictationCleanupUsesCustomCommand,
  dictationCorrectionWord,
  isDictationCleanupOn,
  resolveDictationCleanupAgent
} from '../../../../../shared/speech/dictation/dictation-cleanup'
import { AgentIcon, getAgentLabel } from '@/lib/agent-catalog'
import { translate } from '@/i18n/i18n'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow, SettingsSwitchRow } from '../SettingsFormControls'
import { SettingsGroup } from '../SettingsGroup'
import { CustomAgentCommandField } from '../CustomAgentCommandField'
import { getAgentCatalogForAction } from '../source-control-action-recipe-options'
import { VoiceCleanupConsentDialog } from './VoiceCleanupConsentDialog'
import { VoiceCleanupInstructionsSetting } from './VoiceCleanupInstructionsSetting'

const DEFAULT_AGENT_VALUE = '__default_agent__'

type VoiceCleanupSettingsProps = {
  settings: GlobalSettings
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
}

function agentDisplayName(agentId: string, customLabel: string): string {
  return agentId === CUSTOM_AGENT_ID || !isTuiAgent(agentId) ? customLabel : getAgentLabel(agentId)
}

/** AI cleanup of dictated text: off by default, and asks before text first goes to an agent. */
export function VoiceCleanupSettings({
  settings,
  voiceSettings,
  onUpdateVoiceSettings,
  writeSourceControlAiSettings
}: VoiceCleanupSettingsProps): React.JSX.Element {
  const correctionLabelId = useId()
  const customCommandId = useId()
  const config = useMemo(
    () => normalizeSourceControlAiSettings(settings.sourceControlAi, settings.commitMessageAi),
    [settings.sourceControlAi, settings.commitMessageAi]
  )
  // Turning cleanup on, or picking an agent text hasn't gone to yet, waits for the user's OK.
  const [pending, setPending] = useState<{
    agentId: string
    selection: string | null
  } | null>(null)
  const [correctionDraft, setCorrectionDraft] = useState<string | null>(null)
  const customLabel = translate(
    'auto.components.settings.SourceControlAiActionRecipeDefaults.0740d30915',
    'Custom command'
  )
  const on = isDictationCleanupOn(settings)
  const agentId = resolveDictationCleanupAgent(settings)
  const agentLabel = agentId ? agentDisplayName(agentId, customLabel) : ''
  const recipe = config.actions?.dictationCleanup
  const selectedAgent = recipe?.agentId ?? null
  const [editingCustomCommand, setEditingCustomCommand] = useState(false)
  const showAgent = on || !agentId || editingCustomCommand
  const showCustomCommand = showAgent && dictationCleanupUsesCustomCommand(settings)
  const agentOptions = getAgentCatalogForAction('dictationCleanup', selectedAgent)
  const saveFailed = (): void => {
    toast.error(
      translate('components.settings.voice.cleanup.saveFailed', 'Could not save AI cleanup.')
    )
  }

  const writeAgent = (selection: string | null): Promise<void> =>
    writeSourceControlAiSettings((current) => ({
      actions: setSourceControlActionDefault(current.actions, 'dictationCleanup', {
        agentId: selection === null ? null : isTuiAgent(selection) ? selection : CUSTOM_AGENT_ID
      })
    }))

  const pickAgent = (value: string): void => {
    const selection = value === DEFAULT_AGENT_VALUE ? null : value
    const next = resolveDictationCleanupAgent({
      ...settings,
      sourceControlAi: {
        ...config,
        actions: setSourceControlActionDefault(config.actions, 'dictationCleanup', {
          agentId: selection === null || isTuiAgent(selection) ? selection : CUSTOM_AGENT_ID
        })
      }
    })
    if (on && next && next !== voiceSettings.aiCleanupConsentAgent) {
      setPending({ agentId: next, selection })
      return
    }
    void writeAgent(selection).catch(saveFailed)
  }

  const toggle = (): void => {
    if (on) {
      onUpdateVoiceSettings({ aiCleanup: false })
    } else if (agentId && voiceSettings.aiCleanupConsentAgent === agentId) {
      onUpdateVoiceSettings({ aiCleanup: true })
    } else if (agentId) {
      setPending({ agentId, selection: selectedAgent })
    } else {
      toast.error(
        translate(
          'components.settings.voice.cleanup.noAgent',
          'No agent can run AI cleanup. Pick one below.'
        )
      )
    }
  }

  const confirm = async (): Promise<void> => {
    if (!pending) {
      return
    }
    setPending(null)
    if (pending.selection !== selectedAgent) {
      await writeAgent(pending.selection)
    }
    onUpdateVoiceSettings({ aiCleanup: true, aiCleanupConsentAgent: pending.agentId })
  }

  const saveCorrectionWord = (): void => {
    if (correctionDraft !== null) {
      onUpdateVoiceSettings({ dictationCorrectionWord: correctionDraft.trim() })
      setCorrectionDraft(null)
    }
  }

  return (
    <>
      <SettingsGroup title={translate('components.settings.voice.cleanup.title', 'Cleanup')}>
        <SettingsSwitchRow
          label={translate('components.settings.voice.cleanup.label', 'AI cleanup')}
          description={translate(
            'components.settings.voice.cleanup.description',
            'Fixes punctuation, numbers and spoken corrections before text lands. Sends the text to {{agent}}, never audio.',
            {
              agent:
                agentLabel || translate('components.settings.voice.cleanup.anAgent', 'an AI agent')
            }
          )}
          checked={on}
          onChange={toggle}
        />
        {showAgent ? (
          <SettingsRow
            label={translate('components.settings.voice.cleanup.agent', 'Agent and model')}
            description={translate(
              'components.settings.voice.cleanup.agentDescription',
              'Runs on this computer. A small, fast model keeps the wait short.'
            )}
            control={
              <div className="w-[220px]">
                <Select value={selectedAgent ?? DEFAULT_AGENT_VALUE} onValueChange={pickAgent}>
                  <SelectTrigger
                    size="sm"
                    className="h-8 w-full text-xs"
                    aria-label={translate(
                      'components.settings.voice.cleanup.agent',
                      'Agent and model'
                    )}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_AGENT_VALUE}>
                      <span className="flex items-center gap-2">
                        <Terminal className="size-3.5 text-muted-foreground" />
                        {translate(
                          'auto.components.settings.SourceControlAiActionRecipeDefaults.ee0e5c2a48',
                          'Use default agent'
                        )}
                      </span>
                    </SelectItem>
                    <SelectItem value={CUSTOM_AGENT_ID}>
                      <span className="flex items-center gap-2">
                        <Terminal className="size-3.5 text-muted-foreground" />
                        {customLabel}
                      </span>
                    </SelectItem>
                    {agentOptions.map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        <span className="flex items-center gap-2">
                          <AgentIcon agent={agent.id} size={14} />
                          {agent.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            }
          />
        ) : null}
        {showCustomCommand ? (
          <div data-settings-row="" className="py-3">
            <CustomAgentCommandField
              id={customCommandId}
              value={config.customAgentCommand}
              onChange={(customAgentCommand) => {
                setEditingCustomCommand(true)
                void writeSourceControlAiSettings({ customAgentCommand }).catch(saveFailed)
              }}
              description={translate(
                'settings.chat.names.customCommandDescription',
                'Command line shared by recipes that select Custom command. Use {prompt} to pass the input as an argument; otherwise it is piped to stdin.'
              )}
            />
          </div>
        ) : null}
        {on ? (
          <>
            <SettingsRow
              label={translate(
                'components.settings.voice.cleanup.correctionWord',
                'Correction word'
              )}
              labelId={correctionLabelId}
              description={translate(
                'components.settings.voice.cleanup.correctionWordDescription',
                'Say it to take back what you just said: “at four, {{word}}, at five”.',
                {
                  word: dictationCorrectionWord(voiceSettings) || DEFAULT_DICTATION_CORRECTION_WORD
                }
              )}
              control={
                <Input
                  aria-labelledby={correctionLabelId}
                  className="h-8 w-40"
                  value={correctionDraft ?? dictationCorrectionWord(voiceSettings)}
                  placeholder={translate(
                    'components.settings.voice.cleanup.correctionWordOff',
                    'None'
                  )}
                  onChange={(event) => setCorrectionDraft(event.target.value)}
                  onBlur={saveCorrectionWord}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      saveCorrectionWord()
                    }
                  }}
                />
              }
            />
            <VoiceCleanupInstructionsSetting
              instructions={voiceSettings.aiCleanupInstructions}
              onSave={(aiCleanupInstructions) => onUpdateVoiceSettings({ aiCleanupInstructions })}
            />
          </>
        ) : null}
      </SettingsGroup>
      <VoiceCleanupConsentDialog
        request={
          pending
            ? {
                agentId: pending.agentId,
                agentLabel: agentDisplayName(pending.agentId, customLabel),
                commandOverridden: Object.entries(settings.agentCmdOverrides ?? {}).some(
                  ([id, command]) => id === pending.agentId && Boolean(command?.trim())
                )
              }
            : null
        }
        onCancel={() => setPending(null)}
        onConfirm={() => void confirm().catch(saveFailed)}
      />
    </>
  )
}
