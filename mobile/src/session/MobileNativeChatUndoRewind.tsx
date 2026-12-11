import { useEffect, useState } from 'react'
import { Alert, Pressable, Text } from 'react-native'
import { Redo2, Undo2 } from 'lucide-react-native'
import {
  agentSessionRewindFields,
  type AgentSessionRewindResult,
  AgentSessionRewindUndoResultSchema,
  type AgentSessionRewindUndoParams
} from '../../../src/shared/agent-session-rewind'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc-client'
import type { AgentSessionRewindRedoOffer } from '../../../src/shared/agent-session-rewind-redo'
import { requestStructuredAgentSessionMutation } from './mobile-structured-agent-session-rpc'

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
  const [redoOffer, setRedoOffer] = useState<{
    client: RpcClient
    sessionId: string
    offer: AgentSessionRewindRedoOffer
  } | null>(null)
  const redo =
    redoOffer?.client === source.client &&
    redoOffer.sessionId === source.sessionId &&
    redoOffer.offer.expectedEpoch === source.epoch
      ? redoOffer.offer
      : null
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
  if ((!operationId && !redo) || busy) {
    return null
  }
  const act = async () => {
    setUndoing(true)
    try {
      if (redo) {
        const result = await requestStructuredAgentSessionMutation<AgentSessionRewindResult>({
          client: source.client,
          method: 'agentSession.rewind',
          fingerprintMethod: 'agentSession.rewind',
          sessionId: source.sessionId,
          expectedRuntimeFence: redo.fence,
          fields: agentSessionRewindFields(redo)
        })
        if (result.status === 'accepted') {
          setRedoOffer(null)
        } else {
          Alert.alert('Could not redo the chat rewind', 'Check the chat before trying again.')
        }
        return
      }
      if (!operationId) {
        return
      }
      const result = await requestUndo(source, {
        sessionId: source.sessionId,
        action: 'restore',
        operationId
      })
      if (result?.ok) {
        setOperationId(null)
        setRedoOffer(
          result.redo && !result.redo.restoreFiles
            ? { client: source.client, sessionId: source.sessionId, offer: result.redo }
            : null
        )
        return
      }
      Alert.alert(
        'Could not undo the chat rewind',
        result?.reason === 'busy'
          ? 'Wait for the current turn to finish.'
          : 'This rewind is no longer available to undo.'
      )
    } catch {
      Alert.alert(redo ? 'Could not redo the chat rewind' : 'Could not undo the chat rewind')
    } finally {
      setUndoing(false)
    }
  }
  const Icon = redo ? Redo2 : Undo2
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: undoing }}
      disabled={undoing}
      onPress={() => void act()}
      style={styles.action}
    >
      <Icon size={14} color={colors.textMuted} />
      <Text style={styles.label}>{redo ? 'Redo chat rewind' : 'Undo chat rewind'}</Text>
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
