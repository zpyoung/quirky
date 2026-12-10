import { useEffect, useState } from 'react'
import { Alert, Pressable, Text } from 'react-native'
import { Undo2 } from 'lucide-react-native'
import {
  AgentSessionRewindUndoResultSchema,
  type AgentSessionRewindUndoParams
} from '../../../src/shared/agent-session-rewind'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc-client'

export type MobileRewindUndoSource = { client: RpcClient; sessionId: string; epoch: string }

const rewindUndo = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.undo-rewind',
    method: 'agentSession.undoRewind',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('native-chat-rewind-undo', AgentSessionRewindUndoResultSchema)
  })
)

async function requestUndo(source: MobileRewindUndoSource, action: AgentSessionRewindUndoParams) {
  const response = await rewindUndo.request(source.client, action, {
    timeoutMs: 15_000,
    budgetSpansConnect: true
  })
  return rewindUndo.interpret(response)
}

export function MobileNativeChatUndoRewind({
  source,
  busy
}: {
  source: MobileRewindUndoSource
  busy: boolean
}): React.JSX.Element | null {
  useMobileColorScheme()
  const [operationId, setOperationId] = useState<string | null>(null)
  const [undoing, setUndoing] = useState(false)
  useEffect(() => {
    if (busy) {
      return
    }
    let active = true
    void requestUndo(source, { sessionId: source.sessionId, action: 'status' })
      .then((result) => {
        if (active) {
          setOperationId(result?.ok ? result.operationId : null)
        }
      })
      .catch(() => {
        if (active) {
          setOperationId(null)
        }
      })
    return () => {
      active = false
    }
  }, [busy, source])
  if (!operationId || busy) {
    return null
  }
  const undo = async () => {
    setUndoing(true)
    try {
      const result = await requestUndo(source, {
        sessionId: source.sessionId,
        action: 'restore',
        operationId
      })
      if (result?.ok) {
        setOperationId(null)
        return
      }
      Alert.alert(
        'Could not undo the chat rewind',
        result?.reason === 'busy'
          ? 'Wait for the current turn to finish.'
          : 'This rewind is no longer available to undo.'
      )
    } catch {
      Alert.alert('Could not undo the chat rewind')
    } finally {
      setUndoing(false)
    }
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: undoing }}
      disabled={undoing}
      onPress={() => void undo()}
      style={styles.action}
    >
      <Undo2 size={14} color={colors.textMuted} />
      <Text style={styles.label}>Undo chat rewind</Text>
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    padding: spacing.sm
  },
  label: { fontSize: typography.metaSize, color: colors.textPrimary }
}))
