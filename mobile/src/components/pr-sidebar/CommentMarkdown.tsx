import type { GitHubAttachmentImageUrls } from '../../../../src/shared/github/attachment-images'
import { typography } from '../../theme/mobile-theme'
import { MobileMarkdown } from '../MobileMarkdown'

export function CommentMarkdown({
  content,
  variant = 'comment',
  attachmentImageUrls
}: {
  content: string
  variant?: 'document' | 'comment'
  attachmentImageUrls?: GitHubAttachmentImageUrls
}) {
  return (
    <MobileMarkdown
      content={content}
      attachmentImageUrls={attachmentImageUrls}
      textScale={(variant === 'document' ? typography.bodySize : 13) / 14}
    />
  )
}
