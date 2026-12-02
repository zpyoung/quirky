import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { FileText, Package, Terminal } from 'lucide-react-native'
import type { NativeChatPickerItem } from '../../../src/shared/native-chat-picker-items'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import {
  mobileSkillRowMarkers,
  type MobileComposerMenuNotes
} from './mobile-native-chat-composer-menu'

/** One row of the composer menu: a `/` command or skill, or a worktree file for `@`. */
export type ComposerMenuRow = NativeChatPickerItem | { kind: 'file'; id: string; path: string }

/** The text a row puts in place of the typed trigger. */
export function composerMenuInsertText(row: ComposerMenuRow): string {
  return row.kind === 'file' ? `@${row.path}` : row.token
}

const HEADINGS = { command: 'Commands', skill: 'Skills', file: 'Files' } as const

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
  return (
    <View style={styles.card}>
      <ScrollView keyboardShouldPersistTaps="always" style={styles.scroll}>
        {notes?.pickToUse ? <Text style={styles.noteTop}>{notes.pickToUse}</Text> : null}
        {rows.map((row, index) => (
          <View key={row.id}>
            {rows[index - 1]?.kind !== row.kind ? (
              <Text style={styles.heading}>{HEADINGS[row.kind]}</Text>
            ) : null}
            <MenuRow row={row} onPick={onPick} />
          </View>
        ))}
        {notes?.pending ? <Text style={styles.noteBottom}>{notes.pending}</Text> : null}
      </ScrollView>
    </View>
  )
}

function rowAccessibilityLabel(row: ComposerMenuRow): string {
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

function MenuRow({
  row,
  onPick
}: {
  row: ComposerMenuRow
  onPick: (row: ComposerMenuRow) => void
}): React.JSX.Element {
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

const styles = StyleSheet.create({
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
  icon: {
    marginTop: 2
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
})
