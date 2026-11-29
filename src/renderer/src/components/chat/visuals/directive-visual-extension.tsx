import { useMemo, useState, type ComponentPropsWithoutRef } from 'react'
import type { ExtraProps } from 'streamdown'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH,
  isNativeChatVisualFileName
} from '../../../../../shared/native-chat-visual-directive'
import type { ChatMarkdownExtension } from '../markdown'
import { DirectiveVisual } from './DirectiveVisual'
import {
  DIRECTIVE_VISUAL_PLACEHOLDER_PROPERTIES,
  createRemarkDirectiveVisuals,
  type DirectiveVisualClaims
} from './directive-visual-syntax'

/** The chat a reply belongs to: where its visuals are read and which workspace opens them. */
export type DirectiveVisualOwner = {
  target: RuntimeClientTarget
  sessionId: string
  worktreeId: string | null
}

type DivProps = ComponentPropsWithoutRef<'div'> & ExtraProps

function placeholderAttributes(props: DivProps): { nonce: unknown; file: unknown; title: unknown } {
  return {
    nonce: 'data-quirky-visual' in props ? props['data-quirky-visual'] : undefined,
    file: 'data-quirky-visual-file' in props ? props['data-quirky-visual-file'] : undefined,
    title: 'data-quirky-visual-title' in props ? props['data-quirky-visual-title'] : undefined
  }
}

function newNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function createExtension(
  owner: DirectiveVisualOwner,
  nonce: string,
  claims: DirectiveVisualClaims
): ChatMarkdownExtension {
  function VisualPlaceholder({ node: _node, ...props }: DivProps): React.JSX.Element {
    const { nonce: placeholderNonce, file, title } = placeholderAttributes(props)
    // only the parser's own placeholders carry this message's nonce; the fields are re-checked anyway
    if (
      placeholderNonce !== nonce ||
      typeof file !== 'string' ||
      !isNativeChatVisualFileName(file) ||
      (title !== undefined &&
        (typeof title !== 'string' || title.length > NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH))
    ) {
      return <div {...props} />
    }
    return (
      <DirectiveVisual
        owner={owner}
        file={file}
        title={typeof title === 'string' && title.length > 0 ? title : null}
      />
    )
  }
  return {
    remarkPlugins: [[createRemarkDirectiveVisuals, { nonce, claims }]],
    sanitize: {
      tagNames: ['div'],
      attributes: { div: [...DIRECTIVE_VISUAL_PLACEHOLDER_PROPERTIES] }
    },
    components: { div: VisualPlaceholder }
  }
}

/**
 * The markdown extension that turns `::quirky-visual` lines of one assistant reply into inline
 * visuals. Stable for the reply's lifetime, so a mounted visual keeps its frame while the reply
 * streams.
 */
export function useDirectiveVisualExtension(owner: DirectiveVisualOwner): ChatMarkdownExtension {
  const [identity] = useState(() => ({ nonce: newNonce(), claims: new Set<string>() }))
  const environmentId = owner.target.kind === 'environment' ? owner.target.environmentId : null
  const { sessionId, worktreeId } = owner
  return useMemo(
    () =>
      createExtension(
        {
          target:
            environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
          sessionId,
          worktreeId
        },
        identity.nonce,
        identity.claims
      ),
    [environmentId, identity, sessionId, worktreeId]
  )
}
