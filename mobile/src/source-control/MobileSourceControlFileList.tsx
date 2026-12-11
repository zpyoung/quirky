import { useState } from 'react'
import { Pressable, SectionList, Text, View } from 'react-native'
import {
  BranchCompareHeader,
  BranchFileRow,
  makeRenderFileRow
} from './MobileSourceControlFileRows'
import type {
  MobileBranchEntryView,
  MobileGitStatusEntryView
} from './mobile-source-control-screen-state'
import type { MobileSourceControlState } from './use-mobile-source-control-state'
import { useMobilePaletteKey } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-source-control-styles'
import { hubStyles } from './mobile-source-control-hub-styles'

type FileEntry = MobileGitStatusEntryView | MobileBranchEntryView
function isWorkingTreeEntry(entry: FileEntry): entry is MobileGitStatusEntryView {
  return typeof entry.stageActionId === 'string'
}

type FileSection = { key: string; title: string; data: readonly FileEntry[] }

export type FileListState = Pick<
  MobileSourceControlState,
  | 'sections'
  | 'shouldShowBranchCompareSection'
  | 'branchCompareSummaryText'
  | 'branchEntries'
  | 'branchCompareState'
  | 'branchCompareResult'
  | 'busyAction'
  | 'openingPath'
  | 'openingBranchPath'
  | 'openFile'
  | 'openBranchDiff'
  | 'runGitAction'
  | 'setDiscardTarget'
> &
  Partial<
    Pick<
      MobileSourceControlState,
      'runPausedOperation' | 'readPausedReceipt' | 'pausedOperationsSupported' | 'connState'
    >
  >

const CHANGE_SCOPES = [
  { value: 'all', label: 'All changes' },
  { value: 'working', label: 'Working tree' },
  { value: 'committed', label: 'Committed' }
] as const

export function MobileSourceControlFileList({ state }: { state: FileListState }) {
  const paletteKey = useMobilePaletteKey()
  const [scope, setScope] = useState<(typeof CHANGE_SCOPES)[number]['value']>('all')
  const sections: FileSection[] =
    scope === 'committed'
      ? []
      : state.sections.map((section) => ({
          ...section,
          key: section.area
        }))
  if (scope !== 'working' && state.shouldShowBranchCompareSection) {
    sections.push({
      key: 'committed',
      title: 'Committed on Branch',
      data:
        state.branchCompareState.kind === 'ready' &&
        state.branchCompareResult?.summary.status === 'ready'
          ? state.branchEntries
          : []
    })
  }
  const renderFileRow = makeRenderFileRow(state)
  return (
    <SectionList<FileEntry, FileSection>
      style={hubStyles.tabBody}
      sections={sections}
      ListHeaderComponent={
        state.shouldShowBranchCompareSection ? (
          <View style={styles.bulkRow} accessibilityLabel="Changes scope">
            {CHANGE_SCOPES.map(({ value, label }) => (
              <Pressable
                key={value}
                style={styles.bulkButton}
                accessibilityRole="button"
                accessibilityState={{ selected: scope === value }}
                onPress={() => setScope(value)}
              >
                <Text style={styles.bulkButtonText}>{label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null
      }
      ListEmptyComponent={<Text style={styles.stateText}>No files in this scope.</Text>}
      extraData={paletteKey}
      renderItem={({ item }) =>
        isWorkingTreeEntry(item) ? (
          renderFileRow({ item })
        ) : (
          <BranchFileRow entry={item} state={state} />
        )
      }
      keyExtractor={(item) =>
        `${isWorkingTreeEntry(item) ? item.area : 'committed'}:${item.path}:${item.oldPath ?? ''}`
      }
      renderSectionHeader={({ section }) =>
        section.key === 'committed' ? (
          <BranchCompareHeader state={state} />
        ) : (
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{section.title}</Text>
            <Text style={styles.sectionCount}>{section.data.length}</Text>
          </View>
        )
      }
      stickySectionHeadersEnabled={false}
      contentContainerStyle={styles.listContent}
    />
  )
}
