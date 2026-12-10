import { ImageChip } from '@/components/chat/composer/ImageChip'
import { useLocalImageSrc } from '@/components/editor/useLocalImageSrc'
import type { NativeChatComposerImageAttachment } from '@/components/native-chat/native-chat-composer-image-attachment'
import { translate } from '@/i18n/i18n'
import { chatImageAccess } from '@/lib/local-file-access'
import { basename } from '@/lib/path'

function AnnotationImageItem({
  image,
  onRemove
}: {
  image: NativeChatComposerImageAttachment
  onRemove: (id: string) => void
}): React.JSX.Element {
  const localSrc = useLocalImageSrc(
    !image.pending && !image.previewUrl ? image.path : undefined,
    image.path,
    image.connectionId,
    undefined,
    chatImageAccess()
  )
  const preview = image.previewUrl ?? localSrc
  const name = image.pending
    ? (image.pendingName ??
      translate('components.native-chat.composer.imageSaving', 'Saving pasted image…'))
    : (image.unavailableName ?? basename(image.path))
  return (
    <ImageChip
      name={name}
      {...(preview ? { preview } : {})}
      pending={image.pending === true}
      onRemove={() => onRemove(image.id)}
    />
  )
}

export function BrowserAnnotationImageStrip({
  images,
  onRemove
}: {
  images: NativeChatComposerImageAttachment[]
  onRemove: (id: string) => void
}): React.JSX.Element | null {
  if (images.length === 0) {
    return null
  }
  return (
    <div className="mt-2 flex flex-wrap gap-2 pt-1.5 pr-1.5">
      {images.map((image) => (
        <AnnotationImageItem key={image.id} image={image} onRemove={onRemove} />
      ))}
    </div>
  )
}
