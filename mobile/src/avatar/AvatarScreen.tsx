import { useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ListChecks } from 'lucide-react-native'
import { isStructuredAgentId } from '../../../src/shared/agent-session-provider-handle'
import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import { HostRouteNoticeBanner } from '../components/HostRouteNoticeBanner'
import { NeedsYouSections } from '../needs-you/NeedsYouSections'
import { needsYouSourceHref } from '../needs-you/needs-you-source-target'
import { useNeedsYou, type NeedsYouController } from '../needs-you/use-needs-you'
import { useSoftKeyboard } from '../platform/keyboard-occlusion'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { AvatarChat } from './AvatarChat'
import { AvatarFloorHolds, useFloorHoldQueue, type FloorHoldQueue } from './AvatarNeedsYouCards'
import { useAvatarFloorHolds } from './avatar-floor-holds'
import { mobileScreenContext, useLastMobileScreenVisit } from './avatar-screen-context'
import { useAvatar, type AvatarView } from './use-avatar'

const NO_ITEMS: readonly InboxItem[] = []

function isUnreachable(connState: ConnectionState): boolean {
  return connState === 'disconnected' || connState === 'reconnecting' || connState === 'auth-failed'
}

/**
 * The Avatar tab: the avatar's thread on its host, the same Needs you list as the Needs you tab
 * with the avatar's own floor holds above it, and a banner while the avatar isn't running or its
 * host can't be reached (things then arrive directly).
 */
export function AvatarScreen({
  hostId,
  client,
  connState,
  hostCapabilities,
  pairedHostIds,
  onOpenRules,
  onOpenHref,
  footer
}: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  pairedHostIds: readonly string[]
  onOpenRules: () => void
  onOpenHref: (href: string) => void
  footer?: ReactNode
}) {
  const avatar = useAvatar({ hostId, client, connState })
  const visit = useLastMobileScreenVisit()
  const screenContext = useMemo(
    () => (visit === null ? null : mobileScreenContext(visit, hostId)),
    [visit, hostId]
  )
  const floorHolds = useAvatarFloorHolds({
    client,
    hostCapabilities,
    sessionId: avatar.state?.session.sessionId ?? null
  })
  const holdQueue = useFloorHoldQueue(floorHolds)
  const needsYouList = useNeedsYou(pairedHostIds)
  return (
    <AvatarScreenView
      avatar={avatar}
      connState={connState}
      holdQueue={holdQueue}
      needsYouList={needsYouList}
      onOpenRules={onOpenRules}
      onOpenHref={onOpenHref}
      footer={footer}
      renderChat={(props) => (
        <AvatarChat
          {...props}
          client={client}
          connState={connState}
          hostId={hostId}
          hostCapabilities={hostCapabilities}
          screenContext={screenContext}
        />
      )}
      renderHolds={() => (
        <AvatarFloorHolds
          client={isUnreachable(connState) ? null : client}
          queue={holdQueue}
          onAnswered={avatar.refresh}
        />
      )}
    />
  )
}

export function AvatarScreenView({
  avatar,
  connState,
  holdQueue,
  needsYouList,
  onOpenRules,
  onOpenHref,
  footer,
  renderChat,
  renderHolds
}: {
  avatar: Omit<AvatarView, 'refresh'>
  connState: ConnectionState
  holdQueue: Pick<FloorHoldQueue, 'holds'>
  needsYouList: NeedsYouController
  onOpenRules: () => void
  onOpenHref: (href: string) => void
  footer?: ReactNode
  renderChat: (
    props: Pick<
      ComponentProps<typeof AvatarChat>,
      'thread' | 'agent' | 'locked' | 'items' | 'transcriptHidden' | 'keyboardInset'
    >
  ) => ReactNode
  renderHolds: () => ReactNode
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const keyboard = useSoftKeyboard()
  const [answerFocused, setAnswerFocused] = useState(false)
  const [dismissedBanner, setDismissedBanner] = useState<string | null>(null)
  const { state, thread } = avatar
  const unreachable = isUnreachable(connState)
  const down = state?.session.status === 'down'
  const items = state?.items ?? NO_ITEMS
  const { view } = needsYouList
  const needsYou = view.count + holdQueue.holds.length
  const cardShowing =
    holdQueue.holds.length > 0 ||
    view.waiting.length > 0 ||
    view.held.length > 0 ||
    view.updates.length > 0
  const bannerKey = unreachable ? 'unreachable' : down ? `down:${state.session.downReason}` : null
  const bannerMessage = unreachable
    ? "The avatar isn't running (your Mac may be asleep). Things that need you arrive directly."
    : down && state.session.downReason === 'disabled'
      ? 'The avatar is switched off. Things that need you arrive directly.'
      : down
        ? "The avatar isn't running. Things that need you arrive directly."
        : null
  const agent = state?.session.engine ?? 'claude'
  const answerOwnsKeyboard = keyboard.visible && answerFocused
  const decisionAreaStyle = answerOwnsKeyboard
    ? [styles.decisionAreaFocused, { paddingBottom: keyboard.height }]
    : keyboard.visible
      ? styles.hidden
      : styles.decisionArea

  const chatNotice =
    avatar.availability === 'absent'
      ? 'This desktop has no avatar.'
      : !isStructuredAgentId(agent)
        ? 'This phone cannot show the avatar chat.'
        : down || unreachable
          ? "The avatar isn't running."
          : 'The avatar is starting.'

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <View style={styles.topRow}>
        <Text style={styles.heading} numberOfLines={1}>
          Avatar
        </Text>
        {needsYou > 0 ? (
          <View style={styles.chip}>
            <Text style={styles.chipLabel}>{`${needsYou} need you`}</Text>
          </View>
        ) : null}
        <Pressable
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="Rules"
          onPress={onOpenRules}
        >
          <ListChecks size={20} color={colors.textSecondary} />
        </Pressable>
      </View>
      {bannerMessage !== null && bannerKey !== dismissedBanner ? (
        <HostRouteNoticeBanner
          message={bannerMessage}
          tone="failure"
          onDismiss={() => setDismissedBanner(bannerKey)}
        />
      ) : null}
      {state === null && !unreachable && avatar.availability === 'loading' ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : (
        <>
          <ScrollView style={decisionAreaStyle} keyboardShouldPersistTaps="handled">
            {renderHolds()}
            <NeedsYouSections
              controller={needsYouList}
              variant="embedded"
              onOpenSource={(target) => onOpenHref(needsYouSourceHref(target))}
              onAnswerFocusChange={setAnswerFocused}
            />
          </ScrollView>
          <View style={answerOwnsKeyboard ? styles.hidden : styles.chat}>
            {thread !== null && isStructuredAgentId(agent) && avatar.availability !== 'absent' ? (
              renderChat({
                thread,
                agent,
                locked: down || unreachable,
                items,
                transcriptHidden: cardShowing,
                keyboardInset: keyboard.height
              })
            ) : (
              <View style={styles.centered}>
                <Text style={styles.notice}>{chatNotice}</Text>
              </View>
            )}
          </View>
        </>
      )}
      {keyboard.visible ? null : footer}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  container: { flex: 1, backgroundColor: colors.bgBase },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md
  },
  heading: {
    flex: 1,
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  iconButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.statusAmber
  },
  chipLabel: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.statusAmber
  },
  hidden: { display: 'none' },
  decisionArea: { flexGrow: 0 },
  decisionAreaFocused: { flex: 1 },
  chat: { flex: 1 },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg
  },
  notice: {
    fontSize: typography.bodySize,
    color: colors.textSecondary,
    textAlign: 'center'
  }
}))
