/** Whether Claude's live screen shows the Yes/No tool-permission dialog, not a plan or question. */
export function claudePermissionDialogVisible(screen: readonly string[]): boolean {
  const lines = screen.filter((line) => line.trim()).slice(-14)
  return (
    lines.some((line) => /^\s*(?:❯\s*)?1\. Yes\s*$/.test(line)) &&
    lines.some((line) => /^\s*(?:❯\s*)?[23]\. No\s*$/.test(line)) &&
    lines.some((line) =>
      /esc to cancel|enter to select|automatically block this request/i.test(line)
    )
  )
}

/** Positive execution evidence below a dismissed permission dialog; a blank repaint proves nothing. */
export function claudePermissionWorkResumed(screen: readonly string[]): boolean {
  if (claudePermissionDialogVisible(screen)) {
    return false
  }
  const lines = screen
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-12)
  return (
    lines.some((line) => /^[✢✳✶✻✽*·]\s+.+(?:…|\.{3})\s+\(\d/.test(line)) &&
    lines.some((line) => /\(ctrl\+b to run in background\)|esc to interrupt/i.test(line))
  )
}
