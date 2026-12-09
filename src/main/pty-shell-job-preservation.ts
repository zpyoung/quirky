import type { DescendantSnapshot } from './pty-descendant-termination'
import type { ProcessTableRow } from './pty-process-table-parser'

/** The shell under a login(1) root is its only child; several children leave the shell ambiguous. */
export function findLoginShellRow(snapshot: DescendantSnapshot): ProcessTableRow | undefined {
  const children = snapshot.descendants.filter((row) => row.ppid === snapshot.root?.pid)
  return children.length === 1 ? children[0] : undefined
}

/** Graceful plain-shell close leaves nohup/disown jobs to the shell's SIGHUP, as any terminal does.
 *  Only background groups the shell itself leads qualify; agent-made groups (Codex MCP servers) are still swept. */
export function excludeShellBackgroundJobs(
  snapshot: DescendantSnapshot,
  shellIsRootChild: boolean
): DescendantSnapshot {
  let shell = { pid: snapshot.root?.pid, pgid: snapshot.rootPgid }
  if (shellIsRootChild) {
    const loginShell = findLoginShellRow(snapshot)
    // without one unambiguous shell, sweep everything rather than guess
    if (!loginShell) {
      return snapshot
    }
    shell = loginShell
  }
  const shellJobPgids = new Set(
    snapshot.descendants
      .filter(
        (row) =>
          row.pid === row.pgid &&
          row.ppid === shell.pid &&
          row.pgid !== shell.pgid &&
          row.pgid !== snapshot.rootPgid &&
          (row.tpgid ?? 0) > 0 &&
          row.pgid !== row.tpgid
      )
      .map((row) => row.pgid)
  )
  if (shellJobPgids.size === 0) {
    return snapshot
  }
  return {
    ...snapshot,
    descendants: snapshot.descendants.filter((row) => !shellJobPgids.has(row.pgid))
  }
}
