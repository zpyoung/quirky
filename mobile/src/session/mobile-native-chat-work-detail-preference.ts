import type { NativeChatWorkDetail } from '../../../src/shared/native-chat-appearance-settings'
import type { RpcClient } from '../transport/rpc-client'
import { optionalSettingsRead } from '../transport/settings-read-operations'

/** The serving host's Work detail from its `settings.get` projection, or null when the host
 *  predates the setting or sends a value this build does not know; the caller then keeps its
 *  own default. */
export function mobileChatWorkDetailFromSettings(settings: unknown): NativeChatWorkDetail | null {
  if (!settings || typeof settings !== 'object' || !('nativeChatWorkDetail' in settings)) {
    return null
  }
  const value = settings.nativeChatWorkDetail
  return value === 'compact' || value === 'detailed' ? value : null
}

/** Reads Work detail from the host serving the chat: null when the host answered without a value
 *  this build knows, undefined when the read failed and says nothing about the setting. */
export async function readMobileChatWorkDetail(
  client: RpcClient
): Promise<NativeChatWorkDetail | null | undefined> {
  try {
    const reply = await optionalSettingsRead.request(client, undefined, {
      timeoutMs: 2_000,
      budgetSpansConnect: true
    })
    const result = reply ? optionalSettingsRead.interpret(reply) : null
    return result?.accepted ? mobileChatWorkDetailFromSettings(result.value) : undefined
  } catch {
    return undefined
  }
}
