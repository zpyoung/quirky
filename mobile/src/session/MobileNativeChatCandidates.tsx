import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import type {
  PiCandidateExportView,
  PiCandidatePreviewFile,
  PiCandidateView
} from '../../../src/shared/pi-candidate-checkpoint'
import { needsNotOwnedConsent } from '../../../src/shared/pi-candidate-selection'
import { BottomDrawer } from '../components/BottomDrawer'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileCandidateSource } from './candidates/mobile-candidate-source'
import {
  mobileCandidateOutcomeWords,
  mobileCandidateRoleWords
} from './candidates/mobile-candidate-words'
import {
  mobileObjectiveName,
  useMobileCandidateCheckpoints,
  type MobileCandidates
} from './candidates/use-mobile-candidate-checkpoints'

type CandidatesProps = { source: MobileCandidateSource; busy: boolean }

function ActionRow({
  label,
  disabled,
  onPress
}: {
  label: string
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={styles.action}
    >
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  )
}

function CandidateRow({
  candidate,
  translate,
  working,
  candidates
}: {
  candidate: PiCandidateView
  translate: Translate
  working: boolean
  candidates: MobileCandidatesOf
}): React.JSX.Element {
  const seq = candidate.reference.candidate
  const viewOnly = candidate.recovery.state !== 'full'
  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle} accessibilityRole="header">
        {translate('components.chat.candidates.number', 'Candidate {{seq}}', { seq })}
        {candidate.roles.length > 0
          ? ` · ${candidate.roles.map((role) => mobileCandidateRoleWords(translate, role)).join(' · ')}`
          : ''}
      </Text>
      <Text style={styles.muted}>
        {candidate.verification
          ? translate('components.chat.candidates.verified', 'Verified: {{ref}} ({{status}})', {
              ref: candidate.verification.ref,
              status: candidate.verification.status
            })
          : translate('components.chat.candidates.unverified', 'No verification yet.')}
      </Text>
      {viewOnly ? (
        <Text style={styles.muted}>
          {translate('components.chat.candidates.viewOnlyNote', 'View only.')}
          {candidate.recovery.reasons.length > 0 ? ` ${candidate.recovery.reasons.join(' ')}` : ''}
        </Text>
      ) : null}
      {!viewOnly ? (
        <View style={styles.actions}>
          {candidates.browsingEarlier ? null : (
            <>
              <ActionRow
                label={translate('components.chat.candidates.preview', 'Preview restore')}
                disabled={working}
                onPress={() => candidates.showPreview(seq)}
              />
              <ActionRow
                label={translate('components.chat.candidates.promote', 'Mark best verified')}
                disabled={working}
                onPress={() => candidates.promote(seq)}
              />
            </>
          )}
          {candidates.candidateExports ? (
            <ActionRow
              label={translate('components.chat.candidates.export', 'Copy out')}
              disabled={working}
              onPress={() => candidates.exportCandidate(seq)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

type MobileCandidatesOf = MobileCandidates

function PreviewFileRow({
  file,
  translate,
  checked,
  disabled,
  onToggle
}: {
  file: PiCandidatePreviewFile
  translate: Translate
  checked: boolean
  disabled: boolean
  onToggle: (path: string, next: boolean) => void
}): React.JSX.Element {
  const blocked = file.state === 'blocked' || disabled
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled: blocked }}
      accessibilityLabel={file.path}
      disabled={blocked}
      onPress={() => onToggle(file.path, !checked)}
      style={styles.fileRow}
    >
      <Text style={styles.checkbox} accessibilityElementsHidden>
        {checked ? '☑' : '☐'}
      </Text>
      <View style={styles.fileText}>
        <Text style={styles.filePath}>{file.path}</Text>
        <Text style={styles.muted}>
          {translate(`components.chat.candidates.change.${file.change}`, file.change)} ·{' '}
          {file.owner === 'pi'
            ? translate('components.chat.candidates.ownerPi', "Pi's edit")
            : translate('components.chat.candidates.ownerUnknown', 'Maker not provable')}
        </Text>
        {file.reason ? <Text style={styles.warning}>{file.reason}</Text> : null}
      </View>
    </Pressable>
  )
}

/** Opens this chat's candidate checkpoints in a sheet, on the host that owns the files. */
export function MobileNativeChatCandidates({
  source,
  busy
}: CandidatesProps): React.JSX.Element | null {
  useMobileColorScheme()
  const translate = useMobileTranslation()
  const candidates = useMobileCandidateCheckpoints(source, busy)
  const [open, setOpen] = useState(false)
  const [confirmingObjective, setConfirmingObjective] = useState(false)
  const viewingEarlier =
    candidates.objectiveState !== null &&
    candidates.viewRevision !== null &&
    candidates.viewRevision !== candidates.objectiveState.current.revision
  const objectiveWords = {
    initial: translate('components.chat.candidates.initialObjective', 'Initial objective'),
    numbered: (seq: number) =>
      translate('components.chat.candidates.objectiveNumber', 'Objective {{seq}}', { seq })
  }
  const viewedObjective =
    candidates.objectiveState === null
      ? null
      : (candidates.objectiveState.objectives.find(
          (objective) =>
            objective.revision ===
            (candidates.viewRevision ?? candidates.objectiveState?.current.revision)
        ) ?? candidates.objectiveState.current)
  const sheetScroll = useRef<ScrollView>(null)
  const { list, exports: copies, loading, busy: running, outcome, preview } = candidates
  const working = running !== null
  const newestFirst = [...(list?.candidates ?? [])].toReversed()
  // A completed action answers at the sheet top: bring its outcome into view at once instead
  // of leaving success or failure below wherever the person was working.
  useEffect(() => {
    if (outcome) {
      sheetScroll.current?.scrollTo({ y: 0, animated: false })
    }
  }, [outcome])
  if (!loading && list === null) {
    return null
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: working }}
        disabled={working}
        onPress={() => setOpen(true)}
        style={styles.open}
      >
        <Text style={styles.label}>
          {translate('components.chat.candidates.action', 'Candidate checkpoints')}
        </Text>
      </Pressable>
      <BottomDrawer visible={open} onClose={() => setOpen(false)} dragContentToDismiss={false}>
        <ScrollView ref={sheetScroll} style={styles.detail} contentContainerStyle={styles.sheet}>
          <Text accessibilityRole="header" style={styles.title}>
            {translate('components.chat.candidates.title', 'Candidate checkpoints')}
          </Text>
          <Text style={styles.muted}>
            {translate(
              'components.chat.candidates.description',
              'Workspace states pinned for this chat. Taking one back changes files only: the chat stays where it is.'
            )}
          </Text>
          {outcome ? (
            <Text accessibilityLiveRegion="polite" style={styles.outcome}>
              {mobileCandidateOutcomeWords(translate, outcome)}
            </Text>
          ) : null}
          {candidates.objectiveState && viewedObjective ? (
            <>
              {viewingEarlier ? (
                <>
                  <Text style={styles.muted}>
                    {translate(
                      'components.chat.candidates.viewingObjective',
                      'Viewing objective: {{name}}',
                      { name: mobileObjectiveName(viewedObjective, objectiveWords) }
                    )}
                  </Text>
                  <Text style={styles.muted}>
                    {translate(
                      'components.chat.candidates.currentObjective',
                      'Current objective: {{name}}',
                      {
                        name: mobileObjectiveName(candidates.objectiveState.current, objectiveWords)
                      }
                    )}
                  </Text>
                </>
              ) : (
                <Text style={styles.muted}>
                  {translate(
                    'components.chat.candidates.objectiveCurrent',
                    'Objective: {{name}} (current)',
                    {
                      name: mobileObjectiveName(candidates.objectiveState.current, objectiveWords)
                    }
                  )}
                </Text>
              )}
              {viewingEarlier ? (
                <>
                  <Text style={styles.muted}>
                    {translate(
                      'components.chat.candidates.viewingEarlier',
                      'Viewing an earlier objective. Its candidates stay browsable and copyable.'
                    )}
                  </Text>
                  <ActionRow
                    label={translate(
                      'components.chat.candidates.backToCurrent',
                      'Back to current objective'
                    )}
                    disabled={working}
                    onPress={() => candidates.viewObjective(null)}
                  />
                </>
              ) : confirmingObjective ? (
                <>
                  <Text style={styles.muted}>
                    {translate(
                      'components.chat.candidates.confirmObjective',
                      'Start a new objective? Candidates, verification and restores stay under the current one; the new objective starts empty.'
                    )}
                  </Text>
                  <ActionRow
                    label={translate(
                      'components.chat.candidates.startObjective',
                      'Start new objective'
                    )}
                    disabled={working}
                    onPress={() => {
                      setConfirmingObjective(false)
                      candidates.advanceObjective()
                    }}
                  />
                  <ActionRow
                    label={translate('components.chat.candidates.cancelPreview', 'Cancel')}
                    disabled={working}
                    onPress={() => setConfirmingObjective(false)}
                  />
                </>
              ) : (
                <>
                  <ActionRow
                    label={translate(
                      'components.chat.candidates.newObjective',
                      'Start a new objective'
                    )}
                    disabled={working}
                    onPress={() => setConfirmingObjective(true)}
                  />
                  {candidates.objectiveState.objectives
                    .filter(
                      (objective) =>
                        objective.revision !== candidates.objectiveState?.current.revision
                    )
                    .map((objective) => (
                      <ActionRow
                        key={objective.revision}
                        label={translate(
                          'components.chat.candidates.earlierObjective',
                          'Earlier: {{name}}',
                          {
                            name: mobileObjectiveName(objective, {
                              initial: translate(
                                'components.chat.candidates.initialObjective',
                                'Initial objective'
                              ),
                              numbered: (seq) =>
                                translate(
                                  'components.chat.candidates.objectiveNumber',
                                  'Objective {{seq}}',
                                  { seq }
                                )
                            })
                          }
                        )}
                        disabled={working}
                        onPress={() => candidates.viewObjective(objective.revision)}
                      />
                    ))}
                </>
              )}
            </>
          ) : null}
          {viewingEarlier ? null : (
            <ActionRow
              label={translate('components.chat.candidates.record', 'Record candidate now')}
              disabled={working || loading}
              onPress={candidates.record}
            />
          )}
          {loading ? (
            <Text style={styles.muted}>
              {translate('components.chat.candidates.loading', 'Loading candidates')}
            </Text>
          ) : null}
          {!loading && newestFirst.length === 0 ? (
            <Text style={styles.muted}>
              {translate(
                'components.chat.candidates.empty',
                'No candidates yet. Record one to pin the files as they stand.'
              )}
            </Text>
          ) : null}
          {newestFirst.map((candidate) => (
            <CandidateRow
              key={candidate.reference.candidate}
              candidate={candidate}
              translate={translate}
              working={working}
              candidates={candidates}
            />
          ))}
          {preview ? (
            <View style={styles.preview}>
              <Text accessibilityRole="header" style={styles.rowTitle}>
                {translate(
                  'components.chat.candidates.previewTitle',
                  'Restoring candidate {{seq}}',
                  { seq: preview.reference.candidate }
                )}
              </Text>
              {preview.losses.length > 0 ? (
                <Text style={styles.muted}>
                  {translate(
                    'components.chat.candidates.losses',
                    '{{count}} files would lose their current contents. A rescue copy of each is kept on the host first.',
                    { count: preview.losses.length }
                  )}
                </Text>
              ) : null}
              {preview.outstanding.length > 0 ? (
                <Text style={styles.muted}>
                  {translate(
                    'components.chat.candidates.outstanding',
                    '{{count}} files changed by someone Quirky cannot name since this candidate.',
                    { count: preview.outstanding.length }
                  )}
                </Text>
              ) : null}
              {preview.files.map((file) => (
                <PreviewFileRow
                  key={file.path}
                  file={file}
                  translate={translate}
                  checked={candidates.selected.has(file.path)}
                  disabled={working}
                  onToggle={candidates.toggle}
                />
              ))}
              {needsNotOwnedConsent(preview, candidates.selected) ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: candidates.includeNotOwned, disabled: working }}
                  disabled={working}
                  onPress={() => candidates.setIncludeNotOwned(!candidates.includeNotOwned)}
                  style={styles.fileRow}
                >
                  <Text style={styles.checkbox} accessibilityElementsHidden>
                    {candidates.includeNotOwned ? '☑' : '☐'}
                  </Text>
                  <Text style={styles.fileText}>
                    {translate(
                      'components.chat.candidates.includeNotOwned',
                      'Also restore files Quirky cannot prove Pi changed'
                    )}
                  </Text>
                </Pressable>
              ) : null}
              {preview.diff ? (
                <Text style={styles.diff} selectable>
                  {preview.diff}
                </Text>
              ) : null}
              <View style={styles.actions}>
                <ActionRow
                  label={translate('components.chat.candidates.cancelPreview', 'Cancel')}
                  disabled={working}
                  onPress={candidates.cancelPreview}
                />
                <ActionRow
                  label={translate(
                    'components.chat.candidates.confirmRestore',
                    'Restore picked files'
                  )}
                  disabled={working || candidates.restoreSelection === null}
                  onPress={candidates.confirmRestore}
                />
              </View>
            </View>
          ) : null}
          {source.candidateExports && copies.length > 0 ? (
            <View style={styles.preview}>
              <Text accessibilityRole="header" style={styles.rowTitle}>
                {translate('components.chat.candidates.exportsTitle', 'Disposable copies')}
              </Text>
              {copies.map((candidateExport) => (
                <ExportRow
                  key={candidateExport.id}
                  candidateExport={candidateExport}
                  translate={translate}
                  working={working}
                  onCleanup={() => candidates.cleanup(candidateExport)}
                />
              ))}
            </View>
          ) : null}
        </ScrollView>
      </BottomDrawer>
    </>
  )
}

function ExportRow({
  candidateExport,
  translate,
  working,
  onCleanup
}: {
  candidateExport: PiCandidateExportView
  translate: Translate
  working: boolean
  onCleanup: () => void
}): React.JSX.Element {
  return (
    <View style={styles.row}>
      <Text style={styles.filePath} selectable>
        {candidateExport.path}
      </Text>
      <Text style={styles.muted}>
        {translate('components.chat.candidates.exportOf', 'Copy of candidate {{seq}}', {
          seq: candidateExport.candidate
        })}
        {candidateExport.cleanedAt !== null
          ? ` · ${translate('components.chat.candidates.exportCleaned', 'cleaned up')}`
          : ''}
      </Text>
      {candidateExport.cleanedAt === null ? (
        <ActionRow
          label={translate('components.chat.candidates.cleanup', 'Clean up copy')}
          disabled={working}
          onPress={() => onCleanup()}
        />
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  open: {
    minHeight: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm
  },
  label: { fontSize: typography.metaSize, color: colors.textPrimary },
  detail: { flexGrow: 0 },
  sheet: { gap: spacing.md },
  title: { fontSize: typography.bodySize, fontWeight: '700', color: colors.textPrimary },
  muted: { fontSize: typography.metaSize, color: colors.textMuted },
  warning: { fontSize: typography.metaSize, color: colors.statusAmber },
  outcome: { fontSize: typography.metaSize, color: colors.textPrimary },
  row: { gap: spacing.xs, paddingVertical: spacing.sm },
  rowTitle: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm
  },
  actionLabel: { fontSize: typography.metaSize, color: colors.textPrimary },
  preview: { gap: spacing.sm },
  fileRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, minHeight: 44 },
  fileText: { flex: 1, gap: 2 },
  filePath: { fontSize: typography.metaSize, color: colors.textPrimary },
  checkbox: { fontSize: typography.bodySize, color: colors.textPrimary },
  diff: { fontSize: typography.metaSize, color: colors.textMuted }
}))
