import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { SettingsRow } from './SettingsFormControls'
import { SearchableSetting } from './SearchableSetting'
import { translate } from '@/i18n/i18n'
import { clampNumber } from '@/lib/terminal-theme'

const MIN_TERMINAL_FONT_SIZE = 10
const MAX_TERMINAL_FONT_SIZE = 24

function clampFontSize(value: number): number {
  return clampNumber(value, MIN_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE)
}

export function TerminalFontSizeSetting({
  settings,
  updateSettings,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}): React.JSX.Element {
  const label = translate(
    'auto.components.settings.TerminalFontSizeSetting.a4a352b1e9',
    'Font Size'
  )
  const fontSize = settings.terminalFontSize
  // Why a draft: typing 16 passes through 1, which is out of range and would snap the field back.
  // null means untouched, so the field follows outside changes and keeps imported sizes like 13.5.
  const [draft, setDraft] = useState<string | null>(null)
  const commitDraft = (): void => {
    if (draft === null) {
      return
    }
    const value = Number.parseInt(draft, 10)
    const next = Number.isNaN(value) ? fontSize : clampFontSize(value)
    if (next !== fontSize) {
      updateSettings({ terminalFontSize: next })
    }
    setDraft(null)
  }
  return (
    <SearchableSetting
      title={label}
      description={translate(
        'auto.components.settings.TerminalFontSizeSetting.0f4c92e595',
        'Default terminal font size for new panes and live updates.'
      )}
      keywords={['terminal', 'typography', 'text size']}
      forceVisible={forceVisible}
    >
      {/* Why: helper text dropped per the copy audit — "Font Size" + px control
          is self-evident; the search index keeps the longer description. */}
      <SettingsRow
        label={label}
        control={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => {
                updateSettings({ terminalFontSize: clampFontSize(fontSize - 1) })
              }}
              disabled={fontSize <= MIN_TERMINAL_FONT_SIZE}
              aria-label={translate('settings.terminal.fontSize.decrease', 'Decrease font size')}
            >
              <Minus className="size-3" />
            </Button>
            {/* Why: native spin buttons overlap the value and duplicate the −/+ steppers. */}
            <Input
              type="number"
              min={MIN_TERMINAL_FONT_SIZE}
              max={MAX_TERMINAL_FONT_SIZE}
              aria-label={label}
              value={draft ?? fontSize}
              onChange={(e) => {
                setDraft(e.target.value)
                const value = Number.parseInt(e.target.value, 10)
                if (value === clampFontSize(value)) {
                  updateSettings({ terminalFontSize: value })
                }
              }}
              onBlur={commitDraft}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitDraft()
                }
              }}
              className="number-input-clean w-14 text-center tabular-nums"
            />
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => {
                updateSettings({ terminalFontSize: clampFontSize(fontSize + 1) })
              }}
              disabled={fontSize >= MAX_TERMINAL_FONT_SIZE}
              aria-label={translate('settings.terminal.fontSize.increase', 'Increase font size')}
            >
              <Plus className="size-3" />
            </Button>
            <span className="text-xs text-muted-foreground">
              {translate('auto.components.settings.TerminalFontSizeSetting.9b5252c85a', 'px')}
            </span>
          </div>
        }
      />
    </SearchableSetting>
  )
}
