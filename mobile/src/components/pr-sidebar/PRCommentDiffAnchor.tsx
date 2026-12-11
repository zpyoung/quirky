import { useState } from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { PRCommentAnchor } from '../../../../src/shared/github/comment-types'
import { colors, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export function PRCommentDiffAnchor({ path, anchor }: { path: string; anchor: PRCommentAnchor }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const getLine = (row: PRCommentAnchor['rows'][number]) =>
    anchor.side === 'LEFT' ? row.before : row.after
  const inRange = (row: PRCommentAnchor['rows'][number]) => {
    const line = getLine(row)
    return line !== null && line >= anchor.startLine && line <= anchor.line
  }
  const excerpt = anchor.rows.filter(inRange).slice(0, 3)
  const range =
    anchor.startLine === anchor.line ? String(anchor.line) : `${anchor.startLine}–${anchor.line}`
  return (
    <>
      <Pressable
        style={styles.preview}
        accessibilityRole="button"
        accessibilityLabel={`Open reviewed diff for ${path}, ${anchor.side === 'LEFT' ? 'old' : 'new'} lines ${range}`}
        onPress={() => setOpen(true)}
      >
        {excerpt.map((row) => (
          <Text key={getLine(row)} numberOfLines={1} style={styles.code}>
            {row.text}
          </Text>
        ))}
        <Text style={styles.action}>Open reviewed diff</Text>
      </Pressable>
      {open ? (
        <Modal presentationStyle="pageSheet" onRequestClose={close}>
          <SafeAreaView style={styles.sheet}>
            <View style={styles.heading}>
              <View style={styles.identity}>
                <Text style={styles.title} numberOfLines={2}>
                  {path}
                </Text>
                <Text style={styles.meta}>
                  {anchor.commit.slice(0, 12)} · {anchor.side === 'LEFT' ? 'Old' : 'New'} lines{' '}
                  {range}
                </Text>
              </View>
              <Pressable style={styles.close} onPress={close} accessibilityRole="button">
                <Text style={styles.action}>Done</Text>
              </Pressable>
            </View>
            <ScrollView>
              {anchor.rows.map((row) => (
                <View
                  key={`${row.before ?? '-'}:${row.after ?? '-'}`}
                  style={[
                    styles.line,
                    row.kind === 'removed' && styles.removed,
                    row.kind === 'added' && styles.added,
                    inRange(row) && styles.selected
                  ]}
                >
                  <Text style={[styles.code, styles.numbers]}>
                    {row.before ?? ''}
                    {'  '}
                    {row.after ?? ''}
                  </Text>
                  <Text style={[styles.code, styles.text]}>
                    {row.kind === 'removed' ? '-' : row.kind === 'added' ? '+' : ' '}
                    {row.text}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </SafeAreaView>
        </Modal>
      ) : null}
    </>
  )
}

const styles = themedStyleSheet(() => ({
  preview: { padding: 8, borderRadius: 8, backgroundColor: colors.bgRaised, gap: 4 },
  sheet: { flex: 1, backgroundColor: colors.bgBase },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  identity: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary, fontWeight: '600' },
  meta: { color: colors.textSecondary },
  action: { color: colors.accent, fontWeight: '600' },
  close: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
  line: {
    flexDirection: 'row',
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderLeftWidth: 3,
    borderLeftColor: colors.bgBase
  },
  removed: { backgroundColor: colors.diffDeletedBg },
  added: { backgroundColor: colors.diffAddedBg },
  selected: { borderLeftColor: colors.accent },
  numbers: { minWidth: 66, color: colors.textSecondary },
  text: { flex: 1 },
  code: { color: colors.textPrimary, fontFamily: typography.monoFamily }
}))
