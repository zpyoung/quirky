import { useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { MobileSearchField } from '../components/MobileSearchField'
import { MobileHostToolControl } from '../host-screen/MobileHostToolControl'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { MobileResourceDetail } from './MobileResourceDetail'
import type { ResourceSummaries, ResourceSummary } from './project-resources-reads'
import { projectResourcesStyles as styles } from './project-resources-styles'
import { factsLabel, problemLabel } from './resource-labels'
import { useProjectResources } from './use-project-resources'

export type ProjectResourcesProps = {
  /** The client of the host that has the workspace. */
  client: RpcClient | null
  connState: ConnectionState
  /** A worktree or a folder workspace. */
  workspace: string
  /** The paired host whose plugin list shows this project, or null when another host has it. */
  pluginsHostId: string | null
}

/** Another host or workspace starts over, so nothing shown, opened or typed for the last one stays. */
export function MobileProjectResources(props: ProjectResourcesProps) {
  const { client, workspace } = props
  const [owner, setOwner] = useState({ client, workspace, key: 0 })
  if (owner.client !== client || owner.workspace !== workspace) {
    setOwner({ client, workspace, key: owner.key + 1 })
  }
  return <Section key={owner.key} {...props} />
}

/** Read-only. Everything that changes a project stays on the computer that has it. */
function Section({ client, connState, workspace, pluginsHostId }: ProjectResourcesProps) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const { view, query, setQuery, refresh, more, revoke } = useProjectResources({
    client,
    connState,
    workspace
  })
  const [chosen, setChosen] = useState<string | null>(null)
  // A search that the host can't answer stays there to be changed.
  const isSearching = query !== '' && (view.phase === 'failed' || view.phase === 'rereading')
  if (view.phase === 'hidden' || view.phase === 'absent') {
    return null
  }
  if (view.phase === 'ready' && chosen && client) {
    return (
      <MobileResourceDetail
        key={chosen}
        host={{ client, workspace }}
        id={chosen}
        onBack={() => {
          setChosen(null)
          refresh()
        }}
        onRevoked={revoke}
      />
    )
  }
  return (
    <View style={styles.section} testID="project-resources">
      <Text accessibilityRole="header" style={styles.heading}>
        {t('projectResources.title', 'Project resources')}
      </Text>
      {view.phase === 'ready' ? <Home page={view.page} /> : null}
      {view.phase === 'ready' || isSearching ? (
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('projectResources.search', 'Search project resources')}
          clearAccessibilityLabel={t('projectResources.clearSearch', 'Clear search')}
        />
      ) : null}
      {view.phase === 'ready' ? (
        <>
          <Rows page={view.page} searched={query.trim() !== ''} onChoose={setChosen} />
          {view.pageFailed ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {t('projectResources.failed', "Couldn't read this from the host.")}
            </Text>
          ) : null}
          <View style={styles.actions}>
            {view.page.nextCursor ? (
              <NeedsYouButton
                label={t('projectResources.more', 'Load more')}
                disabled={view.reading}
                onPress={() => void more()}
              />
            ) : null}
            <NeedsYouButton
              label={t('projectResources.refresh', 'Refresh')}
              disabled={view.reading}
              onPress={refresh}
            />
            {pluginsHostId ? <MobileHostToolControl hostId={pluginsHostId} tool="plugins" /> : null}
          </View>
          <Text style={styles.meta}>
            {t(
              'projectResources.readOnly',
              'You can search, read and open links here. To save, edit, start work or open files, use Quirky on the computer that has this project.'
            )}
          </Text>
        </>
      ) : null}
      {view.phase === 'rereading' ? (
        <ActivityIndicator accessibilityLabel={t('projectResources.loading', 'Loading…')} />
      ) : null}
      {view.phase === 'unknown' ? (
        <Text accessibilityRole="alert" style={styles.meta}>
          {t(
            'projectResources.offline',
            "What this project holds is unknown until this phone is connected to the project's host."
          )}
        </Text>
      ) : null}
      {view.phase === 'revoked' ? (
        <Text accessibilityRole="alert" style={styles.meta}>
          {t(
            'projectResources.revoked',
            "This project's resources aren't shared with this phone any more."
          )}
        </Text>
      ) : null}
      {view.phase === 'failed' ? (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {t('projectResources.failed', "Couldn't read this from the host.")}
          </Text>
          <NeedsYouButton label={t('projectResources.retry', 'Try again')} onPress={refresh} />
        </>
      ) : null}
    </View>
  )
}

function Home({ page: { project, note } }: { page: ResourceSummaries }) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const lines = [
    [t('projectResources.lastOutcome', 'Last outcome'), note?.lastOutcome],
    [t('projectResources.nextStep', 'Next step'), note?.nextStep]
  ]
  return (
    <View style={styles.group}>
      <Text style={styles.meta}>{project}</Text>
      {lines.map(([label, text]) =>
        label && text ? (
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

function Rows({
  page: { items, total },
  searched,
  onChoose
}: {
  page: ResourceSummaries
  searched: boolean
  onChoose: (id: string) => void
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  if (items.length === 0) {
    return (
      <Text accessibilityLiveRegion="polite" style={styles.meta}>
        {searched
          ? t('projectResources.noMatches', 'Nothing here matches.')
          : t('projectResources.empty', 'Nothing saved yet.')}
      </Text>
    )
  }
  return (
    <>
      <Text accessibilityLiveRegion="polite" style={styles.meta}>
        {t('projectResources.shown', '{{shown}} of {{total}} shown', {
          shown: items.length,
          total
        })}
      </Text>
      <View style={styles.rows}>
        {items.map((resource, index) => (
          <Row
            key={resource.id}
            resource={resource}
            isFirst={index === 0}
            onPress={() => onChoose(resource.id)}
          />
        ))}
      </View>
    </>
  )
}

function Row({
  resource,
  isFirst,
  onPress
}: {
  resource: ResourceSummary
  isFirst: boolean
  onPress: () => void
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const { title, excerpt, uses, useCount } = resource
  const problem = problemLabel(resource, t)
  const names = uses.map(({ name }) => name).join(', ')
  const others = useCount - uses.length
  const usedIn =
    useCount === 0
      ? null
      : others > 0
        ? t('projectResources.usedInMore', 'Used in {{names}} and {{count}} more', {
            names,
            count: others
          })
        : t('projectResources.usedInNames', 'Used in {{names}}', { names })
  return (
    <Pressable
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.row,
        !isFirst && styles.rowDivided,
        pressed && styles.rowPressed
      ]}
      onPress={onPress}
    >
      <Text style={styles.text}>{title}</Text>
      <Text style={styles.meta}>{factsLabel(resource, t, locale)}</Text>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {excerpt ? (
        <Text style={styles.meta} numberOfLines={3}>
          {excerpt}
        </Text>
      ) : null}
      {usedIn ? <Text style={styles.meta}>{usedIn}</Text> : null}
    </Pressable>
  )
}
