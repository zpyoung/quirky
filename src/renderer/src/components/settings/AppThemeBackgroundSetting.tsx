import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { decodeAppThemeBackground } from '@/lib/app-theme-background'
import { SearchableSetting } from './SearchableSetting'

export function AppThemeBackgroundSetting(): React.JSX.Element | null {
  const api = window.api?.appThemeBackground
  const [hasImage, setHasImage] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'invalid-image' | 'update' | null>(null)

  useEffect(() => {
    if (!api) {
      return
    }
    let revision = 0
    const refresh = (): void => {
      const request = ++revision
      void api.hasImage().then(
        (available) => {
          if (request === revision) {
            setHasImage(available)
          }
        },
        () => {
          if (request === revision) {
            setHasImage(false)
          }
        }
      )
    }
    const unsubscribe = api.onChanged(refresh)
    refresh()
    return () => {
      revision++
      unsubscribe()
    }
  }, [api])

  if (!api) {
    return null
  }

  const updateImage = async (remove: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      if (remove) {
        await api.remove()
      } else {
        const choice = await api.choose()
        if (choice.status === 'invalid-image') {
          setError('invalid-image')
        } else if (choice.status === 'selected') {
          const decoded = await decodeAppThemeBackground(choice.image).then(
            () => true,
            () => false
          )
          await api.finishChoice(choice.id, decoded)
          if (!decoded) {
            setError('invalid-image')
          }
        }
      }
    } catch {
      setError('update')
    } finally {
      setBusy(false)
    }
  }

  const title = translate('settings.appThemeBackground.label', 'Background image')
  const description = translate(
    'settings.appThemeBackground.description',
    'Choose an image for terminals and chats. Lower Background Opacity to show it.'
  )
  return (
    <SearchableSetting
      id="app-theme-background"
      title={title}
      description={description}
      keywords={['background', 'wallpaper', 'image', 'opacity']}
      className="space-y-2"
    >
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{title}</h4>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || hasImage === null}
          onClick={() => void updateImage(false)}
        >
          {hasImage
            ? translate('settings.appThemeBackground.replace', 'Replace image…')
            : translate('settings.appThemeBackground.choose', 'Choose image…')}
        </Button>
        {hasImage && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void updateImage(true)}>
            {translate('settings.appThemeBackground.remove', 'Remove image')}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error === 'invalid-image'
            ? translate(
                'settings.appThemeBackground.invalidImage',
                'Choose a static PNG, JPEG, or WebP image (at least 640 × 360, up to 2 MB).'
              )
            : translate(
                'settings.appThemeBackground.error',
                'Could not update the background image.'
              )}
        </p>
      )}
    </SearchableSetting>
  )
}
