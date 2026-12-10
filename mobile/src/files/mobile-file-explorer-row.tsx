import { classifyMobileArtifact } from '../session/mobile-artifact-kind'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { getRuntimePathBasename } from '../../../src/shared/cross-platform-path'
import {
  ChevronDown,
  ChevronRight,
  File,
  FileText,
  Folder,
  Ellipsis,
  Image as ImageIcon
} from 'lucide-react-native'
import { triggerSelection } from '../platform/haptics'
import { colors, spacing } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { type FileExplorerRow, isMarkdownPath, type TreeNode } from './file-tree'
import { fileExplorerStyles as styles } from './mobile-file-explorer-styles'
import { canPreviewMobileFileRow } from './mobile-file-preview-navigation'
import type { FileActionTarget } from './MobileFileExplorerActions'

type Props = {
  item: FileExplorerRow
  expanded: ReadonlySet<string>
  onPreviewFile: (
    relativePath: string,
    displayName: string,
    at?: { line: number; column: number }
  ) => void
  onActions: (item: FileActionTarget) => void
  onRetryDirectory: (relativePath: string) => void
  onToggleDirectory: (relativePath: string) => void
  onMoreDirectory: (relativePath: string) => void
}

export function MobileFileExplorerRow(props: Props) {
  useMobileColorScheme()
  const { item, expanded, onPreviewFile, onRetryDirectory, onToggleDirectory } = props

  if (item.kind === 'search-status') {
    return (
      <View style={styles.searchStatus}>
        {item.loading ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
        <Text style={styles.meta}>{item.label}</Text>
      </View>
    )
  }
  if (item.kind === 'content-match') {
    return (
      <Pressable
        style={({ pressed }) => [styles.contentMatch, pressed && styles.rowPressed]}
        accessibilityRole="button"
        accessibilityLabel={`Open ${item.relativePath} at line ${item.line}`}
        onPress={() =>
          onPreviewFile(item.relativePath, getRuntimePathBasename(item.relativePath), item)
        }
      >
        <Text style={styles.meta} numberOfLines={1}>
          {item.relativePath}:{item.line}
        </Text>
        <Text style={styles.matchText} numberOfLines={2}>
          {item.lineContent}
        </Text>
      </Pressable>
    )
  }

  if (item.kind === 'more') {
    return (
      <Pressable
        style={[styles.inlineStatusRow, { paddingLeft: spacing.lg + item.depth * 18 }]}
        accessibilityRole="button"
        disabled={item.loading}
        onPress={() => props.onMoreDirectory(item.relativePath)}
      >
        <Text style={styles.inlineRetryText}>
          {item.loading
            ? 'Loading…'
            : `Show ${Math.min(500, Math.max(1, item.total - item.loaded))} more`}
          {` · ${item.loaded} of ${item.total}`}
          {item.error ? ` · ${item.error}` : ''}
        </Text>
      </Pressable>
    )
  }

  if (item.kind === 'loading') {
    return (
      <View style={[styles.inlineStatusRow, { paddingLeft: spacing.lg + item.depth * 18 }]}>
        <View style={styles.chevronSpacer} />
        <ActivityIndicator size="small" color={colors.textSecondary} />
        <Text style={styles.inlineStatusText}>Loading...</Text>
      </View>
    )
  }

  if (item.kind === 'error') {
    return (
      <View style={[styles.inlineStatusRow, { paddingLeft: spacing.lg + item.depth * 18 }]}>
        <View style={styles.chevronSpacer} />
        <Text style={styles.inlineErrorText} numberOfLines={1}>
          {item.message || 'Unable to load folder'}
        </Text>
        <Pressable
          style={({ pressed }) => [styles.inlineRetryButton, pressed && styles.rowPressed]}
          onPress={() => {
            triggerSelection()
            onRetryDirectory(item.relativePath)
          }}
          accessibilityLabel={`Retry loading ${item.relativePath}`}
        >
          <Text style={styles.inlineRetryText}>Retry</Text>
        </Pressable>
      </View>
    )
  }

  if (isTreeNode(item)) {
    return (
      <TreeRow
        item={item}
        expanded={expanded}
        onPreviewFile={onPreviewFile}
        onToggleDirectory={onToggleDirectory}
        onActions={props.onActions}
      />
    )
  }

  return null
}

function isTreeNode(item: FileExplorerRow): item is TreeNode {
  return item.kind === 'directory' || item.kind === 'text' || item.kind === 'binary'
}

function TreeRow(props: {
  item: TreeNode
  expanded: ReadonlySet<string>
  onPreviewFile: (relativePath: string, displayName: string) => void
  onToggleDirectory: (relativePath: string) => void
  onActions: (item: TreeNode) => void
}) {
  useMobileColorScheme()
  const { item, expanded, onPreviewFile, onToggleDirectory } = props
  const isDirectory = item.kind === 'directory'
  const isExpanded = expanded.has(item.relativePath)
  const previewable =
    item.kind !== 'directory' &&
    canPreviewMobileFileRow({ kind: item.kind, relativePath: item.relativePath })
  const isImage = item.kind === 'binary' && classifyMobileArtifact(item.relativePath) === 'image'
  const disabled = item.kind === 'binary' && !previewable
  const markdown = item.kind === 'text' && isMarkdownPath(item.relativePath)

  return (
    <View style={styles.rowLayout}>
      <Pressable
        style={({ pressed }) => [
          styles.row,
          { paddingLeft: spacing.lg + item.depth * 18 },
          pressed && !disabled && styles.rowPressed,
          styles.rowMain,
          disabled && styles.rowDisabled
        ]}
        disabled={disabled}
        onPress={() => {
          triggerSelection()
          if (isDirectory) {
            onToggleDirectory(item.relativePath)
          } else if (!disabled) {
            onPreviewFile(item.relativePath, item.name)
          }
        }}
        accessibilityLabel={
          isDirectory
            ? `Open folder ${item.name}`
            : disabled
              ? `${item.name} unavailable on mobile`
              : `Preview file ${item.name}`
        }
      >
        {isDirectory ? (
          isExpanded ? (
            <ChevronDown size={16} color={colors.textSecondary} />
          ) : (
            <ChevronRight size={16} color={colors.textSecondary} />
          )
        ) : (
          <View style={styles.chevronSpacer} />
        )}
        {isDirectory ? (
          <Folder size={17} color={colors.textSecondary} />
        ) : markdown ? (
          <FileText size={17} color={disabled ? colors.textMuted : colors.textSecondary} />
        ) : isImage ? (
          <ImageIcon size={17} color={colors.textSecondary} />
        ) : (
          <File size={17} color={disabled ? colors.textMuted : colors.textSecondary} />
        )}
        <View style={styles.rowTextBlock}>
          <Text style={[styles.rowTitle, disabled && styles.rowTitleDisabled]} numberOfLines={1}>
            {item.name}
          </Text>
          {item.searchResult && item.relativePath !== item.name ? (
            <Text style={styles.rowMeta} numberOfLines={1}>
              {item.relativePath}
            </Text>
          ) : null}
          {disabled ? <Text style={styles.rowMeta}>Unavailable on mobile</Text> : null}
        </View>
      </Pressable>
      {!item.searchResult ? (
        <Pressable
          style={({ pressed }) => [styles.backButton, pressed && styles.backButtonPressed]}
          accessibilityRole="button"
          accessibilityLabel={`Actions for ${item.name}`}
          onPress={() => props.onActions(item)}
        >
          <Ellipsis size={18} color={colors.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  )
}
