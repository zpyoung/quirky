// What taking one candidate back would do, as the host previewed it. Picking happens here;
// confirming and writing belong to the dialog, against this exact preview.

import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import type { PiCandidatePreviewFile } from '../../../../../shared/pi-candidate-checkpoint'
import {
  needsNotOwnedConsent,
  type ShownPreview
} from '../../../../../shared/pi-candidate-selection'

type Props = {
  preview: ShownPreview
  selected: ReadonlySet<string>
  includeNotOwned: boolean
  disabled: boolean
  onToggle: (path: string, checked: boolean) => void
  onIncludeNotOwned: (include: boolean) => void
}

const CHANGE_WORDS: Record<PiCandidatePreviewFile['change'], string> = {
  replace: 'Replace',
  create: 'Create',
  remove: 'Remove'
}

function FileRow({ file, props }: { file: PiCandidatePreviewFile; props: Props }) {
  const id = `candidate-file-${file.path}`
  return (
    <li className="flex items-start gap-2 py-1.5">
      <Checkbox
        id={id}
        checked={props.selected.has(file.path)}
        disabled={file.state === 'blocked' || props.disabled}
        onCheckedChange={(checked) => props.onToggle(file.path, checked === true)}
      />
      <div className="min-w-0 flex-1">
        <Label htmlFor={id} className="text-sm break-all">
          {file.path}
        </Label>
        <p className="text-xs text-muted-foreground">
          {translate(`components.chat.candidates.change.${file.change}`, CHANGE_WORDS[file.change])}{' '}
          ·{' '}
          {file.owner === 'pi'
            ? translate('components.chat.candidates.ownerPi', "Pi's edit")
            : translate('components.chat.candidates.ownerUnknown', 'Maker not provable')}
          {file.state === 'needs-consent'
            ? ` · ${translate('components.chat.candidates.needsConsent', 'needs your say-so')}`
            : ''}
        </p>
        {file.reason ? (
          <p className="text-xs text-status-warning-foreground">{file.reason}</p>
        ) : null}
      </div>
    </li>
  )
}

/** The previewed restore: losses and outstanding edits first, then the files to pick. */
export function CandidatePreviewSection(props: Props): React.JSX.Element {
  const { preview, selected, includeNotOwned } = props
  return (
    <div className="flex flex-col gap-2">
      {preview.losses.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.chat.candidates.losses',
            '{{count}} files would lose their current contents. A rescue copy of each is kept on the host first.',
            { count: preview.losses.length }
          )}
        </p>
      ) : null}
      {preview.outstanding.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.chat.candidates.outstanding',
            '{{count}} files changed by someone Quirky cannot name since this candidate.',
            { count: preview.outstanding.length }
          )}
        </p>
      ) : null}
      <ul
        className="divide-y divide-border"
        aria-label={translate(
          'components.chat.candidates.filesLabel',
          'Files this restore would touch'
        )}
      >
        {preview.files.map((file) => (
          <FileRow key={file.path} file={file} props={props} />
        ))}
      </ul>
      {needsNotOwnedConsent(preview, selected) ? (
        <div className="flex items-start gap-2">
          <Checkbox
            id="candidate-include-not-owned"
            checked={includeNotOwned}
            disabled={props.disabled}
            onCheckedChange={(checked) => props.onIncludeNotOwned(checked === true)}
          />
          <Label htmlFor="candidate-include-not-owned" className="text-xs">
            {translate(
              'components.chat.candidates.includeNotOwned',
              'Also restore files Quirky cannot prove Pi changed'
            )}
          </Label>
        </div>
      ) : null}
      {preview.diff ? (
        <div>
          <p className="text-xs font-medium">
            {translate('components.chat.candidates.diffTitle', 'What would change')}
            {preview.diffTruncated
              ? ` ${translate('components.chat.candidates.diffTruncated', '(shown partly)')}`
              : ''}
          </p>
          <pre
            className="code-background mt-1 max-h-64 overflow-auto scrollbar-sleek rounded-md p-2 text-xs whitespace-pre"
            tabIndex={0}
          >
            {preview.diff}
          </pre>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.chat.candidates.rescueNote',
          'Restoring changes files only. The chat does not move, and no spending is handed back.'
        )}
      </p>
    </div>
  )
}
