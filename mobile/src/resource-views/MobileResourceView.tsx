import { useEffect, useMemo, useState } from 'react'
import { Text, View } from 'react-native'
import { composeResourceView } from '../../../src/packages/plugin-sdk/resource-view-composition'
import {
  changeResourceView,
  decideResourceView,
  followHost,
  openResourceView,
  type ResourceViewPort,
  type ResourceViewRow
} from '../../../src/shared/plugins/resource-view-client'
import type { OpenedResourceView } from '../../../src/shared/plugins/resource-view-review'
import {
  describeViewDecision,
  describeViewSources,
  describeViewStatus,
  describeViewTrouble,
  resourceViewWords
} from '../../../src/shared/plugins/resource-view-wording'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { ResourceViewNodes } from './ResourceViewNodes'
import { resourceViewStyles as styles } from './resource-view-styles'

/** One view with what it reads, and what the owner can do with it. */
export function MobileResourceView({
  port,
  row: { entry, proposal },
  workspace,
  active,
  onSettled,
  showEnd,
  say
}: {
  port: ResourceViewPort
  row: ResourceViewRow
  workspace: string
  active: boolean
  /** Called with what happened once this view isn't the one to look at any more. */
  onSettled: (outcome: string) => void
  /** Scrolls to the last buttons, where a question can open below the screen. */
  showEnd: () => void
  say: (text: string) => void
}) {
  const t = useMobileTranslation()
  const { viewId, revision, earlier } = entry
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof openResourceView>> | null>(null)
  const [refreshes, setRefreshes] = useState(0)
  const [isBusy, setIsBusy] = useState(false)
  const [isRemoving, setIsRemoving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    if (active) {
      return followHost(
        () => openResourceView(port, { workspace }, { viewId, proposal }),
        setAnswer
      )
    }
    setAnswer(null)
  }, [port, workspace, viewId, proposal, active, revision, refreshes])

  const settle = async (
    asked: ReturnType<typeof decideResourceView> | ReturnType<typeof changeResourceView>
  ) => {
    setIsBusy(true)
    const settled = await asked
    const outcome = describeViewDecision(settled, t)
    if (settled.status === 'refused' || settled.status === 'trouble') {
      setIsBusy(false)
      setFailure(outcome)
      setRefreshes((count) => count + 1)
      say(outcome)
    } else {
      onSettled(outcome)
    }
  }
  const change = (restore?: number) => {
    if (revision !== null) {
      const target = { viewId, revision, ...(restore === undefined ? {} : { restore }) }
      void settle(changeResourceView(port, { workspace }, target))
    }
  }

  const review = answer?.status === 'open' ? answer.review : null
  const notice =
    answer === null
      ? t('components.pluginTab.resourceView.loading', 'Opening the view…')
      : answer.status === 'open'
        ? describeViewStatus(answer, t)
        : describeViewTrouble(answer, t)
  return (
    <>
      {failure ? <Text style={styles.text}>{failure}</Text> : null}
      <Text style={styles.secondary}>{notice}</Text>
      {answer?.status === 'open' ? <OpenView view={answer} /> : null}
      {review ? (
        <View style={styles.group}>
          <Text style={styles.secondary}>
            {review.canSave
              ? t(
                  'components.pluginTab.resourceView.review.explain',
                  'Saving keeps this layout and the names of what it reads for the project. It keeps none of the data and gives no new access.'
                )
              : t(
                  'components.pluginTab.resourceView.review.cannotSave',
                  'It can’t be saved while something that it reads isn’t permitted.'
                )}
          </Text>
          <NeedsYouButton
            label={t('components.pluginTab.resourceView.review.save', 'Save view')}
            tone="primary"
            disabled={isBusy || !review.canSave}
            onPress={() => {
              const { token } = review
              const decision = { viewId, token, decision: 'save' as const }
              void settle(decideResourceView(port, { workspace }, decision))
            }}
          />
          <NeedsYouButton
            label={t('components.pluginTab.resourceView.review.decline', 'Decline')}
            disabled={isBusy}
            onPress={() => {
              const { token } = review
              const decision = { viewId, token, decision: 'decline' as const }
              void settle(decideResourceView(port, { workspace }, decision))
            }}
          />
        </View>
      ) : null}
      {proposal ? null : (
        <View style={styles.group}>
          {earlier.map((version) => (
            <NeedsYouButton
              key={version.revision}
              label={t(
                'components.pluginTab.resourceView.restoreVersion',
                'Bring back version {{revision}}',
                { revision: version.revision }
              )}
              disabled={isBusy}
              onPress={() => change(version.revision)}
            />
          ))}
          {isRemoving ? (
            <>
              <Text accessibilityRole="alert" style={styles.text} onLayout={showEnd}>
                {t(
                  'components.pluginTab.resourceView.removeExplain',
                  'Remove this view and its earlier versions? Its runs, chat and plugins stay as they are.'
                )}
              </Text>
              <NeedsYouButton
                label={t('components.pluginTab.resourceView.keep', 'Keep it')}
                disabled={isBusy}
                onPress={() => setIsRemoving(false)}
              />
            </>
          ) : null}
          <NeedsYouButton
            label={t('components.pluginTab.resourceView.remove', 'Remove view')}
            tone={isRemoving ? 'destructive' : 'default'}
            disabled={isBusy}
            onPress={() => (isRemoving ? change() : setIsRemoving(true))}
          />
        </View>
      )}
    </>
  )
}

function OpenView({ view }: { view: OpenedResourceView }) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const { root } = useMemo(
    () =>
      composeResourceView(view, {
        locale,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        words: resourceViewWords(t)
      }),
    [view, locale, t]
  )
  const rows = describeViewSources(view, (at) => new Date(at).toLocaleTimeString(locale), t)
  return (
    <>
      {view.isSample ? (
        <Text style={styles.warning}>
          {t('components.pluginTab.resourceView.sample', 'Sample, not real data')}
        </Text>
      ) : null}
      <ResourceViewNodes node={root} />
      <View style={styles.group}>
        <Text accessibilityRole="header" style={styles.text}>
          {t('components.pluginTab.resourceView.sources', 'What it reads')}
        </Text>
        {rows.map(({ id, name, fields, readAt, notice }) => (
          <View key={id}>
            <Text style={styles.secondary}>{name}</Text>
            <Text style={styles.secondary}>{[fields, readAt].filter(Boolean).join(' · ')}</Text>
            {notice ? <Text style={styles.warning}>{notice}</Text> : null}
          </View>
        ))}
      </View>
    </>
  )
}
