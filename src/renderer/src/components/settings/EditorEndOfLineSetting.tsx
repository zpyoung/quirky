import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  normalizeEditorEndOfLine,
  type EditorEndOfLine
} from '../../../../shared/editor-end-of-line'
import { translate } from '@/i18n/i18n'
import { Label } from '../ui/label'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSegmentedControl } from './SettingsFormControls'
import { translateSearchKeyword } from './settings-search-keywords'

export function getEndOfLineSearchEntry() {
  return {
    title: translate('settings.editorEndOfLine.title', 'End of line'),
    description: translate(
      'settings.editorEndOfLine.description',
      'Line ending for new files and files with no line breaks yet. Auto keeps LF. Files with line breaks keep theirs.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.editorEndOfLine.keywordLineEnding', 'line ending', {
        aliases: ['eol', 'lf', 'crlf', 'newline']
      })
    ]
  }
}

export function EditorEndOfLineSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const entry = getEndOfLineSearchEntry()
  return (
    <SearchableSetting {...entry} className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <Label>{entry.title}</Label>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>
      <SettingsSegmentedControl<EditorEndOfLine>
        ariaLabel={entry.title}
        value={normalizeEditorEndOfLine(settings.editorEndOfLine)}
        onChange={(editorEndOfLine) => updateSettings({ editorEndOfLine })}
        options={[
          { value: 'auto', label: translate('settings.editorEndOfLine.auto', 'Auto') },
          { value: 'lf', label: translate('settings.editorEndOfLine.lf', 'LF') },
          { value: 'crlf', label: translate('settings.editorEndOfLine.crlf', 'CRLF') }
        ]}
      />
    </SearchableSetting>
  )
}
