import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { NOTHING_NEEDS_YOU_TEXT, SHOW_ALL_WORKTREES_LABEL } from './workspace-options-copy'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  selectHostWorkspaceListState,
  type HostWorkspaceListStateInput
} from './host-workspace-list-state'

export function HostWorkspaceListStates(
  props: HostWorkspaceListStateInput & {
    search: string
    activeFilterCount: number
    /** Set while the phone shows Needs you, whose empty list says so and offers the full list. */
    onShowAll?: () => void
  }
) {
  useMobileColorScheme()
  const state = selectHostWorkspaceListState(props)
  if (state === 'loading') {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
      </View>
    )
  }
  if (state === 'catalog-error') {
    return (
      <View style={styles.centered}>
        <Text style={styles.emptyText}>Could not load workspaces from this host</Text>
        <Text style={styles.catalogErrorDetail}>
          {`worktree.ps failed (${props.catalogError}) — retrying automatically`}
        </Text>
      </View>
    )
  }
  if (state === 'empty') {
    return (
      <View style={styles.centered}>
        <Text style={styles.emptyText}>
          {props.onShowAll && !props.search
            ? NOTHING_NEEDS_YOU_TEXT
            : props.search
              ? 'No matching workspaces'
              : props.activeFilterCount > 0
                ? 'No workspaces match filters'
                : 'No workspaces'}
        </Text>
        {props.onShowAll && !props.search ? (
          <Pressable onPress={props.onShowAll} accessibilityRole="button">
            <Text style={styles.catalogErrorDetail}>{SHOW_ALL_WORKTREES_LABEL}</Text>
          </Pressable>
        ) : null}
      </View>
    )
  }
  return null
}

/** The host serves a list this page cannot build: a page from the host's own build can. */
export function HostWorkspaceListReopen() {
  useMobileColorScheme()
  return (
    <View style={styles.centered}>
      <Text style={styles.emptyText}>Reopen to update</Text>
      <Text style={styles.catalogErrorDetail}>
        This host lists workspaces in a way this page does not know yet.
      </Text>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  emptyText: {
    color: colors.textSecondary,
    fontSize: typography.bodySize
  },
  catalogErrorDetail: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg,
    color: colors.textMuted,
    fontSize: typography.metaSize,
    textAlign: 'center'
  }
}))
