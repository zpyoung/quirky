import { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { chatMcpServers, type McpHostList } from '../../../src/shared/mcp-servers/mcp-servers'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

type State = { kind: 'closed' | 'loading' | 'failed' } | { kind: 'open'; list: McpHostList }

export function MobileChatHostMcp({
  client,
  agent,
  worktreeId,
  openRequest
}: {
  client: RpcClient
  agent: string
  worktreeId: string
  openRequest?: object
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [state, setState] = useState<State>({ kind: 'closed' })
  const loading = useRef(false)
  const load = useCallback(async (): Promise<void> => {
    if (loading.current) {
      return
    }
    loading.current = true
    setState({ kind: 'loading' })
    try {
      setState({
        kind: 'open',
        list: await callAgentSession<McpHostList>(client, 'mcpServers.list', undefined)
      })
    } catch {
      setState({ kind: 'failed' })
    } finally {
      loading.current = false
    }
  }, [client])
  useEffect(() => {
    if (openRequest) {
      void load()
    }
  }, [load, openRequest])
  const names =
    state.kind === 'open'
      ? chatMcpServers(state.list, agent, worktreeId).map(({ name }) => name)
      : []
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: state.kind === 'open', busy: state.kind === 'loading' }}
        disabled={state.kind === 'loading'}
        onPress={() => {
          if (state.kind === 'open') {
            setState({ kind: 'closed' })
          } else {
            void load()
          }
        }}
      >
        <Text style={styles.title}>
          {state.kind === 'failed'
            ? t('session.chat.mcp.retry', 'Retry loading MCP servers')
            : t('session.chat.mcp.title', 'MCP Servers')}
        </Text>
      </Pressable>
      {state.kind === 'open' ? (
        <Text style={styles.detail} accessibilityLiveRegion="polite">
          {names.length === 0
            ? t('session.chat.mcp.empty', 'No host MCP servers are enabled for this chat.')
            : names.join(', ')}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: { paddingHorizontal: spacing.md },
  title: { color: colors.textPrimary, fontSize: typography.bodySize, paddingVertical: spacing.sm },
  detail: { color: colors.textSecondary, fontSize: typography.bodySize, paddingBottom: spacing.sm }
}))
