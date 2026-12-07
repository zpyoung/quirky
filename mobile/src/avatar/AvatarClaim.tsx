import { createContext, useContext, useEffect, useState } from 'react'
import { StyleSheet, Text, type StyleProp, type TextStyle } from 'react-native'
import type { AvatarClaimMarker } from '../../../src/shared/avatar/avatar-envelopes'
import type { AvatarCheck, InboxItem } from '../../../src/shared/avatar/avatar-types'
import { formatPrCommentRelativeTime } from '../../../src/shared/pr-comment-time'
import type {
  ClaimMarkerEdges,
  MobileMarkdownClaimRender
} from '../components/mobile-markdown-inline'
import type { RpcClient } from '../transport/rpc-client'
import { colors } from '../theme/mobile-theme'
import { readAvatarCheck, readAvatarLogEntry } from './avatar-claim-reads'

/** Where the avatar's claims are read: its host, and the inbox items it last reported. */
export type AvatarClaimSource = { client: RpcClient | null; items: readonly InboxItem[] }

export const AvatarClaimSourceContext = createContext<AvatarClaimSource>({
  client: null,
  items: []
})

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The chip's words, all from Quirky's own read: label, state and when it was checked. */
export function checkedClaimText(check: AvatarCheck): string {
  return `${check.facts.label} · ${check.facts.state} · checked ${timeOf(check.at)}`
}

// a narrow no-break space ends the chip so the punctuation after it can't wrap onto its own line
function Chip({
  edges,
  testID,
  style,
  text
}: {
  edges: ClaimMarkerEdges
  testID: string
  style: StyleProp<TextStyle>
  text: string
}) {
  return (
    <Text>
      {edges.before}
      <Text testID={testID} style={style}>{`\u2009${text}\u202F`}</Text>
      {edges.after}
    </Text>
  )
}

function CheckedClaim({
  checkId,
  turnId,
  edges
}: {
  checkId: string
  turnId: string | null
  edges: ClaimMarkerEdges
}) {
  const { client } = useContext(AvatarClaimSourceContext)
  const [check, setCheck] = useState<AvatarCheck | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    void readAvatarCheck(client, checkId).then((read) => {
      if (live) {
        setCheck(read)
      }
    })
    return () => {
      live = false
    }
  }, [client, checkId])
  if (check === null || turnId === null || check.turnId !== turnId) {
    return edges.after ? <Text>{edges.after}</Text> : null
  }
  return (
    <Chip
      edges={edges}
      testID="avatar-claim-checked"
      style={[styles.chip, styles.checked]}
      text={`✓ ${checkedClaimText(check)}`}
    />
  )
}

function RelayedClaim({ id, edges }: { id: string; edges: ClaimMarkerEdges }) {
  const { client, items } = useContext(AvatarClaimSourceContext)
  const item = items.find((candidate) => candidate.id === id)
  const [entry, setEntry] = useState<{ source: string; at: number } | null>(null)
  const [renderedAt] = useState(Date.now)
  useEffect(() => {
    if (item || !client) {
      return
    }
    let live = true
    void readAvatarLogEntry(client, id).then((read) => {
      if (live && read?.target) {
        setEntry({ source: read.target.id, at: read.at })
      }
    })
    return () => {
      live = false
    }
  }, [client, id, item])
  const cited = item ? { source: item.source.id, at: item.createdAt } : entry
  if (cited === null) {
    return edges.after ? <Text>{edges.after}</Text> : null
  }
  const age = formatPrCommentRelativeTime(new Date(cited.at).toISOString(), renderedAt)
  return (
    <Chip
      edges={edges}
      testID="avatar-claim-relayed"
      style={[styles.chip, styles.relayed]}
      text={`per ${cited.source} · ${age}`}
    />
  )
}

const renders = new Map<string | null, MobileMarkdownClaimRender>()

/**
 * Draws the avatar's claim markers in one reply. A checked chip shows only for a check Quirky
 * recorded in the reply's own turn, in the check's words; a relayed one names the inbox item or log
 * entry it cites. A marker that resolves to neither is left out, so the prose reads plain and never
 * shows marker syntax. Stable per turn, as memoized markdown needs.
 */
export function avatarClaimRender(turnId: string | null): MobileMarkdownClaimRender {
  let render = renders.get(turnId)
  if (render === undefined) {
    render = (marker: AvatarClaimMarker, key: string, edges: ClaimMarkerEdges) =>
      marker.kind === 'checked' ? (
        <CheckedClaim key={key} checkId={marker.id} turnId={turnId} edges={edges} />
      ) : (
        <RelayedClaim key={key} id={marker.id} edges={edges} />
      )
    renders.set(turnId, render)
  }
  return render
}

const styles = StyleSheet.create({
  chip: { backgroundColor: colors.bgRaised },
  checked: { color: colors.statusGreen },
  relayed: { color: colors.textSecondary }
})
