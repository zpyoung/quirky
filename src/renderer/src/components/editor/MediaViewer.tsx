import { useEffect, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import type { RuntimeFileReadArgs } from '@/runtime/runtime-file-client-types'
import { BinaryFileDefaultAppButton } from './BinaryFileDefaultAppButton'
import { mediaPlaybackPositionCache, setWithLRU } from '@/lib/scroll-cache'

export default function MediaViewer({
  src,
  mimeType,
  filePath,
  source,
  playbackCacheKey = null
}: {
  src: string
  mimeType: string
  filePath: string
  /** Where the bytes were read from; a remote file is downloaded before the default app opens it. */
  source?: RuntimeFileReadArgs
  playbackCacheKey?: string | null
}): React.JSX.Element {
  const mediaRef = useRef<HTMLMediaElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const media = mediaRef.current
    if (!media) {
      return
    }
    const restorePosition = (): void => {
      const saved = playbackCacheKey ? mediaPlaybackPositionCache.get(playbackCacheKey) : undefined
      if (saved !== undefined && Number.isFinite(media.duration)) {
        media.currentTime = Math.min(saved, media.duration)
      }
    }
    media.addEventListener('loadedmetadata', restorePosition, { once: true })
    // Strict Mode replays cleanup while retaining the DOM element.
    media.src = src
    return () => {
      media.removeEventListener('loadedmetadata', restorePosition)
      // Why: before metadata loads, currentTime is 0 and would clobber the saved position.
      if (playbackCacheKey && Number.isFinite(media.duration)) {
        if (media.ended) {
          mediaPlaybackPositionCache.delete(playbackCacheKey)
        } else {
          setWithLRU(mediaPlaybackPositionCache, playbackCacheKey, media.currentTime)
        }
      }
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
  }, [src, playbackCacheKey])

  const playerProps = {
    ref: (element: HTMLMediaElement | null): void => {
      mediaRef.current = element
    },
    src,
    controls: true,
    preload: 'metadata',
    'aria-label': filePath.split(/[/\\]/).pop() || filePath,
    onError: (): void => setFailed(true)
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-quirky-media-viewer>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {failed ? (
          <p className="text-sm text-muted-foreground" role="alert">
            {translate(
              'mediaPreview.unavailable',
              'Unable to play this media file. The file may be unavailable or use an unsupported codec.'
            )}
          </p>
        ) : mimeType.startsWith('audio/') ? (
          <audio {...playerProps} className="w-full max-w-lg" />
        ) : (
          <video {...playerProps} className="max-h-full max-w-full" />
        )}
      </div>
      {source && !isPairedWebClientWindow() && (
        <div className="flex items-center justify-end border-t px-3 py-2">
          <BinaryFileDefaultAppButton source={source} />
        </div>
      )}
    </div>
  )
}
