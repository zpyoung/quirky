import { useEffect } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { useAccessibilityAnnouncer } from '../platform/accessibility-announcer'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { ResourceDetail, ResourcesHost } from './project-resources-reads'
import { projectResourcesStyles as styles } from './project-resources-styles'
import { factsLabel, problemLabel } from './resource-labels'
import { useResourceDetail } from './use-resource-detail'

export function MobileResourceDetail({
  host,
  id,
  onBack,
  onRevoked
}: {
  host: ResourcesHost
  id: string
  onBack: () => void
  onRevoked: () => void
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const { view, retry, moreUses, open } = useResourceDetail(host, id, onRevoked)
  return (
    <View style={styles.section} testID="project-resource-detail">
      <View style={styles.actions}>
        <NeedsYouButton
          label={t('projectResources.backToAll', 'All project resources')}
          onPress={onBack}
        />
      </View>
      {view.phase === 'ready' ? (
        <Detail detail={view.detail} busy={view.reading} onOpen={open} onMoreUses={moreUses} />
      ) : null}
      {view.phase === 'reading' ? (
        <ActivityIndicator accessibilityLabel={t('projectResources.loading', 'Loading…')} />
      ) : null}
      {view.phase === 'gone' ? (
        <Text accessibilityRole="alert" style={styles.meta}>
          {t(
            'projectResources.gone',
            "This resource was removed or isn't shared with this phone any more."
          )}
        </Text>
      ) : null}
      {view.phase === 'failed' || (view.phase === 'ready' && view.failed) ? (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {t('projectResources.failed', "Couldn't read this from the host.")}
          </Text>
          <NeedsYouButton label={t('projectResources.retry', 'Try again')} onPress={retry} />
        </>
      ) : null}
    </View>
  )
}

function Detail({
  detail,
  busy,
  onOpen,
  onMoreUses
}: {
  detail: ResourceDetail
  busy: boolean
  onOpen: () => void
  onMoreUses: () => void
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const { title, url, text, note, uses, useCount, nextCursor, opens } = detail
  const problem = problemLabel(detail, t)
  const announce = useAccessibilityAnnouncer()
  useEffect(() => {
    void announce(title)
  }, [announce, title])
  return (
    <>
      <View style={styles.group}>
        <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.heading}>
          {title}
        </Text>
        <Text style={styles.meta}>{factsLabel(detail, t, locale)}</Text>
        {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      </View>
      {url ? (
        <View style={styles.group}>
          <Text style={styles.meta} selectable>
            {url}
          </Text>
          <NeedsYouButton
            label={t('projectResources.open', 'Open in browser')}
            disabled={busy}
            onPress={onOpen}
          />
        </View>
      ) : null}
      {opens === 'desktop' ? (
        <Text style={styles.meta}>
          {t(
            'projectResources.openOnDesktop',
            'Open this in Quirky on the computer that has the project.'
          )}
        </Text>
      ) : null}
      {text ? (
        <Text style={styles.text} selectable>
          {text}
        </Text>
      ) : null}
      {note ? <SharedNote note={note} /> : null}
      {useCount > 0 ? (
        <View style={styles.group}>
          <Text accessibilityRole="header" style={styles.heading}>
            {t('projectResources.usedIn', 'Used in')}
          </Text>
          {uses.map(({ kind, name, purpose }, index) => (
            <View key={`${kind}:${name}:${index}`} accessible>
              <Text style={styles.text}>{name}</Text>
              {purpose ? <Text style={styles.meta}>{purpose}</Text> : null}
            </View>
          ))}
          {nextCursor ? (
            <NeedsYouButton
              label={t('projectResources.more', 'Load more')}
              disabled={busy}
              onPress={onMoreUses}
            />
          ) : null}
        </View>
      ) : null}
    </>
  )
}

function SharedNote({ note }: { note: NonNullable<ResourceDetail['note']> }) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const lines = [
    [t('projectResources.note.description', 'Shared note'), note.description],
    [t('projectResources.note.assumption', 'Assumes'), note.assumption],
    [t('projectResources.note.version', 'Describes version'), note.sourceRevision]
  ]
  return (
    <View style={styles.group}>
      {lines.map(([label, text]) =>
        text ? (
          <View key={label}>
            <Text style={styles.meta}>{label}</Text>
            <Text style={styles.text} selectable>
              {text}
            </Text>
          </View>
        ) : null
      )}
    </View>
  )
}
