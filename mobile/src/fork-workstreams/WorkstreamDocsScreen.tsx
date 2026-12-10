import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import type { WorkstreamDocKind } from '../../../src/shared/fork-workstreams/workstream-types'
import type { RpcClient } from '../transport/rpc-client'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { readWorkstreamDoc, type WorkstreamDocRead } from './use-workstreams'

const DOCS: readonly { kind: WorkstreamDocKind; label: string }[] = [
  { kind: 'brief', label: 'Brief' },
  { kind: 'plan', label: 'Plan' },
  { kind: 'log', label: 'Log' }
]

/** A workstream's brief, plan and log as plain read-only text; editing stays on the desktop. */
export function WorkstreamDocsScreen({
  client,
  workstreamId,
  title,
  onBack
}: {
  client: RpcClient | null
  workstreamId: string
  title: string
  onBack: () => void
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const [doc, setDoc] = useState<WorkstreamDocKind>('brief')
  const [read, setRead] = useState<WorkstreamDocRead | null>(null)

  useEffect(() => {
    setRead(null)
    if (!client) {
      return
    }
    let stale = false
    void readWorkstreamDoc(client, workstreamId, doc).then((result) => {
      if (!stale) {
        setRead(result)
      }
    })
    return () => {
      stale = true
    }
  }, [client, workstreamId, doc])

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <View style={styles.topRow}>
        <Pressable
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
        >
          <ChevronLeft size={22} color={colors.textSecondary} />
        </Pressable>
        <Text style={styles.heading} numberOfLines={1}>
          {title}
        </Text>
      </View>
      <View style={styles.tabs}>
        {DOCS.map((entry) => (
          <Pressable
            key={entry.kind}
            accessibilityRole="button"
            accessibilityState={{ selected: entry.kind === doc }}
            style={[styles.tab, entry.kind === doc && styles.tabSelected]}
            onPress={() => setDoc(entry.kind)}
          >
            <Text style={styles.tabLabel}>{entry.label}</Text>
          </Pressable>
        ))}
      </View>
      {read === null ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : read.kind === 'answered' ? (
        <ScrollView
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl }]}
        >
          <Text selectable style={styles.text}>
            {read.text.trim() === '' ? 'Nothing here yet.' : read.text}
          </Text>
        </ScrollView>
      ) : (
        <View style={styles.centered}>
          <Text style={styles.notice}>
            {read.kind === 'unavailable'
              ? 'This desktop cannot show workstream docs.'
              : 'Could not load this doc.'}
          </Text>
        </View>
      )}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm
  },
  heading: {
    flex: 1,
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  tabs: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md
  },
  tab: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  tabSelected: {
    borderColor: colors.accent
  },
  tabLabel: {
    fontSize: typography.metaSize,
    color: colors.textPrimary
  },
  content: {
    paddingHorizontal: spacing.lg
  },
  text: {
    fontSize: typography.bodySize,
    lineHeight: 20,
    color: colors.textPrimary
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  notice: {
    fontSize: typography.bodySize,
    color: colors.textSecondary
  }
}))
