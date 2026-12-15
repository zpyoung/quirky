import { Badge } from '@/components/ui/badge'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { translate } from '@/i18n/i18n'
import type { InboxItem } from '../../../../shared/avatar/avatar-types'
import {
  avatarFloorBadgeText,
  avatarItemKindLabel,
  avatarItemTitle,
  useAvatarHostName,
  useAvatarItemSourceName
} from './blocks/avatar-item-labels'
import { AvatarItemAnswerControls } from './blocks/AvatarItemAnswerControls'

function DetailRequestFrame({
  testId,
  children
}: {
  testId: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section
      data-testid={testId}
      className="flex flex-col gap-2 rounded-lg border border-border/50 p-3 text-sm"
    >
      {children}
    </section>
  )
}

function DetailFloorNotice({
  testId,
  badge,
  note
}: {
  testId: string
  badge: string
  note: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <Badge variant="secondary" data-testid={testId} className="self-start">
        {badge}
      </Badge>
      <p className="text-muted-foreground">{note}</p>
    </div>
  )
}

/**
 * One item the avatar passed to you, in a sheet: why it always comes to you, the requester's
 * words verbatim, the avatar's summary under them, and the choices.
 */
export function AvatarFloorItemSheet({
  item,
  onClose
}: {
  item: InboxItem
  onClose: () => void
}): React.JSX.Element {
  const host = useAvatarHostName(item.hostId)
  const sourceName = useAvatarItemSourceName(item.source)
  const source =
    host === null
      ? sourceName
      : translate('components.avatar.floor.fromHost', '{{source}} · on {{host}}', {
          source: sourceName,
          host
        })
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <SheetContent side="right" data-testid="avatar-floor-item-sheet">
        <SheetHeader>
          <SheetTitle className="[overflow-wrap:anywhere]">{avatarItemTitle(item)}</SheetTitle>
          <SheetDescription data-testid="avatar-floor-meta">
            {translate('components.avatar.floor.meta', '{{kind}} · {{source}} · asked {{time}}', {
              kind: avatarItemKindLabel(item.kind),
              source,
              time: new Date(item.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit'
              })
            })}
          </SheetDescription>
        </SheetHeader>
        <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4">
          <DetailRequestFrame testId="avatar-floor-request">
            {item.floor !== null ? (
              <DetailFloorNotice
                testId="avatar-floor-badge"
                badge={avatarFloorBadgeText(item.floor)}
                note={translate(
                  'components.avatar.floor.note',
                  'The avatar can’t settle this, whatever the rules say.'
                )}
              />
            ) : null}
            <h3 className="font-semibold">
              {translate('components.avatar.floor.originalWords', 'What the requester wrote')}
            </h3>
            <blockquote
              data-testid="avatar-floor-original"
              className="border-l-2 border-border pl-3 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
            >
              {item.originalText}
            </blockquote>
            <h3 className="font-semibold">
              {translate('components.avatar.floor.summary', 'Avatar’s summary')}
            </h3>
            <p data-testid="avatar-floor-summary" className="text-muted-foreground">
              {item.summary ??
                translate('components.avatar.floor.noSummary', 'The avatar added no summary.')}
            </p>
          </DetailRequestFrame>
          <section className="flex flex-col gap-2 text-sm" data-testid="avatar-floor-choices">
            <h3 className="font-semibold">
              {translate('components.avatar.floor.yourAnswer', 'Your answer')}
            </h3>
            <AvatarItemAnswerControls item={item} />
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
