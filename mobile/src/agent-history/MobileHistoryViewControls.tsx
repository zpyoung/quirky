import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { ArrowDownWideNarrow, Check, ListFilter } from 'lucide-react-native'
import {
  aiVaultAgentLabel,
  type AiVaultAgent,
  type AiVaultSort
} from '../../../src/shared/ai-vault-types'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { colors } from '../theme/mobile-theme'
import { styles } from './agent-history-styles'

export function MobileHistoryViewControls(props: {
  availableAgents: readonly AiVaultAgent[]
  agents: readonly AiVaultAgent[] | null
  sort: AiVaultSort
  onAgents: (agents: readonly AiVaultAgent[] | null) => void
  onSort: (sort: AiVaultSort) => void
}) {
  const [menu, setMenu] = useState<'agent' | 'sort' | null>(null)
  const label = props.agents === null ? 'All agents' : `${props.agents.length} selected`
  return (
    <>
      <Pressable
        style={styles.retryButton}
        onPress={() => setMenu('agent')}
        accessibilityRole="button"
        accessibilityLabel={`Filter by agent: ${label}`}
      >
        <ListFilter size={15} color={colors.textSecondary} />
        <Text style={styles.retryText} numberOfLines={1}>
          {label}
        </Text>
      </Pressable>
      <Pressable
        style={styles.retryButton}
        onPress={() => setMenu('sort')}
        accessibilityRole="button"
        accessibilityLabel={`Sort History: ${props.sort === 'updated' ? 'Last active' : 'Newest first'}`}
      >
        <ArrowDownWideNarrow size={15} color={colors.textSecondary} />
      </Pressable>
      <ActionSheetModal
        visible={menu !== null}
        title={menu === 'agent' ? 'Filter by agent' : 'Sort History'}
        onClose={() => setMenu(null)}
        actions={
          menu === 'agent'
            ? [
                {
                  label: 'All agents',
                  icon: props.agents === null ? Check : ListFilter,
                  onPress: () => props.onAgents(null)
                },
                ...props.availableAgents.map((agent) => ({
                  label: aiVaultAgentLabel(agent),
                  icon: props.agents?.includes(agent) ? Check : ListFilter,
                  skipAutoClose: true,
                  onPress: () =>
                    props.onAgents(
                      props.agents?.includes(agent)
                        ? props.agents.filter((selected) => selected !== agent)
                        : [...(props.agents ?? []), agent]
                    )
                }))
              ]
            : menu === 'sort'
              ? (
                  [
                    ['updated', 'Last active'],
                    ['created', 'Newest first']
                  ] as const
                ).map(([sort, name]) => ({
                  label: name,
                  icon: sort === props.sort ? Check : ArrowDownWideNarrow,
                  onPress: () => props.onSort(sort)
                }))
              : []
        }
      />
    </>
  )
}
