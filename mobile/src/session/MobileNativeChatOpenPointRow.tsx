import { useContext } from 'react'
import { Text, View } from 'react-native'
import { CircleDot } from 'lucide-react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'
import { scaledType } from './mobile-native-chat-message-styles'
import { ConsultRowButton, useConsultCall } from './MobileNativeChatConsultRowButton'

type OpenPointItem = ConsultItemOf<'open-point'>

function resolvedWords(body: OpenPointItem['body'], lead: string): string {
  switch (body.state) {
    case 'sided-lead':
      return `Resolved: you sided with ${lead}`
    case 'sided-peer':
      return `Resolved: you sided with ${body.peerName}`
    case 'dismissed':
    case 'open':
      return 'Open point dismissed by you'
  }
}

/**
 * A disagreement between the lead and a peer that stays in the chat until the owner sides with one
 * of them or dismisses it; resolved, it reads as one quiet line. Resolving never starts a turn.
 */
export function MobileNativeChatOpenPointRow({
  item,
  fontScale = 1
}: {
  item: OpenPointItem
  fontScale?: number
}): React.JSX.Element {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { busy, run } = useConsultCall()
  const { body } = item
  const lead = consult?.leadLabel ?? 'the lead'
  if (body.state !== 'open') {
    return (
      <Text style={[styles.resolved, scaledType(typography.metaSize, fontScale)]}>
        {`${body.text} · ${resolvedWords(body, lead)}`}
      </Text>
    )
  }
  return (
    <View style={styles.card} accessibilityLabel={`Open point: ${body.text}`}>
      <View style={styles.head}>
        <CircleDot size={16 * fontScale} color={colors.textMuted} strokeWidth={2} />
        <View style={styles.grow}>
          <Text style={styles.label}>Open</Text>
          <Text style={[styles.text, scaledType(typography.bodySize, fontScale)]}>{body.text}</Text>
        </View>
      </View>
      {consult ? (
        <View style={styles.actions}>
          <ConsultRowButton
            label={`Side with ${lead}`}
            disabled={busy}
            onPress={() => run(() => consult.actions.resolve(body.openPointId, 'sided-lead'))}
          />
          <ConsultRowButton
            label={`Side with ${body.peerName}`}
            disabled={busy}
            onPress={() => run(() => consult.actions.resolve(body.openPointId, 'sided-peer'))}
          />
          <ConsultRowButton
            label="Dismiss"
            disabled={busy}
            onPress={() => run(() => consult.actions.resolve(body.openPointId, 'dismissed'))}
          />
        </View>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    backgroundColor: colors.bgPanel
  },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  label: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase'
  },
  text: { color: colors.textPrimary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingLeft: spacing.xl },
  resolved: { color: colors.textMuted }
}))
