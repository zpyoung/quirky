import { useEffect, useState } from 'react'
import { BadgeCheck, MessageSquareQuote } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { AvatarCheck } from '../../../../../shared/avatar/avatar-types'
import type { AvatarCheckGetResult } from '../../../../../shared/rpc-contract/avatar-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { parseExecutionHostId } from '../../../../../shared/execution-host'
import { useChatTurnEnv } from '../../native-chat/chat-turn-env-context'
import { useAvatarChat } from './avatar-chat-context'
import type { ClaimMarkerKind } from './claim-marker-syntax'
import { useAvatarTerminalName } from './avatar-terminal-name'

// a check never changes once written, so one read per id serves every chip that cites it
const checkReads = new Map<string, Promise<AvatarCheck | null>>()

function readCheck(target: RuntimeClientTarget, checkId: string): Promise<AvatarCheck | null> {
  const key = `${target.kind === 'environment' ? target.environmentId : 'local'}:${checkId}`
  let read = checkReads.get(key)
  if (read === undefined) {
    read = callRuntimeRpc<AvatarCheckGetResult>(target, 'avatar.checkGet', { checkId }).then(
      (result) => result.check,
      () => {
        checkReads.delete(key)
        return null
      }
    )
    checkReads.set(key, read)
  }
  return read
}

/** Drops cached check reads; for tests. */
export function resetClaimChipReads(): void {
  checkReads.clear()
}

const WRAPPING_CHIP =
  'mx-0.5 max-w-full justify-start text-left align-baseline whitespace-normal [overflow-wrap:anywhere]'

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The chip's words, all from Quirky's own read: label, state and when it was checked. */
export function checkedChipText(check: AvatarCheck): string {
  return translate(
    'components.avatar.blocks.claim.checked',
    '{{label}} · {{state}} · checked {{time}}',
    { label: check.facts.label, state: check.facts.state, time: timeOf(check.at) }
  )
}

type ChipEdges = { before: string; after: string }

/** A drawn chip with its edges; the punctuation after it stays on the chip's line. */
function WithEdges({
  edges,
  children
}: {
  edges: ChipEdges
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {edges.before}
      <span className="whitespace-nowrap">
        {children}
        {edges.after}
      </span>
    </>
  )
}

function CheckedChip({
  checkId,
  turnId,
  edges
}: {
  checkId: string
  turnId: string | null
  edges: ChipEdges
}): React.JSX.Element {
  const { target } = useChatTurnEnv()
  const [check, setCheck] = useState<AvatarCheck | null>(null)
  useEffect(() => {
    let live = true
    void readCheck(target, checkId).then((read) => {
      if (live) {
        setCheck(read)
      }
    })
    return () => {
      live = false
    }
  }, [target, checkId])
  if (check === null || turnId === null || check.turnId !== turnId) {
    return <>{edges.after}</>
  }
  return (
    <WithEdges edges={edges}>
      <Badge
        variant="outline"
        data-avatar-claim="checked"
        className={WRAPPING_CHIP}
        {...(check.facts.detail ? { title: check.facts.detail } : {})}
      >
        <BadgeCheck aria-hidden="true" className="text-primary" />
        {checkedChipText(check)}
      </Badge>
    </WithEdges>
  )
}

function RelayedChip({ id, edges }: { id: string; edges: ChipEdges }): React.JSX.Element {
  const feed = useAvatarChat()
  const [renderedAt] = useState(Date.now)
  const item = feed?.state?.items.find((candidate) => candidate.id === id)
  const entry = item ? undefined : feed?.log.find((candidate) => candidate.id === id)
  const source = item ? item.source.id : (entry?.target?.id ?? null)
  const at = item?.createdAt ?? entry?.at
  const { target } = useChatTurnEnv()
  const host = parseExecutionHostId(item?.hostId ?? entry?.target?.hostId ?? 'local')
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const readTarget: RuntimeClientTarget = environmentId
    ? { kind: 'environment', environmentId }
    : target
  const terminalName = useAvatarTerminalName(readTarget, source)
  const sourceName = source?.startsWith('term_')
    ? (terminalName ?? translate('components.avatar.blocks.claim.agent', 'Agent'))
    : source
  if (sourceName === null || at === undefined) {
    return <>{edges.after}</>
  }
  return (
    <WithEdges edges={edges}>
      <Badge variant="secondary" data-avatar-claim="relayed" className={WRAPPING_CHIP}>
        <MessageSquareQuote aria-hidden="true" />
        {translate('components.avatar.blocks.claim.relayed', 'per {{source}} · {{age}}', {
          source: sourceName,
          age: formatUiRelativeTime(at - renderedAt)
        })}
      </Badge>
    </WithEdges>
  )
}

/**
 * A claim marker in the avatar's prose. `checked` draws a chip only from a check Quirky recorded in
 * the same turn, and its words come from the check's facts, never the avatar's; `relayed` names
 * the inbox item or log entry it cites. A marker that resolves to neither renders nothing, so its
 * syntax never shows and the prose around it stays plain.
 */
export function ClaimChip({
  kind,
  id,
  turnId,
  before = '',
  after = ''
}: {
  kind: ClaimMarkerKind
  id: string
  turnId: string | null
  /** Spaces before the marker, drawn only with a chip. */
  before?: string
  /** Punctuation right after the marker, always drawn, kept on the chip's line. */
  after?: string
}): React.JSX.Element {
  const edges = { before, after }
  return kind === 'checked' ? (
    <CheckedChip checkId={id} turnId={turnId} edges={edges} />
  ) : (
    <RelayedChip id={id} edges={edges} />
  )
}
