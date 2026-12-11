import { useContext, useMemo } from 'react'
import { AlertCircle, Image as ImageIcon, Loader2, RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { chatFileReferences } from '../../../../../shared/native-chat-file-attachments'
import { ChatMediaButton } from '../ChatMediaGallery'
import { attachmentPairingRevision } from '../chat-attachment-reader'
import { useChatMediaTrigger, type ChatMediaEntry } from '../chat-media-gallery-context'
import { ChatTurnEnvContext } from '../turn/chat-turn-env'
import type { ComposerImage } from './use-composer-attachments'

function ComposerImageChip({
  image,
  entry,
  onRemove
}: {
  image: ComposerImage
  entry: ChatMediaEntry
  onRemove: () => void
}): React.JSX.Element {
  const { gallery, trigger } = useChatMediaTrigger(entry)
  const name = entry.name
  const failed = image.uploadFailure
  const canPreview = gallery && !image.pending && !image.unavailableName && entry.file
  const visual = image.previewUrl ? (
    <img src={image.previewUrl} alt="" className="size-10 shrink-0 rounded-sm object-cover" />
  ) : null
  return (
    <div className="flex max-w-full items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-xs text-muted-foreground">
      {canPreview ? (
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="xs"
          className="h-auto min-w-0 max-w-56 justify-start px-0.5"
          aria-label={translate(
            'auto.components.chat.composer.ComposerAttachmentTray.de10995043',
            'Preview {{value0}}',
            { value0: name }
          )}
          title={name}
          onClick={(event) => gallery.open(event.currentTarget, entry)}
        >
          {visual ?? <ImageIcon aria-hidden />}
          <span className="truncate">{name}</span>
        </Button>
      ) : (
        <>
          {visual}
          {failed ? (
            <AlertCircle className="size-3 shrink-0 text-destructive" aria-hidden />
          ) : image.pending ? (
            image.uploadPercent === undefined ? (
              <Loader2
                className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
                aria-label={translate(
                  'auto.components.chat.composer.ComposerAttachmentTray.a7597c1ac5',
                  'Uploading {{value0}}',
                  { value0: name }
                )}
              />
            ) : (
              <span
                role="progressbar"
                aria-label={translate(
                  'auto.components.chat.composer.ComposerAttachmentTray.a7597c1ac5',
                  'Uploading {{value0}}',
                  { value0: name }
                )}
                aria-valuenow={image.uploadPercent}
                className="flex shrink-0 items-center gap-1 tabular-nums"
              >
                <svg
                  aria-hidden
                  className="size-3.5 -rotate-90 text-primary"
                  viewBox="0 0 16 16"
                  fill="none"
                >
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    stroke="currentColor"
                    strokeOpacity=".25"
                    strokeWidth="2"
                  />
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    stroke="currentColor"
                    strokeWidth="2"
                    pathLength="100"
                    strokeDasharray={`${image.uploadPercent} 100`}
                  />
                </svg>
                {image.uploadPercent}%
              </span>
            )
          ) : null}
          <span className="max-w-56 truncate" title={name}>
            {name}
          </span>
        </>
      )}
      {failed ? (
        <>
          <span role="alert" className="max-w-48 truncate text-destructive" title={failed.message}>
            {failed.message}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            onClick={failed.retry}
            aria-label={translate(
              'auto.components.chat.composer.ComposerAttachmentTray.f2fadeab03',
              'Retry {{value0}}',
              { value0: name }
            )}
            title={translate(
              'auto.components.chat.composer.ComposerAttachmentTray.8ac74f084c',
              'Retry upload'
            )}
          >
            <RotateCw />
          </Button>
        </>
      ) : null}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={translate('components.chat.composer.removeAttachment', 'Remove {{name}}', {
          name
        })}
        onClick={onRemove}
      >
        <X />
      </Button>
    </div>
  )
}

export function ComposerAttachmentTray({
  images,
  text,
  remove
}: {
  images: readonly ComposerImage[]
  text: string
  remove: (id: string) => void
}): React.JSX.Element | null {
  const env = useContext(ChatTurnEnvContext)
  const files = useMemo(() => chatFileReferences(text), [text])
  if (images.length === 0 && (!env || files.length === 0)) {
    return null
  }
  const host = env
    ? {
        target: env.target,
        sessionId: env.sessionId,
        worktreeId: env.worktreeId,
        workspaceRoot: env.workspaceRoot,
        pairingRevision: attachmentPairingRevision(env.target)
      }
    : null
  return (
    <div
      className="flex flex-wrap gap-1.5"
      aria-label={translate('components.chat.composer.attachments', 'Attachments')}
    >
      {images.map((image) => {
        const name =
          image.pendingName ??
          image.unavailableName ??
          (image.path.slice(image.path.lastIndexOf('/') + 1) || 'Saving image…')
        const entry = {
          name,
          image: true,
          draftImageId: image.id,
          ...(host && image.path && !image.connectionId
            ? { file: { ...host, path: image.path, name, image: true } }
            : {}),
          ...(image.previewUrl ? { resolveImage: async () => image.previewUrl ?? null } : {})
        }
        return (
          <ComposerImageChip
            key={image.id}
            image={image}
            entry={entry}
            onRemove={() => remove(image.id)}
          />
        )
      })}
      {host
        ? files.map(({ path, name, from }) => (
            <ChatMediaButton
              key={from}
              entry={{ name, image: false, file: { ...host, name, path, image: false } }}
            />
          ))
        : null}
    </div>
  )
}

export function ComposerUploadWait({ cancel }: { cancel: () => void }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
      <span role="status">
        {translate(
          'auto.components.chat.composer.ComposerAttachmentTray.621251ce75',
          'Waiting for attachments before sending…'
        )}
      </span>
      <button
        type="button"
        className="underline focus-visible:ring-2 focus-visible:ring-ring"
        onClick={cancel}
      >
        {translate(
          'auto.components.chat.composer.ComposerAttachmentTray.841419d135',
          'Cancel send'
        )}
      </button>
    </div>
  )
}
