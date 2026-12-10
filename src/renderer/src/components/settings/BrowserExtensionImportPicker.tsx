import { translate } from '@/i18n/i18n'
import {
  MAX_BROWSER_EXTENSION_IMPORT_SELECTION,
  type BrowserExtensionImportCandidate
} from '../../../../shared/browser-extensions'
import { Checkbox } from '../ui/checkbox'
import { Label } from '../ui/label'

export function BrowserExtensionImportPicker({
  id,
  candidates,
  selected,
  disabled,
  onChange
}: {
  id: string
  candidates: BrowserExtensionImportCandidate[]
  selected: string[]
  disabled: boolean
  onChange: (ids: string[]) => void
}): React.JSX.Element {
  const selectedIds = new Set(selected)
  const atLimit = selected.length >= MAX_BROWSER_EXTENSION_IMPORT_SELECTION
  return (
    <fieldset className="grid gap-2" aria-describedby={`${id}-extensions-description`}>
      <legend className="text-sm font-medium">
        {translate('browser.dataImport.extensions', 'Chrome Web Store extensions')}
      </legend>
      <p id={`${id}-extensions-description`} className="text-xs text-muted-foreground">
        {translate(
          'browser.dataImport.extensionsDescription',
          'Choose extensions to reinstall. You’ll review each extension’s permissions before it is installed. Extension settings and data aren’t copied.'
        )}
      </p>
      {atLimit ? (
        <p role="status" className="text-xs text-muted-foreground">
          {translate(
            'browser.dataImport.extensionLimit',
            'Select up to {{count}} extensions at a time.',
            {
              count: MAX_BROWSER_EXTENSION_IMPORT_SELECTION
            }
          )}
        </p>
      ) : null}
      {candidates.map((candidate) => {
        const inputId = `${id}-extension-${candidate.id}`
        const checked = selectedIds.has(candidate.id)
        return (
          <div key={candidate.id} className="flex items-start gap-2">
            <Checkbox
              id={inputId}
              checked={checked}
              disabled={disabled || (atLimit && !checked)}
              onCheckedChange={(next) =>
                onChange(
                  next === true
                    ? [...selected, candidate.id]
                    : selected.filter((value) => value !== candidate.id)
                )
              }
            />
            <Label htmlFor={inputId} className="grid min-w-0 gap-1 break-words">
              <bdi>{candidate.name}</bdi>
              {candidate.name !== candidate.id ? (
                <span className="break-all font-mono text-xs text-muted-foreground">
                  {candidate.id}
                </span>
              ) : null}
            </Label>
          </div>
        )
      })}
    </fieldset>
  )
}
