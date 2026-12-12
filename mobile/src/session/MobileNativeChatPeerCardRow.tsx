import { useContext, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { TriangleAlert } from 'lucide-react-native'
import {
  peerCardPeerKey,
  shortModelName
} from '../../../src/shared/consult/consult-peer-card-facts'
import { formatNativeChatDuration } from '../../../src/shared/native-chat-turn-status'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { useNow } from '../hooks/use-now'
import { colors, peerColors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { TEXT_INPUT_FONT_SIZE } from '../platform/text-input-font-size'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'
import { scaledType } from './mobile-native-chat-message-styles'
import {
  peerFailureText,
  peerProvenanceText,
  peerUsageText
} from './mobile-native-chat-peer-card-text'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import { ConsultRowButton, useConsultCall } from './MobileNativeChatConsultRowButton'
import { Prose } from './MobileNativeChatProse'

type PeerCardItem = ConsultItemOf<'peer-card'>

function cardLabel(body: PeerCardItem['body']): string {
  if (body.debate === null) {
    return 'Peer'
  }
  return body.debate.check ? 'Check' : `Round ${body.debate.round}`
}

function RunningBody({
  item,
  peerKey,
  fontScale
}: {
  item: PeerCardItem
  peerKey: string | null
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { body } = item
  const now = useNow(1000, true)
  const { busy, run } = useConsultCall()
  return (
    <View style={styles.running} accessibilityRole="text" accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={colors.textMuted} />
      <Text
        style={[styles.muted, styles.grow, scaledType(typography.metaSize, fontScale)]}
        numberOfLines={1}
      >
        {body.activity ?? 'Thinking…'}
      </Text>
      <Text style={[styles.muted, scaledType(typography.metaSize, fontScale)]}>
        {formatNativeChatDuration(Math.max(0, now - body.startedAt) / 1000)}
      </Text>
      {consult && peerKey !== null ? (
        <ConsultRowButton
          label="Stop"
          disabled={busy}
          onPress={() => run(() => consult.actions.stopPeer(body.consultId, peerKey))}
        />
      ) : null}
    </View>
  )
}

function FailedBody({
  item,
  peerKey,
  fontScale
}: {
  item: PeerCardItem
  peerKey: string | null
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { body } = item
  const { busy, run } = useConsultCall()
  const failure = body.failure
  return (
    <View style={styles.column} accessibilityRole="alert">
      <View style={styles.failure}>
        <TriangleAlert size={16 * fontScale} color={colors.statusRed} strokeWidth={2} />
        <View style={styles.grow}>
          <Text style={[styles.body, scaledType(typography.bodySize, fontScale)]}>
            {failure === null ? 'The peer failed' : peerFailureText(failure)}
          </Text>
          {failure !== null && failure.detail !== '' ? (
            <Text style={[styles.muted, scaledType(typography.metaSize, fontScale)]}>
              {failure.detail}
            </Text>
          ) : null}
        </View>
      </View>
      {consult && peerKey !== null ? (
        <View style={styles.actions}>
          <ConsultRowButton
            label="Retry"
            disabled={busy}
            onPress={() => run(() => consult.actions.retry(body.consultId, peerKey))}
          />
        </View>
      ) : null}
    </View>
  )
}

function MarkOpenForm({
  itemId,
  onDone
}: {
  itemId: string
  onDone: () => void
}): React.JSX.Element | null {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const [text, setText] = useState('')
  const { busy, run } = useConsultCall()
  if (!consult) {
    return null
  }
  const trimmed = text.trim()
  return (
    <View style={styles.column}>
      <TextInput
        autoFocus
        value={text}
        onChangeText={setText}
        placeholder="What is still disputed? (optional)"
        placeholderTextColor={colors.textMuted}
        accessibilityLabel="Open point"
        style={styles.input}
      />
      <View style={styles.actions}>
        <ConsultRowButton
          label="Mark open"
          primary
          disabled={busy}
          onPress={() =>
            run(
              () => consult.actions.markOpen(itemId, trimmed === '' ? undefined : trimmed),
              onDone
            )
          }
        />
        <ConsultRowButton label="Cancel" onPress={onDone} />
      </View>
    </View>
  )
}

function SettledActions({
  item,
  peerKey,
  continueToLead
}: {
  item: PeerCardItem
  peerKey: string | null
  continueToLead: boolean
}): React.JSX.Element | null {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const [marking, setMarking] = useState(false)
  const { busy, run } = useConsultCall()
  if (!consult) {
    return null
  }
  const { body } = item
  if (marking) {
    return <MarkOpenForm itemId={item.itemId} onDone={() => setMarking(false)} />
  }
  const markable = body.state === 'replied' || body.state === 'incomplete'
  return (
    <View style={styles.actions}>
      {continueToLead ? (
        <ConsultRowButton
          label="Continue to lead"
          primary
          disabled={busy}
          onPress={() => run(() => consult.actions.continueToLead(body.consultId))}
        />
      ) : null}
      {markable ? <ConsultRowButton label="Mark open" onPress={() => setMarking(true)} /> : null}
      {peerKey === null ? null : (
        <ConsultRowButton
          label="Start fresh"
          disabled={busy}
          onPress={() => run(() => consult.actions.startFresh(peerKey))}
        />
      )}
    </View>
  )
}

/**
 * One peer's verbatim reply to a consult or debate turn, named and colored as its peer, with what
 * the owner can do about it: watch or stop it while it runs, retry it when it failed, and open its
 * session, start it fresh or mark a disagreement open once it settled. Tapping the model shows the
 * exact model, effort and harness version.
 */
export function MobileNativeChatPeerCardRow({
  message,
  item,
  continueToLead,
  fontScale = 1,
  onOpenFile
}: {
  /** The transcript row the card draws in, which the provenance sheet acts on. */
  message: NativeChatMessage
  item: PeerCardItem
  continueToLead: boolean
  fontScale?: number
  onOpenFile?: (relativePath: string) => void
}): React.JSX.Element {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  const { body } = item
  const peerKey = peerCardPeerKey(body)
  const color = peerColors[body.peer.color]
  const usage = peerUsageText(body.usage)
  const reply = body.reply ?? ''
  const askedBy =
    body.askedBy === 'owner'
      ? 'asked by you'
      : `asked by ${body.askedByLabel ?? consult?.leadLabel ?? 'the lead'}`
  const openSession = consult?.openPeerSession
  // the row may draw a card its slot's message doesn't name, so the sheet is handed this card's words
  const openDetails = () =>
    openActions(message, {
      title: body.peer.name,
      message: peerProvenanceText(body.peer),
      copyText: reply
    })
  return (
    <Pressable
      onLongPress={openDetails}
      style={[
        styles.card,
        { borderLeftColor: color },
        body.state === 'failed' && styles.cardFailed
      ]}
      accessibilityLabel={`Reply from ${body.peer.name}`}
    >
      <View style={styles.header}>
        <Text style={styles.label}>{cardLabel(body)}</Text>
        <View style={[styles.swatch, { backgroundColor: color }]} />
        <Text style={[styles.name, { color }, scaledType(typography.metaSize, fontScale)]}>
          {body.peer.name}
        </Text>
        <Text style={[styles.muted, scaledType(typography.metaSize, fontScale)]} numberOfLines={1}>
          {askedBy}
        </Text>
      </View>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Model ${body.peer.model}`}
          accessibilityHint="Shows the exact model, effort and harness version"
          hitSlop={6}
          style={({ pressed }) => [styles.badge, pressed && styles.pressed]}
          onPress={openDetails}
        >
          <Text style={styles.badgeText} numberOfLines={1}>
            {`${body.peer.agent}/${shortModelName(body.peer.model)}`}
          </Text>
        </Pressable>
        {usage === null ? null : (
          <Text style={[styles.muted, scaledType(typography.metaSize, fontScale)]}>{usage}</Text>
        )}
        <View style={styles.grow} />
        {openSession ? (
          <ConsultRowButton
            label={body.state === 'running' ? 'Watch' : 'Open session'}
            onPress={() => openSession(body.peerSessionId, body.peer.name)}
          />
        ) : null}
      </View>
      {body.modelChangedFrom === null ? null : (
        <Text style={[styles.muted, scaledType(typography.metaSize, fontScale)]}>
          {`${body.peer.name} now uses ${body.peer.model}`}
        </Text>
      )}
      {body.state === 'running' ? (
        <RunningBody item={item} peerKey={peerKey} fontScale={fontScale} />
      ) : body.state === 'failed' ? (
        <FailedBody item={item} peerKey={peerKey} fontScale={fontScale} />
      ) : (
        <Prose
          block={{ type: 'text', text: reply }}
          text={reply}
          fontScale={fontScale}
          onOpenFile={onOpenFile}
        />
      )}
      {body.state === 'incomplete' ? (
        <Text style={[styles.muted, scaledType(typography.metaSize, fontScale)]}>
          {body.failure?.reason === 'stopped' ? 'Incomplete: you stopped it' : 'Incomplete'}
        </Text>
      ) : null}
      {body.state === 'running' ? null : (
        <SettledActions item={item} peerKey={peerKey} continueToLead={continueToLead} />
      )}
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    backgroundColor: colors.bgPanel
  },
  cardFailed: { borderColor: colors.statusRed },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  label: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase'
  },
  swatch: { width: 8, height: 8, borderRadius: 4 },
  name: { fontWeight: '600' },
  muted: { color: colors.textMuted, flexShrink: 1 },
  body: { color: colors.textPrimary },
  grow: { flex: 1, minWidth: 0 },
  column: { gap: spacing.sm },
  running: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  failure: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  badge: {
    flexShrink: 1,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.row,
    backgroundColor: colors.bgRaised
  },
  badgeText: {
    color: colors.textSecondary,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize
  },
  pressed: { opacity: 0.7 },
  input: {
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.input,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.bgBase,
    color: colors.textPrimary,
    fontSize: TEXT_INPUT_FONT_SIZE
  }
}))
