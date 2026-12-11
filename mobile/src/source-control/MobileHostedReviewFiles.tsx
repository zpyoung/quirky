import { useMemo, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

type ReviewFile = {
  path: string
  additions: number
  deletions: number
  status: string
  isBinary: boolean
}
const SCOPES = ['All', 'Added', 'Changed', 'Removed'] as const
const LAYOUTS = ['List', 'Tree'] as const
const FILE_PAGE_SIZE = 40

export function MobileReviewFilesSkeleton({ label = 'Loading changed files' }: { label?: string }) {
  useMobileColorScheme()
  return (
    <View style={styles.fileStack} accessibilityRole="progressbar" accessibilityLabel={label}>
      <View style={[styles.skeleton, styles.skeletonLong]} />
      <View style={[styles.skeleton, styles.skeletonShort]} />
      <View style={[styles.skeleton, styles.skeletonLong]} />
    </View>
  )
}

export function MobileHostedReviewFiles<T extends ReviewFile>({
  files,
  loading,
  onRetry,
  renderDiff
}: {
  files: readonly T[] | null | undefined
  loading?: boolean
  onRetry?: () => void
  renderDiff: (file: T) => ReactNode
}) {
  useMobileColorScheme()
  const [scope, setScope] = useState<(typeof SCOPES)[number]>('All')
  const [layout, setLayout] = useState<(typeof LAYOUTS)[number]>('List')
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [limit, setLimit] = useState(FILE_PAGE_SIZE)
  const rows = useMemo<readonly (T | string)[]>(() => {
    if (scope === 'All' && layout === 'List') {
      return files ?? []
    }
    const entries =
      files?.filter(
        ({ status }) =>
          scope === 'All' ||
          scope === (status === 'added' ? 'Added' : status === 'removed' ? 'Removed' : 'Changed')
      ) ?? []
    if (layout === 'List') {
      return entries
    }
    const tree: (T | string)[] = []
    const folders = new Set<string>()
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    for (const file of entries) {
      let slash = file.path.indexOf('/')
      while (slash !== -1) {
        const folder = file.path.slice(0, slash)
        if (!folders.has(folder)) {
          folders.add(folder)
          tree.push(folder)
        }
        if (closed.has(folder)) {
          break
        }
        slash = file.path.indexOf('/', slash + 1)
      }
      if (slash === -1) {
        tree.push(file)
      }
    }
    return tree
  }, [files, scope, layout, closed])

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Changed files{files ? ` · ${files.length}` : ''}</Text>
      {loading ? (
        <MobileReviewFilesSkeleton />
      ) : files == null ? (
        <MobileReviewFileNotice onRetry={onRetry}>
          Could not load changed files.
        </MobileReviewFileNotice>
      ) : (
        <>
          <ReviewFileOptions
            label="File scope"
            options={SCOPES}
            selected={scope}
            onSelect={(value) => {
              setScope(value)
              setLimit(FILE_PAGE_SIZE)
            }}
          />
          <ReviewFileOptions
            label="File layout"
            options={LAYOUTS}
            selected={layout}
            onSelect={(value) => {
              setLayout(value)
              setLimit(FILE_PAGE_SIZE)
            }}
          />
          {rows.length === 0 ? <Text style={styles.muted}>No files in this scope.</Text> : null}
          {rows.slice(0, limit).map((row) => {
            const path = typeof row === 'string' ? row : row.path
            const parts = layout === 'Tree' ? path.split('/') : undefined
            const label = parts?.at(-1) ?? path
            const indentation = parts ? Math.min(parts.length - 1, 12) * 10 : 0
            if (typeof row === 'string') {
              const hidden = closed.has(path)
              const Icon = hidden ? ChevronRight : ChevronDown
              return (
                <Pressable
                  key={`folder:${path}`}
                  accessibilityRole="button"
                  accessibilityLabel={path}
                  accessibilityState={{ expanded: !hidden }}
                  style={[styles.fileRow, { paddingLeft: indentation }]}
                  onPress={() =>
                    setClosed((prior) => {
                      const next = new Set(prior)
                      if (!next.delete(path)) {
                        next.add(path)
                      }
                      return next
                    })
                  }
                >
                  <Icon size={14} color={colors.textSecondary} />
                  <Text style={styles.file}>{label}</Text>
                </Pressable>
              )
            }
            const file = row
            const open = selected === file.path
            return (
              <View key={`file:${file.path}`}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={file.path}
                  accessibilityState={{ expanded: open }}
                  style={[styles.fileRow, { paddingLeft: indentation }]}
                  onPress={() => setSelected(open ? null : file.path)}
                >
                  <Text style={styles.file} numberOfLines={2}>
                    {label}
                  </Text>
                  <Text style={styles.muted}>
                    +{file.additions} −{file.deletions}
                  </Text>
                </Pressable>
                {open ? (
                  file.isBinary ? (
                    <Text style={styles.muted}>Binary file.</Text>
                  ) : (
                    renderDiff(file)
                  )
                ) : null}
              </View>
            )
          })}
          {rows.length > limit ? (
            <Pressable
              accessibilityRole="button"
              style={styles.control}
              onPress={() => setLimit(limit + FILE_PAGE_SIZE)}
            >
              <Text style={styles.active}>Show more files</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </View>
  )
}

function ReviewFileOptions<T extends string>({
  label,
  options,
  selected,
  onSelect
}: {
  label: string
  options: readonly T[]
  selected: T
  onSelect: (value: T) => void
}) {
  return (
    <View style={styles.controlRow} accessibilityLabel={label}>
      {options.map((value) => (
        <Pressable
          key={value}
          accessibilityRole="button"
          accessibilityState={{ selected: selected === value }}
          style={styles.control}
          onPress={() => onSelect(value)}
        >
          <Text style={selected === value ? styles.active : styles.muted}>{value}</Text>
        </Pressable>
      ))}
    </View>
  )
}

export function MobileReviewFileNotice({
  children,
  onRetry,
  retryLabel = 'Retry'
}: {
  children: ReactNode
  onRetry?: () => void
  retryLabel?: string
}) {
  return (
    <View style={styles.fileStack}>
      <Text style={styles.muted}>{children}</Text>
      {onRetry ? (
        <Pressable accessibilityRole="button" onPress={onRetry} style={styles.control}>
          <Text style={styles.active}>{retryLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

export function MobileReviewPatch({ text }: { text: string }) {
  return (
    <Text selectable style={styles.patch}>
      {text || 'No text changes.'}
    </Text>
  )
}

const styles = themedStyleSheet(() => ({
  container: {
    padding: spacing.md,
    backgroundColor: colors.bgPanel,
    borderRadius: 12,
    gap: spacing.sm
  },
  title: { fontWeight: '600', color: colors.textPrimary },
  fileStack: { gap: spacing.sm, alignSelf: 'stretch' },
  skeleton: { height: 12, borderRadius: 4, backgroundColor: colors.bgRaised },
  skeletonLong: { width: '84%' },
  skeletonShort: { width: '64%' },
  controlRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  control: {
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    alignSelf: 'flex-start',
    justifyContent: 'center'
  },
  active: { color: colors.accent, fontWeight: '600' },
  muted: { color: colors.textSecondary },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: spacing.sm,
    borderBottomColor: colors.borderSubtle,
    borderBottomWidth: 1
  },
  file: { flex: 1, color: colors.textPrimary },
  patch: {
    padding: spacing.sm,
    fontFamily: typography.monoFamily,
    color: colors.textPrimary,
    backgroundColor: colors.editorSurface
  }
}))
