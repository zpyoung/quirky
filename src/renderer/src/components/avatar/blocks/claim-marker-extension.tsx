import { useMemo, useState, type ComponentPropsWithoutRef } from 'react'
import type { ExtraProps } from 'streamdown'
import type { ChatMarkdownExtension } from '../../chat/markdown'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { useAvatarChat } from './avatar-chat-context'
import { ClaimChip } from './ClaimChip'
import { useAvatarTerminalName } from './avatar-terminal-name'
import { useChatTurnEnv } from '../../native-chat/chat-turn-env-context'
import { parseExecutionHostId } from '../../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  CLAIM_PLACEHOLDER_PROPERTIES,
  CLAIM_PLACEHOLDER_TAG,
  createRemarkClaimMarkers
} from './claim-marker-syntax'

type DataProps = ComponentPropsWithoutRef<'data'> & ExtraProps

function newNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function attribute(props: DataProps, name: string): unknown {
  return name in props ? Reflect.get(props, name) : undefined
}

function TerminalName({
  id,
  children
}: {
  id: string
  children: React.ReactNode
}): React.JSX.Element {
  const { target } = useChatTurnEnv()
  const avatar = useAvatarChat()
  const sources = avatar?.state?.items.filter((item) => item.source.id.startsWith(id)) ?? []
  const source = sources.length === 1 ? sources[0] : undefined
  const host = parseExecutionHostId(source?.hostId ?? 'local')
  const readTarget: RuntimeClientTarget =
    host?.kind === 'runtime' ? { kind: 'environment', environmentId: host.environmentId } : target
  const name = useAvatarTerminalName(readTarget, source?.source.id ?? id)
  return <>{name ?? children}</>
}

function createExtension(nonce: string, turnId: string | null): ChatMarkdownExtension {
  function ClaimPlaceholder({ node: _node, children, ...props }: DataProps): React.JSX.Element {
    const kind = attribute(props, 'data-avatar-claim-kind')
    const id = attribute(props, 'data-avatar-claim-id')
    const before = attribute(props, 'data-avatar-claim-before')
    const after = attribute(props, 'data-avatar-claim-after')
    // only this reply's parser stamps the nonce, so raw html in the reply can't pose as a claim
    if (
      attribute(props, 'data-avatar-claim') !== nonce ||
      (kind !== 'checked' && kind !== 'relayed' && kind !== 'terminal') ||
      typeof id !== 'string'
    ) {
      return <>{children}</>
    }
    if (kind === 'terminal') {
      return <TerminalName id={id}>{children}</TerminalName>
    }
    return (
      <ClaimChip
        kind={kind}
        id={id}
        turnId={turnId}
        before={typeof before === 'string' ? before : ''}
        after={typeof after === 'string' ? after : ''}
      />
    )
  }
  return {
    remarkPlugins: [
      createRemarkClaimMarkers(
        nonce,
        getAgentCatalog().flatMap((agent) => [
          agent.id,
          agent.label,
          ...(agent.searchAliases ?? []),
          ...(agent.id === 'claude' ? ['Claude Code'] : [])
        ])
      )
    ],
    sanitize: {
      tagNames: [CLAIM_PLACEHOLDER_TAG],
      attributes: { [CLAIM_PLACEHOLDER_TAG]: [...CLAIM_PLACEHOLDER_PROPERTIES] }
    },
    components: { data: ClaimPlaceholder }
  }
}

/** Both extensions at once: parser plugins in order, components and sanitize allowances combined. */
export function mergeChatMarkdownExtensions(
  base: ChatMarkdownExtension,
  extra: ChatMarkdownExtension | null
): ChatMarkdownExtension {
  if (extra === null) {
    return base
  }
  const attributes = { ...base.sanitize.attributes }
  for (const [tag, names] of Object.entries(extra.sanitize.attributes)) {
    attributes[tag] = [...(attributes[tag] ?? []), ...names]
  }
  return {
    remarkPlugins: [...base.remarkPlugins, ...extra.remarkPlugins],
    components: { ...base.components, ...extra.components },
    sanitize: { tagNames: [...base.sanitize.tagNames, ...extra.sanitize.tagNames], attributes }
  }
}

/**
 * The markdown extension that draws claim markers in one avatar reply as `ClaimChip`s, or null
 * outside the avatar's chat, where markers stay text.
 */
export function useClaimMarkerExtension(turnId: string | null): ChatMarkdownExtension | null {
  const avatar = useAvatarChat()
  const [nonce] = useState(newNonce)
  const inAvatarChat = avatar !== null
  return useMemo(
    () => (inAvatarChat ? createExtension(nonce, turnId) : null),
    [inAvatarChat, nonce, turnId]
  )
}
