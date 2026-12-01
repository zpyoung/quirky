import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { BRAINSTORM_INSTRUCTIONS_MAX_LENGTH } from '../../../../shared/agent-session-brainstorm/brainstorm-events'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Textarea } from '../ui/textarea'
import { SettingsSubsectionHeader } from './SettingsFormControls'
import { SearchableSetting } from './SearchableSetting'
import { getBrainstormInstructionsSearchEntry } from './brainstorm-instructions-search'

type BrainstormInstructionsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  onDirtyChange?: (dirty: boolean) => void
  forceVisible?: boolean
}

/** The owner's standing guidance, added to the built-in process in every brainstorm. */
export function BrainstormInstructionsSetting({
  settings,
  updateSettings,
  onDirtyChange,
  forceVisible = false
}: BrainstormInstructionsSettingProps): React.JSX.Element {
  const saved = settings.brainstormInstructions
  const [draft, setDraft] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const value = draft ?? saved
  const dirty = value !== saved
  const onDirtyChangeRef = useRef(onDirtyChange)
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])
  useEffect(() => {
    onDirtyChangeRef.current?.(dirty)
  }, [dirty])
  useEffect(() => () => onDirtyChangeRef.current?.(false), [])

  const save = async (): Promise<void> => {
    if (!dirty || isSaving) {
      return
    }
    setIsSaving(true)
    try {
      await updateSettings({ brainstormInstructions: value })
      setDraft(null)
    } catch (error) {
      console.error('Failed to save brainstorm instructions', error)
      toast.error(
        translate('settings.chat.brainstorm.saveFailed', 'Could not save brainstorm instructions.')
      )
    } finally {
      setIsSaving(false)
    }
  }

  const entry = getBrainstormInstructionsSearchEntry()
  return (
    <SearchableSetting
      {...entry}
      id="chat-brainstorm-instructions"
      forceVisible={forceVisible || dirty}
      className="max-w-none space-y-3"
    >
      <SettingsSubsectionHeader title={entry.title} />
      <Card>
        <CardContent>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{entry.description}</p>
            <Textarea
              rows={6}
              value={value}
              maxLength={BRAINSTORM_INSTRUCTIONS_MAX_LENGTH}
              aria-label={translate(
                'settings.chat.brainstorm.instructionsLabel',
                'Your brainstorm instructions'
              )}
              placeholder={translate(
                'settings.chat.brainstorm.placeholder',
                'e.g. Always ask how the feature behaves on mobile.'
              )}
              onChange={(event) => setDraft(event.target.value)}
            />
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={!dirty || isSaving}
                onClick={() => void save()}
              >
                {translate('settings.chat.brainstorm.saveInstructions', 'Save instructions')}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </SearchableSetting>
  )
}
