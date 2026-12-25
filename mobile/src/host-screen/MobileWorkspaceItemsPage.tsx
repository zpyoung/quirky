import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { openExternalLink } from '../platform/external-link'
import { LazyMobileProjectResources } from '../project-resources/LazyMobileProjectResources'
import type { ProjectResourcesProps } from '../project-resources/MobileProjectResources'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { buildWorkspaceDetailLinks, workspaceNotes } from '../worktree/workspace-details-model'
import type { Worktree } from '../worktree/workspace-list-types'
import { WorkspaceDetailsSheet } from './workspace-details-sheet'

export function MobileWorkspaceItemsPage({
  row,
  resources,
  onClose
}: {
  row: Worktree
  resources: Omit<ProjectResourcesProps, 'workspace'>
  onClose: () => void
}) {
  useMobileColorScheme()
  const empty = buildWorkspaceDetailLinks(row).length === 0 && !workspaceNotes(row)
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView style={styles.page}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={onClose}
            style={styles.back}
          >
            <ChevronLeft size={22} color={colors.textSecondary} />
          </Pressable>
          <Text accessibilityRole="header" style={styles.title}>
            Items
          </Text>
        </View>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <WorkspaceDetailsSheet row={row} onOpenLink={openExternalLink} />
          {empty ? (
            <Text style={styles.description}>
              No linked tasks, reviews, or notes in this workspace.
            </Text>
          ) : null}
          <LazyMobileProjectResources
            key={row.worktreeId}
            workspace={row.worktreeId}
            {...resources}
          />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  page: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: typography.bodySize, color: colors.textPrimary, fontWeight: '600' },
  content: { padding: spacing.md },
  description: {
    fontSize: typography.bodySize,
    color: colors.textSecondary,
    paddingHorizontal: spacing.xs
  }
}))
