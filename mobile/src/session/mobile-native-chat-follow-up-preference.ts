import type { RpcClient } from '../transport/rpc-client'
import { optionalSettingsRead } from '../transport/settings-read-operations'

export type MobileChatFollowUpIntent = 'queue' | 'steer'

export async function readMobileChatQueuePreference(client: RpcClient): Promise<boolean> {
  const reply = await optionalSettingsRead
    .request(client, undefined, {
      timeoutMs: 2_000,
      budgetSpansConnect: true
    })
    .catch(() => null)
  const result = reply ? optionalSettingsRead.interpret(reply) : null
  const settings = result?.accepted ? result.value : null
  return (
    !settings ||
    typeof settings !== 'object' ||
    !('nativeChatQueueFollowUps' in settings) ||
    settings.nativeChatQueueFollowUps !== false
  )
}
