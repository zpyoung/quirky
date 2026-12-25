export type ReportedToolsVerdict = { ok: true } | { ok: false; extra: string[]; missing: string[] }

/** Whether the tools Claude's `system/init` reports are exactly `expected`. A missing or malformed
 *  list fails, as does any extra tool. */
export function verifyReportedTools(
  expected: readonly string[],
  reported: unknown
): ReportedToolsVerdict {
  if (!Array.isArray(reported)) {
    return { ok: false, extra: [], missing: [...expected] }
  }
  const names = reported.filter((name): name is string => typeof name === 'string')
  const extra = names.filter((name) => !expected.includes(name))
  if (names.length !== reported.length) {
    extra.push('<non-string tool entry>')
  }
  const missing = expected.filter((name) => !names.includes(name))
  return extra.length === 0 && missing.length === 0 ? { ok: true } : { ok: false, extra, missing }
}

/** Subagents report inits of their own, and hooks run before the first one. */
export function isRootInitFrame(message: Record<string, unknown>): boolean {
  return (
    message.type === 'system' &&
    message.subtype === 'init' &&
    typeof message.parent_tool_use_id !== 'string'
  )
}

/** What this frame reports beyond `allowed`, in words, or null. A tool that is missing is no
 *  problem, a list that can't be read is. */
export function reportedToolsProblem(
  allowed: readonly string[],
  message: Record<string, unknown>
): string | null {
  if (!isRootInitFrame(message)) {
    return null
  }
  const verdict = verifyReportedTools(allowed, message.tools)
  if (verdict.ok || (Array.isArray(message.tools) && verdict.extra.length === 0)) {
    return null
  }
  return verdict.extra.length > 0
    ? `Claude reports more tools than this chat may have: ${verdict.extra.join(', ')}`
    : 'Claude does not report the tools of this chat.'
}
