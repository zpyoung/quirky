import type { RuntimeTerminalRead } from './runtime-terminal-contracts'

/** Frozen selection implementation from d72e36487a4 for the CI-only compatibility comparison. */
export function claudeBashApprovalSelection(
  screen: Pick<RuntimeTerminalRead, 'tail' | 'draft'>,
  command: string
): { selected: number; deny: number } | null {
  const lines = screen.tail.filter((line) => line.trim() !== '')
  const question = lines.findLastIndex((line) => line.trim() === 'Do you want to proceed?')
  const heading = lines.findLastIndex((line) => line.trim() === 'Bash command')
  const footer = lines.at(-1)
  if (
    screen.draft?.trim() ||
    heading === -1 ||
    question === -1 ||
    heading >= question ||
    !footer ||
    !/tab to amend.*esc to cancel/i.test(footer) ||
    !claudePermissionDialogVisible(lines)
  ) {
    return null
  }
  // ink reflows commands and adds a gutter independently of terminal soft wraps
  const body = lines
    .slice(heading + 1, question)
    .join('\n')
    .replace(/^\s*│ ?/gm, '')
    .replace(/\s/g, '')
  const unwrapped = command.replace(/\s/g, '')
  if (!body.includes(unwrapped)) {
    return null
  }
  const rows = lines
    .slice(question + 1, -1)
    .map((line) => /^\s*(❯|›|>)?\s*(\d+)\.\s+(.+?)\s*$/.exec(line))
  if (rows.length < 2 || rows.some((row, index) => !row || Number(row[2]) !== index + 1)) {
    return null
  }
  const selected = rows.flatMap((row, index) => (row?.[1] ? [index] : []))
  const deny = rows.findIndex((row) => row?.[3] === 'No')
  if (rows[0]?.[3] !== 'Yes' || deny === -1 || deny !== rows.length - 1 || selected.length !== 1) {
    return null
  }
  return { selected: selected[0], deny }
}

/** Frozen visibility implementation from the same base. */
function claudePermissionDialogVisible(screen: readonly string[]): boolean {
  const lines = screen.filter((line) => line.trim()).slice(-14)
  return (
    lines.some((line) => /^\s*(?:[❯›>]\s*)?1\. Yes\s*$/.test(line)) &&
    lines.some((line) => /^\s*(?:[❯›>]\s*)?[234]\. No\s*$/.test(line)) &&
    lines.some((line) =>
      /esc to cancel|enter to select|automatically block this request/i.test(line)
    )
  )
}
