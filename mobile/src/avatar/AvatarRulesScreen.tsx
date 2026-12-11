import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { selectedRuleCoverage } from '../../../src/shared/avatar/avatar-rules'
import { avatarRuleProjectName } from '../../../src/shared/avatar/avatar-rule-project-label'
import type {
  ActionRuleSpec,
  AvatarCoverableKind,
  AvatarRule,
  RuleScope
} from '../../../src/shared/avatar/avatar-types'
import { triggerError, triggerSelection } from '../platform/haptics'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { AVATAR_ITEM_KIND_LABELS } from './AvatarNeedsYouCards'
import {
  confirmAvatarRule,
  readAvatarRules,
  removeAvatarRule,
  type AvatarRulesRead,
  type AvatarRuleWrite
} from './use-avatar'

type RulesSnapshot = { client: RpcClient; read: AvatarRulesRead }
const LOADING = { kind: 'loading' } as const

const SCOPE_LABELS: Readonly<Record<Exclude<RuleScope['kind'], 'project'>, string>> = {
  global: 'Everywhere',
  repo: 'Repo',
  workstream: 'Workstream',
  bot: 'Bot'
}

function scopeLabel(scope: RuleScope, projectName: string | null): string {
  if (scope.kind === 'project') {
    return projectName === null ? 'Project unavailable' : `Project · ${projectName}`
  }
  return scope.id ? `${SCOPE_LABELS[scope.kind]} · ${scope.id}` : SCOPE_LABELS[scope.kind]
}

/** Action rules are checked by Quirky before the avatar acts; judgment rules only guide it. */
function enforcementLabel(rule: AvatarRule): string {
  return rule.kind === 'action' ? 'Enforced by Quirky' : 'Shown to the avatar'
}

/** A judgment rule settles only the item kinds confirmed with it; with none it settles nothing. */
function coverageText(rule: AvatarRule): string | null {
  if (rule.kind !== 'judgment') {
    return null
  }
  const kinds = rule.coversKinds ?? []
  return kinds.length === 0
    ? "Can't settle anything: it covers no kinds of item. Ask the avatar to suggest it again for the items you want it to handle."
    : `Can settle: ${kinds.map((kind) => AVATAR_ITEM_KIND_LABELS[kind]).join(', ')}`
}

const CONDITION_LABELS: Readonly<Record<NonNullable<ActionRuleSpec['condition']>, string>> = {
  merged: 'only merged worktrees',
  finished: 'only finished targets',
  disabled: 'only disabled targets',
  disarmed: 'only disarmed targets',
  stopped: 'only stopped targets'
}

/** What an action rule matches and limits itself to, one line each, in the order a reader checks them. */
function actionDetails(rule: AvatarRule): string[] {
  const action = rule.action
  if (rule.kind !== 'action' || action === null) {
    return []
  }
  const details: string[] = []
  if (action.pattern !== undefined) {
    details.push(
      `${action.pattern.kind === 'command' ? 'Command' : 'Tool'}: ${action.pattern.value}`
    )
    if (action.pattern.scriptDigest !== undefined) {
      details.push('Holds if the script changes')
    }
  }
  if (action.condition !== undefined) {
    details.push(`Applies ${CONDITION_LABELS[action.condition] ?? action.condition}`)
  }
  if (action.verb === 'worktree.rm') {
    details.push('Never removes unmerged work')
  }
  return details
}

function RuleRow({
  rule,
  projectName,
  busy,
  onConfirm,
  onRemove
}: {
  rule: AvatarRule
  projectName: string | null
  busy: boolean
  onConfirm: (coversKinds?: AvatarCoverableKind[]) => void
  onRemove: () => void
}) {
  useMobileColorScheme()
  const proposed = rule.state === 'proposed'
  const proposedKinds = rule.kind === 'judgment' ? (rule.coversKinds ?? []) : []
  const choosingCoverage = proposed && proposedKinds.length > 0
  const [chosenKinds, setChosenKinds] = useState<AvatarCoverableKind[]>(proposedKinds)
  const coverage = coverageText(rule)
  const details = actionDetails(rule)
  return (
    <View style={styles.row} testID="avatar-rule-row">
      <Text style={styles.ruleText}>{rule.text}</Text>
      <View style={styles.tags}>
        <Text style={styles.tag} testID="avatar-rule-scope">
          {scopeLabel(rule.scope, projectName)}
        </Text>
        <Text style={styles.tag}>{enforcementLabel(rule)}</Text>
        {proposed ? <Text style={[styles.tag, styles.proposed]}>Proposed</Text> : null}
      </View>
      {choosingCoverage ? <Text style={styles.coverage}>Can settle:</Text> : null}
      {choosingCoverage ? (
        <View style={styles.tags}>
          {proposedKinds.map((kind) => {
            const checked = chosenKinds.includes(kind)
            return (
              <Pressable
                key={kind}
                accessibilityRole="checkbox"
                accessibilityLabel={AVATAR_ITEM_KIND_LABELS[kind]}
                aria-checked={checked}
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                onPress={() =>
                  setChosenKinds((current) =>
                    current.includes(kind)
                      ? current.filter((value) => value !== kind)
                      : [...current, kind]
                  )
                }
              >
                <Text
                  style={[styles.tag, checked && styles.selectedCoverage, busy && styles.disabled]}
                >
                  {checked ? '✓ ' : ''}
                  {AVATAR_ITEM_KIND_LABELS[kind]}
                </Text>
              </Pressable>
            )
          })}
        </View>
      ) : coverage !== null ? (
        <Text style={styles.coverage} testID="avatar-rule-coverage">
          {coverage}
        </Text>
      ) : null}
      {choosingCoverage && chosenKinds.length === 0 ? (
        <Text style={styles.coverage}>With nothing chosen, this rule can’t settle anything.</Text>
      ) : null}
      {details.map((detail) => (
        <Text key={detail} style={styles.coverage} testID="avatar-rule-detail">
          {detail}
        </Text>
      ))}
      <View style={styles.actions}>
        {proposed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Confirm rule: ${rule.text}`}
            disabled={busy}
            style={[styles.button, busy && styles.disabled]}
            onPress={() =>
              onConfirm(
                rule.kind === 'judgment'
                  ? selectedRuleCoverage(proposedKinds, chosenKinds)
                  : undefined
              )
            }
          >
            <Text style={styles.buttonLabel}>Confirm</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Remove rule: ${rule.text}`}
          disabled={busy}
          style={[styles.button, busy && styles.disabled]}
          onPress={onRemove}
        >
          <Text style={styles.buttonLabel}>Remove</Text>
        </Pressable>
      </View>
    </View>
  )
}

/** The avatar's standing rules: confirm the ones it proposed, remove any of them. */
export function AvatarRulesScreen({
  client,
  connState,
  onBack
}: {
  client: RpcClient | null
  connState: ConnectionState
  onBack: () => void
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const [snapshot, setSnapshot] = useState<RulesSnapshot | null>(null)
  const [refresh, setRefresh] = useState(0)
  const load =
    snapshot && snapshot.client === client && connState === 'connected' ? snapshot.read : LOADING
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let current = true
    void readAvatarRules(client).then((read) => {
      if (current) {
        setSnapshot((previous) => ({
          client,
          read:
            read.kind === 'failed' &&
            previous?.client === client &&
            previous.read.kind === 'answered'
              ? { kind: 'answered', rules: previous.read.rules }
              : read
        }))
      }
    })
    return () => {
      current = false
    }
  }, [client, connState, refresh])

  const write = async (ruleId: string, run: () => Promise<AvatarRuleWrite>): Promise<void> => {
    setBusyRuleId(ruleId)
    setError(null)
    const result = await run()
    setBusyRuleId(null)
    if (result.kind === 'done') {
      triggerSelection()
      setRefresh((value) => value + 1)
      return
    }
    triggerError()
    setError(
      result.kind === 'unavailable'
        ? 'This desktop cannot change rules from the phone.'
        : 'Could not change the rule. Try again.'
    )
  }

  const rules =
    load.kind === 'answered'
      ? load.rules
          .filter((rule) => rule.state !== 'removed')
          .sort((a, b) => a.createdAt - b.createdAt)
      : []
  const projectScopeNames = load.kind === 'answered' ? load.projectScopeNames : undefined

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
        <Text style={styles.heading}>Rules</Text>
      </View>
      {load.kind === 'loading' ? (
        <View style={styles.centered}>
          {connState === 'connected' ? (
            <ActivityIndicator size="small" color={colors.textSecondary} />
          ) : (
            <Text style={styles.notice}>Connect to the desktop to see the avatar's rules.</Text>
          )}
        </View>
      ) : load.kind !== 'answered' ? (
        <View style={styles.centered}>
          <Text style={styles.notice}>
            {load.kind === 'unavailable'
              ? 'This desktop cannot show the avatar’s rules on the phone.'
              : 'Could not load the rules. Try again.'}
          </Text>
        </View>
      ) : rules.length === 0 ? (
        <View style={styles.centered}>
          <Text style={styles.notice}>
            No standing rules yet. Tell the avatar one, or accept one it suggests.
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.lg }}>
          {error !== null ? <Text style={styles.error}>{error}</Text> : null}
          {rules.map((rule) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              projectName={avatarRuleProjectName(rule.scope, projectScopeNames)}
              busy={busyRuleId !== null || client === null}
              onConfirm={(coversKinds) =>
                client && void write(rule.id, () => confirmAvatarRule(client, rule.id, coversKinds))
              }
              onRemove={() =>
                client && void write(rule.id, () => removeAvatarRule(client, rule.id))
              }
            />
          ))}
        </ScrollView>
      )}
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
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  },
  heading: {
    flex: 1,
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  row: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  ruleText: { fontSize: typography.bodySize, color: colors.textPrimary },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  tag: {
    maxWidth: '100%',
    fontSize: typography.metaSize,
    color: colors.textSecondary,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  selectedCoverage: { backgroundColor: colors.bgRaised, color: colors.textPrimary },
  proposed: { color: colors.statusAmber, borderColor: colors.statusAmber },
  coverage: { fontSize: typography.metaSize, color: colors.textSecondary },
  actions: { flexDirection: 'row', gap: spacing.sm },
  button: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  buttonLabel: { fontSize: typography.bodySize, color: colors.textPrimary },
  disabled: { opacity: 0.5 },
  error: {
    fontSize: typography.metaSize,
    color: colors.statusRed,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.sm
  },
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
