import { createHash } from 'node:crypto'

/** Names a journal item for readers that may not see the journal's own keys. */
export function evidenceId(kind: 'run' | 'report' | 'turn', itemId: string): string {
  return `${kind}:${createHash('sha256').update(itemId).digest('hex').slice(0, 24)}`
}
