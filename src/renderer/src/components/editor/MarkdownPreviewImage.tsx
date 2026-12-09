import { createContext, useContext } from 'react'
import type { ExtraProps } from 'react-markdown'
import { useLocalImageSrc, type LocalImageRuntimeContext } from './useLocalImageSrc'
import { documentResourceAccess } from '@/lib/local-file-access'

export type MarkdownPreviewImageContextValue = {
  imageContext: { filePath: string; runtimeContext?: LocalImageRuntimeContext | null }
}

export const MarkdownPreviewImageContext = createContext<MarkdownPreviewImageContextValue>({
  imageContext: { filePath: '' }
})

/** An `<img>` in rendered Markdown that resolves local paths against the document's owner. */
export function MarkdownPreviewImage({
  node: _node,
  src,
  alt,
  ...props
}: React.ComponentProps<'img'> & ExtraProps): React.JSX.Element {
  const { imageContext } = useContext(MarkdownPreviewImageContext)
  // Why: preview images come from document text, so main limits them to the document's roots.
  const resolvedSrc = useLocalImageSrc(
    src,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
  return <img {...props} src={resolvedSrc} alt={alt ?? ''} />
}
