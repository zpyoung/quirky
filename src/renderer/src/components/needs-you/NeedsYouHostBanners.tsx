import { CircleHelp, WifiOff } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { NeedsYouHostBanner } from '@/store/slices/needs-you/needs-you-view'
import { formatElapsedAgo } from './needs-you-time'

function bannerCopy(
  banner: NeedsYouHostBanner,
  now: number
): { title: string; detail: string; Icon: typeof WifiOff } {
  const host = banner.host.label
  if (banner.kind === 'no-contact') {
    return {
      Icon: WifiOff,
      title:
        banner.lastContactAt === null
          ? translate('components.needsYou.banner.noContact', 'No contact with {{host}}', { host })
          : translate(
              'components.needsYou.banner.noContactAt',
              'No contact with {{host}}. Last contact {{ago}}.',
              { host, ago: formatElapsedAgo(now - banner.lastContactAt) }
            ),
      detail: translate(
        'components.needsYou.banner.noContactDetail',
        'Its items show again when it reconnects. Work on it may still be running.'
      )
    }
  }
  return {
    Icon: CircleHelp,
    title:
      banner.version === null
        ? translate(
            'components.needsYou.banner.olderUnknown',
            '{{host}} runs an older Quirky. Only its pending asks show here.',
            { host }
          )
        : translate(
            'components.needsYou.banner.older',
            '{{host}} runs Quirky {{version}}. Only its pending asks show here.',
            { host, version: banner.version }
          ),
    detail: translate(
      'components.needsYou.banner.olderDetail',
      'Update it to see permissions, decisions and updates.'
    )
  }
}

/**
 * One warning per host this window can't read in full: a host without contact is hidden and
 * uncounted, and a host on an older Quirky shows only its pending asks.
 */
export function NeedsYouHostBanners({
  banners,
  now
}: {
  banners: readonly NeedsYouHostBanner[]
  now: number
}): React.JSX.Element | null {
  if (banners.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-2 px-3 pt-2">
      {banners.map((banner) => {
        const { title, detail, Icon } = bannerCopy(banner, now)
        return (
          <div
            key={`${banner.kind}:${banner.host.hostKey}`}
            role="status"
            data-needs-you-banner={banner.kind}
            className="grid grid-cols-[16px_1fr] gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-2.5 py-2 text-xs text-foreground"
          >
            <Icon aria-hidden="true" className="mt-px size-4 text-status-warning-foreground" />
            <div className="min-w-0">
              <p className="font-semibold [overflow-wrap:anywhere]">{title}</p>
              <p className="text-muted-foreground">{detail}</p>
            </div>
          </div>
        )
      })}
    </div>
  )
}
