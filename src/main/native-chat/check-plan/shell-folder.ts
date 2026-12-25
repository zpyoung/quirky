// Which folder a shell call ran in, as far as its row and the calls beside it say.

import { isRecord } from '../../../shared/agent-status-child-work-value-guards'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import { shellCommandOf } from '../agent-session-timeline/test-result-derivation'

const MOVES_SHELL = /(?:^|[;&|(\n])\s*(?:cd|pushd|popd)\b/

export function callFolder(input: unknown): string | undefined {
  const folder = isRecord(input) ? (input.cwd ?? input.workdir) : undefined
  return typeof folder === 'string' ? folder : undefined
}

/** Some agents keep one shell, so an earlier `cd` decides where a bare command runs. */
export function mayHaveMovedShell(
  journal: Pick<TurnObserverJournal, 'visitItemsWithLinkage'> | undefined,
  runItemId: string
): boolean {
  let moved = false
  journal?.visitItemsWithLinkage((itemId, _sequence, body) => {
    const command = body.kind === 'tool-call' && itemId !== runItemId ? shellCommandOf(body) : null
    moved ||= command !== null && MOVES_SHELL.test(command)
  })
  return moved
}
