// The format a peer's debate check turn answers in, and its parser. The check brief tells the peer
// this format exactly; anything else is `unparsed`.

export type DebateCheckReply =
  | { kind: 'confirm' }
  | { kind: 'disputes'; points: string[] }
  | { kind: 'unparsed' }

const CONFIRM = /^CONFIRM\.?$/i
const DISPUTE = /^DISPUTE:\s*(.+)$/i

export function parseDebateCheckReply(text: string): DebateCheckReply {
  const lines = text.split(/\r?\n/).map((line) => line.trim())
  const first = lines.find((line) => line.length > 0)
  if (first !== undefined && CONFIRM.test(first)) {
    return { kind: 'confirm' }
  }
  const points = lines.flatMap((line) => {
    const point = DISPUTE.exec(line)?.[1]?.trim()
    return point ? [point] : []
  })
  return points.length > 0 ? { kind: 'disputes', points } : { kind: 'unparsed' }
}
