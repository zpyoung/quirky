import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { FileText, Package, Terminal, Users } from 'lucide-react-native'
import type { NativeChatPickerItem } from '../../../src/shared/native-chat-picker-items'
import { colors, peerColors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  mobileSkillRowMarkers,
  type MobileComposerMenuNotes,
  type MobilePeerMenuRow
} from './mobile-native-chat-composer-menu'

/** One row of the composer menu: a `/` command or skill, a worktree file for `@`, or a peer for `@@`. */
export type ComposerMenuRow =
  | NativeChatPickerItem
  | { kind: 'file'; id: string; path: string }
  | MobilePeerMenuRow

/** The text a row puts in place of the typed trigger. */
export function composerMenuInsertText(row: ComposerMenuRow): string {
  switch (row.kind) {
    case 'file':
      return `@${row.path}`
    case 'peer':
      return `@@${row.token}`
    case 'peer-note':
      return ''
    default:
      return row.token
  }
}

const HEADINGS = { command: 'Commands', skill: 'Skills', file: 'Files' } as const

function rowHeading(row: ComposerMenuRow): string {
  return row.kind === 'peer' || row.kind === 'peer-note' ? row.heading : HEADINGS[row.kind]
}

/** The floating card above the composer, grouped and labelled as desktop's `/` menu is. */
export function MobileNativeChatComposerMenu({
  rows,
  notes,
  onPick
}: {
  rows: readonly ComposerMenuRow[]
  /** Explanations drawn around the skills; absent where the host sends none. */
  notes?: MobileComposerMenuNotes
  onPick: (row: ComposerMenuRow) => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <View style={styles.card}>
      <ScrollView keyboardShouldPersistTaps="always" style={styles.scroll}>
        {notes?.pickToUse ? <Text style={styles.noteTop}>{notes.pickToUse}</Text> : null}
        {rows.map((row, index) => (
          <View key={row.id}>
            {index === 0 || rowHeading(rows[index - 1]!) !== rowHeading(row) ? (
              <Text style={styles.heading}>{rowHeading(row)}</Text>
            ) : null}
            {row.kind === 'peer' || row.kind === 'peer-note' ? (
              <PeerMenuRow row={row} onPick={onPick} />
            ) : (
              <MenuRow row={row} onPick={onPick} />
            )}
          </View>
        ))}
        {notes?.pending ? <Text style={styles.noteBottom}>{notes.pending}</Text> : null}
      </ScrollView>
    </View>
  )
}

function rowAccessibilityLabel(row: Exclude<ComposerMenuRow, MobilePeerMenuRow>): string {
  if (row.kind !== 'skill') {
    return composerMenuInsertText(row)
  }
  const markers = mobileSkillRowMarkers(row)
  return [
    row.token,
    row.location,
    markers.sourceLabel,
    markers.clashLabel,
    markers.pickToUse ? 'pick to use' : null
  ]
    .filter(Boolean)
    .join(', ')
}

/** A peer the `@@` menu offers, greyed out with the host's reason when it can't be picked here. */
function PeerMenuRow({
  row,
  onPick
}: {
  row: MobilePeerMenuRow
  onPick: (row: ComposerMenuRow) => void
}): React.JSX.Element {
  useMobileColorScheme()
  if (row.kind === 'peer-note') {
    return <Text style={styles.peerNote}>{row.text}</Text>
  }
  const disabled = row.disabledReason !== null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[`@@${row.token}`, row.detail, row.disabledReason]
        .filter(Boolean)
        .join(', ')}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.row,
        pressed && styles.rowPressed,
        disabled && styles.disabled
      ]}
      onPress={() => onPick(row)}
    >
      {row.color === null ? (
        <Users size={16} color={colors.textSecondary} strokeWidth={2} style={styles.icon} />
      ) : (
        <View style={styles.swatchSlot}>
          <View style={[styles.swatch, { backgroundColor: peerColors[row.color] }]} />
        </View>
      )}
      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={1}>
          {`@@${row.token}`}
        </Text>
        {row.detail ? (
          <Text style={styles.description} numberOfLines={1}>
            {row.detail}
          </Text>
        ) : null}
        {row.disabledReason ? (
          <Text style={styles.description} numberOfLines={2}>
            {row.disabledReason}
          </Text>
        ) : null}
      </View>
    </Pressable>
  )
}

function MenuRow({
  row,
  onPick
}: {
  row: Exclude<ComposerMenuRow, MobilePeerMenuRow>
  onPick: (row: ComposerMenuRow) => void
}): React.JSX.Element {
  useMobileColorScheme()
  const [showClashPaths, setShowClashPaths] = useState(false)
  const Icon = row.kind === 'skill' ? Package : row.kind === 'command' ? Terminal : FileText
  const description = row.kind === 'file' ? null : row.description
  const markers = row.kind === 'skill' ? mobileSkillRowMarkers(row) : null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={rowAccessibilityLabel(row)}
      accessibilityHint={markers?.clashLabel ? 'Long press to show both paths' : undefined}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      onPress={() => onPick(row)}
      onLongPress={markers?.clashLabel ? () => setShowClashPaths((shown) => !shown) : undefined}
    >
      <Icon size={16} color={colors.textSecondary} strokeWidth={2} style={styles.icon} />
      <View style={styles.body}>
        <View style={styles.nameLine}>
          <Text style={styles.name} numberOfLines={1}>
            {row.kind === 'file' ? row.path : row.token}
          </Text>
          {row.kind === 'command' && row.argumentHint ? (
            <Text style={styles.hint} numberOfLines={1}>
              {row.argumentHint}
            </Text>
          ) : null}
          {markers?.sourceLabel ? (
            <>
              <View style={styles.grow} />
              <Text style={styles.tag} numberOfLines={1}>
                {markers.sourceLabel}
              </Text>
            </>
          ) : null}
        </View>
        {markers?.clashLabel || markers?.pickToUse ? (
          <View style={styles.markerLine}>
            {markers.clashLabel ? (
              <Text style={[styles.tag, styles.clashTag]}>{markers.clashLabel}</Text>
            ) : null}
            {markers.pickToUse ? (
              <Text style={[styles.tag, styles.pickToUseTag]}>pick to use</Text>
            ) : null}
          </View>
        ) : null}
        {showClashPaths
          ? markers?.clashPaths.map((path) => (
              <Text key={path} style={styles.clashPath} selectable>
                {path}
              </Text>
            ))
          : null}
        {description ? (
          <Text style={styles.description} numberOfLines={2}>
            {description}
          </Text>
        ) : null}
        {row.kind === 'skill' && row.location ? (
          <Text style={styles.description}>{row.location}</Text>
        ) : null}
      </View>
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    marginHorizontal: 10,
    marginBottom: spacing.sm,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.bgPanel,
    overflow: 'hidden'
  },
  scroll: {
    maxHeight: 300
  },
  heading: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs
  },
  row: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 44
  },
  rowPressed: {
    backgroundColor: colors.bgRaised
  },
  disabled: {
    opacity: 0.5
  },
  peerNote: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    color: colors.textMuted,
    fontSize: 12.5,
    lineHeight: 17
  },
  icon: {
    marginTop: 2
  },
  swatchSlot: {
    width: 16,
    height: 16,
    marginTop: 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  swatch: {
    width: 8,
    height: 8,
    borderRadius: 4
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6
  },
  name: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontFamily: typography.monoFamily,
    fontSize: 13.5
  },
  hint: {
    flexShrink: 1,
    color: colors.textMuted,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize
  },
  description: {
    color: colors.textMuted,
    fontSize: 12.5,
    lineHeight: 17
  },
  grow: {
    flexGrow: 1
  },
  tag: {
    flexShrink: 0,
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radii.row,
    backgroundColor: colors.bgRaised,
    color: colors.textSecondary,
    fontSize: 11
  },
  clashTag: {
    color: colors.statusAmber
  },
  pickToUseTag: {
    color: colors.accent
  },
  markerLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6
  },
  clashPath: {
    color: colors.textMuted,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize
  },
  noteTop: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.composerBorder,
    color: colors.textMuted,
    fontSize: typography.metaSize,
    lineHeight: 17
  },
  noteBottom: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.composerBorder,
    color: colors.textMuted,
    fontSize: typography.metaSize,
    lineHeight: 17
  }
}))
