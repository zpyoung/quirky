import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { describeDropSkipReason } from '@/lib/drop-skip-reason-copy'

export function reportTerminalDropUploadSkipsAndFailures(
  skipped: { reason: string }[],
  failed: { reason: string }[]
): void {
  if (skipped.length > 0) {
    // Why: symlink rejection is policy, not an error; mixed reasons stay generic.
    const allSymlinks = skipped.every((item) => item.reason === 'symlink')
    const noun = skipped.length === 1 ? 'item' : 'items'
    const commonReason = sharedReason(skipped)
    toast.message(
      allSymlinks
        ? translate(
            'auto.components.terminal.pane.terminal.drop.handler.53f015fd85',
            'Skipped {{value0}} symlink{{value1}}.',
            { value0: skipped.length, value1: skipped.length === 1 ? '' : 's' }
          )
        : translate(
            'auto.components.terminal.pane.terminal.drop.handler.b4cf68e889',
            'Skipped {{value0}} {{value1}}.',
            { value0: skipped.length, value1: noun }
          ),
      {
        description:
          commonReason && commonReason !== 'symlink'
            ? describeDropSkipReason(commonReason)
            : undefined
      }
    )
  }
  if (failed.length > 0) {
    const noun = failed.length === 1 ? 'file' : 'files'
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.drop.handler.1e072f611e',
        'Failed to upload {{value0}} {{value1}}.',
        { value0: failed.length, value1: noun }
      )
    )
  }
}

function sharedReason(items: { reason: string }[]): string | undefined {
  const first = items[0]?.reason
  return first !== undefined && items.every((item) => item.reason === first) ? first : undefined
}

export function reportUnpastedTerminalDropUploads(
  paths: readonly string[],
  paneStillOpen: boolean
): void {
  const pathList = paths.join('\n')
  const toastId = toast.message(
    translate(
      'terminal.fileDrop.uploadedWithoutPaste',
      "Upload finished, but the paths couldn't be pasted into the terminal."
    ),
    {
      description: pathList,
      // large drops list up to 256 paths; keep the close button on screen
      classNames: { description: 'max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words' },
      // parked or reconnected panes may be revisited later; a closed pane was likely closed on purpose
      duration: paneStillOpen ? Infinity : undefined,
      action: {
        label: translate('terminal.fileDrop.copyUploadedPaths', 'Copy paths'),
        onClick: (event) => {
          // keep the paths visible until the copy succeeds
          event.preventDefault()
          window.api.ui.writeClipboardText(pathList).then(
            () => toast.dismiss(toastId),
            () =>
              toast.error(
                translate(
                  'terminal.fileDrop.copyUploadedPathsFailed',
                  'Could not copy uploaded paths.'
                )
              )
          )
        }
      }
    }
  )
}
