export type TerminalOrphanExecutionOwner = {
  connectionId: string | null
}

export function terminalOrphanExecutionOwnersEqual(
  expected: TerminalOrphanExecutionOwner,
  actual: TerminalOrphanExecutionOwner
): boolean {
  return expected.connectionId === actual.connectionId
}
