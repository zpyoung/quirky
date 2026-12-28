import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Play, ShieldCheck, X } from 'lucide-react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export type SetupTrustPrompt = {
  repoId: string
  repoName: string
  scriptContent: string
  contentHash: string
  previouslyApproved: boolean
}

type Props = {
  prompt: SetupTrustPrompt
  busy: boolean
  onRunOnce: () => void
  onAlwaysTrust: () => void
  onDontRun: () => void
}

/** The setup-hook trust prompt on its own, so a caller that already owns a sheet or
 *  an inline panel can render the same script preview and choices without the drawer. */
export function SetupHookTrustContent({
  prompt,
  busy,
  onRunOnce,
  onAlwaysTrust,
  onDontRun
}: Props) {
  useMobileColorScheme()
  return (
    <View>
      <View style={styles.trustHeader}>
        <Text style={styles.title}>
          {prompt.previouslyApproved
            ? `${prompt.repoName}'s setup script changed`
            : `Run setup from ${prompt.repoName}?`}
        </Text>
        <Text style={styles.subtitle}>
          This repository's quirky.yaml runs before the workspace starts. Only run it if you trust
          this repository.
        </Text>
      </View>

      <View style={styles.trustScriptBox}>
        <Text style={styles.trustScriptLabel}>
          {prompt.previouslyApproved ? 'New setup script' : 'Setup script'}
        </Text>
        <Text style={styles.trustScriptText}>{prompt.scriptContent}</Text>
      </View>

      <View style={styles.trustActionGroup}>
        <Pressable
          accessibilityRole="button"
          style={styles.trustActionRow}
          disabled={busy}
          onPress={onRunOnce}
        >
          <Play size={16} color={colors.textPrimary} />
          <Text style={styles.trustActionText}>Run setup once</Text>
        </Pressable>
        <View style={styles.trustActionSeparator} />
        <Pressable
          accessibilityRole="button"
          style={styles.trustActionRow}
          disabled={busy}
          onPress={onAlwaysTrust}
        >
          <ShieldCheck size={16} color={colors.textPrimary} />
          <Text style={styles.trustActionText}>Always trust and run</Text>
        </Pressable>
        <View style={styles.trustActionSeparator} />
        <Pressable
          accessibilityRole="button"
          style={styles.trustActionRow}
          disabled={busy}
          onPress={onDontRun}
        >
          <X size={16} color={colors.textPrimary} />
          <Text style={styles.trustActionText}>Don't run</Text>
        </Pressable>
      </View>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  title: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textPrimary
  },
  subtitle: {
    fontSize: 13,
    color: colors.textMuted,
    marginTop: 2
  },
  trustHeader: {
    paddingHorizontal: spacing.xs,
    marginBottom: spacing.md
  },
  trustScriptBox: {
    backgroundColor: colors.bgRaised,
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    marginBottom: spacing.md
  },
  trustScriptLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: spacing.sm
  },
  trustScriptText: {
    fontSize: 13,
    fontFamily: typography.monoFamily,
    color: colors.textPrimary
  },
  trustActionGroup: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.input,
    overflow: 'hidden'
  },
  trustActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md
  },
  trustActionText: {
    flex: 1,
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    fontWeight: '500'
  },
  trustActionSeparator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginHorizontal: spacing.md
  }
}))
