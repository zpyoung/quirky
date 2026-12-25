import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  followHost,
  listResourceViews,
  resourceViewRows,
  type ResourceViewRow
} from '../../../src/shared/plugins/resource-view-client'
import {
  describeViewEntry,
  describeViewTrouble
} from '../../../src/shared/plugins/resource-view-wording'
import { MobileDictationStatusAnnouncement } from '../dictation/MobileDictationStatusAnnouncement'
import { useMobileDictationSpeech } from '../dictation/use-mobile-dictation-announcements'
import { useAppActive } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { MobileResourceView } from './MobileResourceView'
import { mobileResourceViewPort } from './mobile-resource-view-port'
import { resourceViewStyles as styles } from './resource-view-styles'

const keyOf = ({ entry, proposal }: ResourceViewRow) => `${entry.viewId}:${proposal}`

/** The views that agents proposed or the owner saved for one workspace's project. */
export function MobileSavedViewsPage({
  client,
  connState,
  workspace,
  onClose
}: {
  client: RpcClient | null
  connState: ConnectionState
  /** The worktree or folder workspace on `client`'s host. */
  workspace: string
  onClose: () => void
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const { say, liveText } = useMobileDictationSpeech()
  const active = useAppActive() && connState === 'connected'
  const port = useMemo(() => client && mobileResourceViewPort(client), [client])
  const [refreshes, setRefreshes] = useState(0)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof listResourceViews>> | null>(null)
  useEffect(() => {
    if (port && active) {
      return followHost(() => listResourceViews(port, { workspace }), setAnswer)
    }
    // What was withdrawn meanwhile can't be told from here.
    setAnswer(null)
  }, [port, active, workspace, refreshes])

  const rows = answer && !('status' in answer) ? resourceViewRows(answer.views) : []
  const open = rows.find((row) => keyOf(row) === openKey)
  const leave = useCallback(
    (text: string | null) => {
      setOpenKey(null)
      setOutcome(text)
      setRefreshes((count) => count + 1)
      if (text) {
        say(text)
      }
    },
    [say]
  )
  const scroller = useRef<ScrollView>(null)
  const showEnd = useCallback(() => scroller.current?.scrollToEnd({ animated: true }), [])
  const back = openKey ? () => leave(null) : onClose
  const notice =
    answer === null
      ? t('components.pluginTab.resourceView.loadingList', 'Loading views…')
      : 'status' in answer
        ? describeViewTrouble(answer, t)
        : rows.length === 0
          ? t(
              'components.pluginTab.resourceView.empty',
              'No views yet. An agent with a plugin that offers them can propose one in its chat.'
            )
          : null

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={back}>
      <SafeAreaView style={styles.page}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.back', 'Back')}
            onPress={back}
            style={styles.back}
          >
            <ChevronLeft size={22} color={styles.icon.color} />
          </Pressable>
          <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
            {open?.entry.title || t('components.pluginTab.resourceView.title', 'Saved views')}
          </Text>
        </View>
        <ScrollView ref={scroller} contentContainerStyle={styles.content}>
          {open && port ? (
            <MobileResourceView
              key={openKey}
              port={port}
              row={open}
              workspace={workspace}
              active={active}
              onSettled={leave}
              showEnd={showEnd}
              say={say}
            />
          ) : (
            <>
              {outcome ? <Text style={styles.text}>{outcome}</Text> : null}
              {notice ? <Text style={styles.secondary}>{notice}</Text> : null}
              {rows.map((row) => (
                <Pressable
                  key={keyOf(row)}
                  accessibilityRole="button"
                  onPress={() => {
                    setOutcome(null)
                    setOpenKey(keyOf(row))
                  }}
                  style={({ pressed }) => [styles.entry, pressed && styles.pressed]}
                >
                  <View style={styles.entryText}>
                    <Text style={styles.text}>{row.entry.title}</Text>
                    <Text style={styles.secondary}>{describeViewEntry(row, t)}</Text>
                  </View>
                  <ChevronRight size={18} color={styles.icon.color} />
                </Pressable>
              ))}
            </>
          )}
        </ScrollView>
        <MobileDictationStatusAnnouncement liveText={liveText} />
      </SafeAreaView>
    </Modal>
  )
}
