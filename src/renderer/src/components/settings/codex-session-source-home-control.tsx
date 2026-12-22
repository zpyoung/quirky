import { useId, useState } from 'react'
import { Info } from 'lucide-react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { translate } from '@/i18n/i18n'

export type AgentSessionSourceHomeControl = {
  runtimeLabel: string
  value: string
  onSave: (value: string) => void
}

type UpdateSettings = (updates: Partial<GlobalSettings>) => void | Promise<void>

/**
 * Builds the Codex session-history source control for the host the Agents pane is showing.
 * History-only: it never touches auth/config.
 */
export function buildCodexSessionSourceHomeControl(
  settings: Pick<GlobalSettings, 'codexSessionSourceHome'>,
  updateSettings: UpdateSettings
): AgentSessionSourceHomeControl {
  const current = settings.codexSessionSourceHome
  return {
    runtimeLabel: '~/.codex',
    value: current?.host ?? '',
    onSave: (value: string) => {
      updateSettings({
        codexSessionSourceHome: { ...current, host: value.trim() || undefined }
      })
    }
  }
}

export function AgentSessionSourceHomeInput({
  runtimeLabel,
  value,
  onSave
}: AgentSessionSourceHomeControl): React.JSX.Element {
  const inputId = useId()
  const [draft, setDraft] = useState(value)

  const commit = (): void => {
    onSave(draft.trim())
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <label htmlFor={inputId}>
          {translate(
            'auto.components.settings.AgentsPane.codexSessionSource',
            'Codex home to import from'
          )}
        </label>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={translate(
                'auto.components.settings.AgentsPane.codexSessionSourceInfo',
                'About importing Codex history'
              )}
              className="grid size-4 place-items-center rounded text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <Info className="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} className="max-w-xs">
            {translate(
              'auto.components.settings.AgentsPane.codexSessionSourceTooltip',
              'Quirky runs Codex in an isolated home. Point this at your existing Codex home to import that session history. Empty uses ~/.codex.'
            )}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="flex items-center gap-2">
        <Input
          id={inputId}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commit()
              e.currentTarget.blur()
            }
            if (e.key === 'Escape') {
              setDraft(value)
              e.currentTarget.blur()
            }
          }}
          placeholder={runtimeLabel}
          spellCheck={false}
          className="h-7 flex-1 font-mono text-xs md:text-xs"
        />
        {value.trim() && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              onSave('')
              setDraft('')
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {translate('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
          </Button>
        )}
      </div>
    </div>
  )
}
