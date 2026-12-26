import type { HarnessChat } from '../../pi/harness-bridge/chat-capabilities'
import type { OwnershipAction, OwnershipPlugin, OwnershipSource } from './ownership-source'
import { failedText, missingText } from './ownership-words'

type Called = { status: 'ok'; value: unknown } | { status: 'failed'; code: string; text: string }

/** One chat's calls to the Ownership plugin, each under the grant it has at that moment. */
export class OwnershipAccess {
  constructor(
    private readonly deps: {
      /** Null while a person has the module off. */
      source: () => OwnershipSource | null
      chat: HarnessChat
      /** The workspace as the plugin knows it. */
      workspaceId: string
    }
  ) {}

  async granted(): Promise<{ source: OwnershipSource; plugin: OwnershipPlugin } | null> {
    const source = this.deps.source()
    const standing = await source?.standing(this.deps.chat)
    return source && standing?.status === 'ready' ? { source, plugin: standing.plugin } : null
  }

  async missing(): Promise<string> {
    const standing = await this.deps.source()?.standing(this.deps.chat)
    return missingText(standing?.status === 'unavailable' ? standing.reason : 'not-enabled')
  }

  async call(action: OwnershipAction, input: Record<string, unknown>): Promise<Called> {
    const ready = await this.granted().catch(() => 'unknown' as const)
    if (ready === 'unknown') {
      return { status: 'failed', text: failedText('plugin_failed'), code: 'plugin_failed' }
    }
    if (!ready) {
      return { status: 'failed', text: await this.missing(), code: 'gone' }
    }
    const namesChange = action === 'ownership_status' || action === 'ownership_consult'
    const answer = await ready.source.call(this.deps.chat, ready.plugin, action, {
      ...(namesChange ? {} : { workspaceId: this.deps.workspaceId }),
      ...input
    })
    switch (answer.status) {
      case 'ok':
        return answer
      case 'gone':
        return { status: 'failed', text: missingText('not-granted'), code: answer.reason }
      case 'failed':
        return { status: 'failed', text: failedText(answer.code), code: answer.code }
    }
  }
}
