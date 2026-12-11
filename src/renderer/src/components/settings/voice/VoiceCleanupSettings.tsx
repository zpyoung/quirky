import { useId, useMemo, useState } from 'react'
import { Terminal } from 'lucide-react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../shared/global-settings-types'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control-ai-types'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control-ai'
import { setSourceControlActionDefault } from '../../../../../shared/source-control-ai-actions'
import {
  DEFAULT_DICTATION_CORRECTION_WORD,
  dictationCorrectionWord,
  isDictationCleanupAgent,
  isDictationCleanupOn,
  resolveDictationCleanupTarget,
  type DictationCleanupAgent
} from '../../../../../shared/speech/dictation/dictation-cleanup'
import { AgentIcon, getAgentLabel } from '@/lib/agent-catalog'
import { translate } from '@/i18n/i18n'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow, SettingsSwitchRow } from '../SettingsFormControls'
import { SettingsGroup } from '../SettingsGroup'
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

/** AI cleanup of dictated text: off by default, and asks before text first goes to an agent. */
export function VoiceCleanupSettings({
  settings,
  voiceSettings,
  onUpdateVoiceSettings,
  writeSourceControlAiSettings
}: VoiceCleanupSettingsProps): React.JSX.Element {
  const correctionLabelId = useId()
  const config = useMemo(
    () => normalizeSourceControlAiSettings(settings.sourceControlAi, settings.commitMessageAi),
    [settings.sourceControlAi, settings.commitMessageAi]
  )
  // Turning cleanup on, or picking an agent text hasn't gone to yet, waits for the user's OK.
  const [pending, setPending] = useState<{
    agent: DictationCleanupAgent
    selection: DictationCleanupAgent | null
  } | null>(null)
  const [correctionDraft, setCorrectionDraft] = useState<string | null>(null)
  const on = isDictationCleanupOn(settings)
  const target = resolveDictationCleanupTarget(settings)
  const agentLabel = target ? getAgentLabel(target) : ''
  const recipe = config.actions?.dictationCleanup
  const storedAgent = recipe?.agentId
  const selectedAgent = storedAgent && isDictationCleanupAgent(storedAgent) ? storedAgent : null
  const showAgent = on || !target
  const agentOptions = getAgentCatalogForAction('dictationCleanup', selectedAgent).filter(
    ({ id }) => isDictationCleanupAgent(id) && !settings.agentCmdOverrides?.[id]?.trim()
  )
  const saveFailed = (): void => {
    toast.error(
      translate('components.settings.voice.cleanup.saveFailed', 'Could not save AI cleanup.')
    )
  }

  const actionsFor = (actions: typeof config.actions, selection: DictationCleanupAgent | null) =>
    setSourceControlActionDefault(actions, 'dictationCleanup', {
      agentId: selection,
      agentArgs: ''
    })
  const resolveWith = (selection: DictationCleanupAgent | null): DictationCleanupAgent | null =>
    resolveDictationCleanupTarget({
      ...settings,
      sourceControlAi: { ...config, actions: actionsFor(config.actions, selection) }
    })
  const writeAgent = (selection: DictationCleanupAgent | null): Promise<void> =>
    writeSourceControlAiSettings((current) => ({ actions: actionsFor(current.actions, selection) }))

  const pickAgent = (value: string): void => {
    const selection = isDictationCleanupAgent(value) ? value : null
    const agent = resolveWith(selection)
    if (!agent) {
      return
    }
    if (on && agent !== voiceSettings.aiCleanupConsentAgent) {
      setPending({ agent, selection })
    } else {
      void writeAgent(selection).catch(saveFailed)
    }
  }
  const noAgent = translate(
    'components.settings.voice.cleanup.toolFreeAgentNeeded',
    'Choose a cleanup agent without custom commands or arguments.'
  )

  const toggle = (): void => {
    if (on) {
      onUpdateVoiceSettings({ aiCleanup: false })
    } else if (target && voiceSettings.aiCleanupConsentAgent === target) {
      onUpdateVoiceSettings({ aiCleanup: true })
    } else if (target) {
      setPending({ agent: target, selection: selectedAgent })
    } else {
      toast.error(noAgent)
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
    onUpdateVoiceSettings({ aiCleanup: true, aiCleanupConsentAgent: pending.agent })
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
            description={
              target
                ? translate(
                    'components.settings.voice.cleanup.agentDescription',
                    'Runs on this computer. A small, fast model keeps the wait short.'
                  )
                : noAgent
            }
            control={
              <div className="w-[220px]">
                <Select
                  value={target ? (selectedAgent ?? DEFAULT_AGENT_VALUE) : ''}
                  onValueChange={pickAgent}
                >
                  <SelectTrigger
                    size="sm"
                    className="h-8 w-full text-xs"
                    aria-label={translate(
                      'components.settings.voice.cleanup.agent',
                      'Agent and model'
                    )}
                  >
                    <SelectValue
                      placeholder={translate(
                        'components.settings.voice.cleanup.agent',
                        'Agent and model'
                      )}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_AGENT_VALUE} disabled={!resolveWith(null)}>
                      <span className="flex items-center gap-2">
                        <Terminal className="size-3.5 text-muted-foreground" />
                        {translate(
                          'auto.components.settings.SourceControlAiActionRecipeDefaults.ee0e5c2a48',
                          'Use default agent'
                        )}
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
        agentLabel={pending ? getAgentLabel(pending.agent) : null}
        onCancel={() => setPending(null)}
        onConfirm={() => void confirm().catch(saveFailed)}
      />
    </>
  )
}
