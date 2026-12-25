import { ScrollView, Text, View } from 'react-native'
import type { ResourceViewNode } from '../../../src/packages/plugin-sdk/resource-view-composition'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** Draws the passive nodes of a resource view with native text. Nothing in it can be pressed. */
export function ResourceViewNodes({ node }: { node: ResourceViewNode }): React.JSX.Element {
  useMobileColorScheme()
  switch (node.type) {
    case 'stack':
      return <Children nodes={node.children} style={styles.stack} />
    case 'columns':
      return <Children nodes={node.children} style={styles.columns} itemStyle={styles.column} />
    case 'section':
      return (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>
            {node.props.title}
          </Text>
          <Children nodes={node.children} style={styles.stack} />
        </View>
      )
    case 'callout':
      return <Text style={styles.callout}>{node.props.text}</Text>
    case 'stat': {
      const { label, value, delta } = node.props
      return (
        <View
          accessible
          accessibilityLabel={[label, value, delta].filter(Boolean).join(', ')}
          style={styles.stat}
        >
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.headline}>{value}</Text>
          {delta ? <Text style={styles.label}>{delta}</Text> : null}
        </View>
      )
    }
    case 'kv':
      return (
        <View style={styles.stack}>
          {node.props.items.map(({ key, value }, index) => (
            <View key={index} accessible accessibilityLabel={`${key}, ${value}`}>
              <Text style={styles.label}>{key}</Text>
              <Text style={styles.value}>{value}</Text>
            </View>
          ))}
        </View>
      )
    case 'table':
      return <Table {...node.props} />
  }
}

function Children({
  nodes,
  style,
  itemStyle
}: {
  nodes: readonly ResourceViewNode[]
  style: object
  itemStyle?: object
}) {
  return (
    <View style={style}>
      {nodes.map((node, index) => (
        <View key={index} style={itemStyle}>
          <ResourceViewNodes node={node} />
        </View>
      ))}
    </View>
  )
}

/** Scrolls sideways, and a screen reader hears each row with its column names. */
function Table({ columns, rows }: { columns: string[]; rows: string[][] }) {
  return (
    <ScrollView horizontal>
      <View>
        <View style={styles.row} importantForAccessibility="no-hide-descendants">
          {columns.map((column, index) => (
            <Text key={index} style={[styles.cell, styles.label]}>
              {column}
            </Text>
          ))}
        </View>
        {rows.map((row, index) => (
          <View
            key={index}
            accessible
            accessibilityLabel={row.map((cell, at) => `${columns[at] ?? ''}: ${cell}`).join(', ')}
            style={[styles.row, styles.rowLine]}
          >
            {row.map((cell, at) => (
              <Text key={at} style={[styles.cell, styles.value]}>
                {cell}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

const styles = themedStyleSheet(() => ({
  stack: { gap: spacing.md },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  column: { flexGrow: 1, flexBasis: 140 },
  section: { gap: spacing.sm },
  heading: { fontSize: typography.bodySize, color: colors.textPrimary, fontWeight: '600' },
  callout: { fontSize: typography.bodySize, color: colors.textSecondary },
  stat: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel
  },
  label: { fontSize: typography.metaSize, color: colors.textSecondary },
  headline: { fontSize: typography.titleSize, color: colors.textPrimary, fontWeight: '600' },
  value: { fontSize: typography.bodySize, color: colors.textPrimary },
  row: { flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.sm },
  rowLine: { borderTopWidth: 1, borderTopColor: colors.borderSubtle },
  cell: { width: 140 }
}))
