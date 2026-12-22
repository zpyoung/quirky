import type React from 'react'
import { useState } from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  DEFAULT_EDITOR_AUTO_SAVE_DELAY_MS,
  MAX_EDITOR_AUTO_SAVE_DELAY_MS,
  MIN_EDITOR_AUTO_SAVE_DELAY_MS
} from '../../../../shared/constants'
import { clampNumber } from '@/lib/terminal-theme'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { SearchableSetting } from './SearchableSetting'
import { SettingsGroup } from './SettingsGroup'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { translate } from '@/i18n/i18n'
import {
  CollapseUnchangedRegionsRow,
  DiffDefaultViewRow,
  DiffFileTreeRow,
  DiffShowWhitespaceRow,
  DiffWordWrapRow,
  EditorAutoSaveRow,
  EditorEndOfLineRow,
  EditorFormatOnSaveRow,
  EditorInsertFinalNewlineRow,
  EditorMinimapEnabledRow,
  EditorWordWrapRow,
  InlineGitBlameRow,
  MarkdownReviewToolsEnabledRow,
  RichMarkdownSpellcheckRow
} from './editor-setting-rows'
import { MarkdownDefaultViewSetting } from './MarkdownDefaultViewSetting'
import { EditorFontFamilySetting } from './EditorFontFamilySetting'
import {
  createAutoSaveDelayDraftState,
  resolveAutoSaveDelayDraftState,
  updateAutoSaveDelayDraftState
} from './auto-save-delay-draft'

type GeneralEditorSettingsSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  fontSuggestions: string[]
  onRequestFontSuggestions?: () => void
}

export function GeneralEditorSettingsSection({
  settings,
  updateSettings,
  fontSuggestions,
  onRequestFontSuggestions
}: GeneralEditorSettingsSectionProps): React.JSX.Element {
  const [autoSaveDelayDraftState, setAutoSaveDelayDraftState] = useState(() =>
    createAutoSaveDelayDraftState(settings.editorAutoSaveDelayMs)
  )

  const resolvedAutoSaveDelayDraftState = resolveAutoSaveDelayDraftState(
    autoSaveDelayDraftState,
    settings.editorAutoSaveDelayMs
  )
  if (resolvedAutoSaveDelayDraftState !== autoSaveDelayDraftState) {
    // Why: Settings can be updated outside this pane; reconcile drafts before
    // paint so the visible input never lags behind the persisted value.
    setAutoSaveDelayDraftState(resolvedAutoSaveDelayDraftState)
  }
  const autoSaveDelayDraft = resolvedAutoSaveDelayDraftState.draft

  const updateAutoSaveDelayDraft = (draft: string): void => {
    setAutoSaveDelayDraftState((current) =>
      updateAutoSaveDelayDraftState(current, settings.editorAutoSaveDelayMs, draft)
    )
  }

  const commitAutoSaveDelay = (): void => {
    const trimmed = autoSaveDelayDraft.trim()
    if (trimmed === '') {
      setAutoSaveDelayDraftState(createAutoSaveDelayDraftState(settings.editorAutoSaveDelayMs))
      return
    }

    const value = Number(trimmed)
    if (!Number.isFinite(value)) {
      setAutoSaveDelayDraftState(createAutoSaveDelayDraftState(settings.editorAutoSaveDelayMs))
      return
    }

    const next = clampNumber(
      Math.round(value),
      MIN_EDITOR_AUTO_SAVE_DELAY_MS,
      MAX_EDITOR_AUTO_SAVE_DELAY_MS
    )
    updateSettings({ editorAutoSaveDelayMs: next })
    setAutoSaveDelayDraftState((current) =>
      updateAutoSaveDelayDraftState(current, settings.editorAutoSaveDelayMs, String(next))
    )
  }

  return (
    <div id="general-editor-settings" className="flex flex-col gap-6">
      <SettingsGroup
        title={translate(
          'auto.components.settings.GeneralEditorSettingsSection.45c6e85c4d',
          'Editor'
        )}
        description={translate(
          'auto.components.settings.GeneralEditorSettingsSection.d21136d9ef',
          'Configure how Quirky persists file edits.'
        )}
      >
        <EditorFormatOnSaveRow settings={settings} updateSettings={updateSettings} />
        <EditorInsertFinalNewlineRow settings={settings} updateSettings={updateSettings} />
        <EditorEndOfLineRow settings={settings} updateSettings={updateSettings} />

        <EditorAutoSaveRow settings={settings} updateSettings={updateSettings} />

        <SearchableSetting
          id={GENERAL_SETTING_ANCHORS.autoSaveDelay}
          title={translate(
            'auto.components.settings.GeneralEditorSettingsSection.d6cf227ca0',
            'Auto Save Delay'
          )}
          description={translate(
            'auto.components.settings.GeneralEditorSettingsSection.1bec6d8318',
            'How long Quirky waits after your last edit before saving automatically.'
          )}
          keywords={['autosave', 'delay', 'milliseconds']}
          className="flex items-center justify-between gap-4 py-2"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label>
              {translate(
                'auto.components.settings.GeneralEditorSettingsSection.d6cf227ca0',
                'Auto Save Delay'
              )}
            </Label>
            <p className="text-xs text-muted-foreground">
              {translate(
                'auto.components.settings.GeneralEditorSettingsSection.8112cd6dcf',
                'How long Quirky waits after your last edit before saving automatically. First launch defaults to'
              )}{' '}
              {DEFAULT_EDITOR_AUTO_SAVE_DELAY_MS}{' '}
              {translate('auto.components.settings.GeneralEditorSettingsSection.fc5c5306ff', 'ms.')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Input
              type="number"
              min={MIN_EDITOR_AUTO_SAVE_DELAY_MS}
              max={MAX_EDITOR_AUTO_SAVE_DELAY_MS}
              step={250}
              aria-label={translate(
                'auto.components.settings.GeneralEditorSettingsSection.d6cf227ca0',
                'Auto Save Delay'
              )}
              value={autoSaveDelayDraft}
              onChange={(e) => updateAutoSaveDelayDraft(e.target.value)}
              onBlur={commitAutoSaveDelay}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  commitAutoSaveDelay()
                }
              }}
              className="number-input-clean w-28 text-right tabular-nums"
            />
            <span className="text-xs text-muted-foreground">
              {translate('auto.components.settings.GeneralEditorSettingsSection.a5db1d3975', 'ms')}
            </span>
          </div>
        </SearchableSetting>

        <div id={GENERAL_SETTING_ANCHORS.fontFamily} className="scroll-mt-6">
          <EditorFontFamilySetting
            settings={settings}
            updateSettings={updateSettings}
            fontSuggestions={fontSuggestions}
            onRequestFontSuggestions={onRequestFontSuggestions}
          />
        </div>

        <EditorWordWrapRow settings={settings} updateSettings={updateSettings} />

        <InlineGitBlameRow settings={settings} updateSettings={updateSettings} />

        <EditorMinimapEnabledRow settings={settings} updateSettings={updateSettings} />
      </SettingsGroup>

      <SettingsGroup title={translate('settings.general.editor.diffsTitle', 'Diffs')}>
        <DiffDefaultViewRow settings={settings} updateSettings={updateSettings} />

        <DiffShowWhitespaceRow settings={settings} updateSettings={updateSettings} />

        <CollapseUnchangedRegionsRow settings={settings} updateSettings={updateSettings} />

        <DiffWordWrapRow settings={settings} updateSettings={updateSettings} />

        <DiffFileTreeRow settings={settings} updateSettings={updateSettings} />
      </SettingsGroup>

      <SettingsGroup title={translate('settings.general.editor.markdownTitle', 'Markdown')}>
        <MarkdownDefaultViewSetting settings={settings} />

        <RichMarkdownSpellcheckRow settings={settings} updateSettings={updateSettings} />

        <MarkdownReviewToolsEnabledRow settings={settings} updateSettings={updateSettings} />
      </SettingsGroup>
    </div>
  )
}
