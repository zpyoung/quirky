import { useContext, useState } from 'react'
import { cn } from '@/lib/utils'
import { ExpandableMarkdownImage } from './MarkdownImageLightbox'
import {
  AttachmentFallbackLink,
  GitHubUserAttachmentImage,
  InsideMarkdownAnchorContext,
  isGitHubUserAttachmentUrl
} from './comment-markdown-github-attachment-media'
import type { CommentMarkdownLinkClickHandler } from './comment-markdown-element-renderers'

const IMAGE_CLASS = 'max-h-96 max-w-full rounded-md object-contain outline outline-1 outline-border'

export function DocumentCommentImage({
  src,
  alt,
  onLinkClick
}: {
  src: string | undefined
  alt: string | undefined
  onLinkClick?: CommentMarkdownLinkClickHandler
}): React.JSX.Element | null {
  const insideAnchor = useContext(InsideMarkdownAnchorContext)
  const [failedSrc, setFailedSrc] = useState<string>()
  if (isGitHubUserAttachmentUrl(src)) {
    return <GitHubUserAttachmentImage key={src} src={src} alt={alt} onLinkClick={onLinkClick} />
  }
  if (!src) {
    return alt ? <span>{alt}</span> : null
  }
  if (failedSrc === src) {
    return (
      <AttachmentFallbackLink href={src} onLinkClick={onLinkClick}>
        {alt?.trim() || src}
      </AttachmentFallbackLink>
    )
  }
  const onError = /^https?:\/\//i.test(src) ? () => setFailedSrc(src) : undefined
  if (insideAnchor || onLinkClick) {
    return (
      <img
        src={src}
        alt={alt ?? ''}
        className={cn('my-3', IMAGE_CLASS, !insideAnchor && onLinkClick && 'cursor-pointer')}
        onError={onError}
        onClick={
          insideAnchor || !onLinkClick
            ? undefined
            : (event) => {
                event.stopPropagation()
                onLinkClick(event, src)
              }
        }
      />
    )
  }
  return <ExpandableMarkdownImage src={src} alt={alt} className={IMAGE_CLASS} onError={onError} />
}
