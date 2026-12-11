export type ProcessTreeKillScope = 'win-taskkill-tree' | 'posix-process-group'
export type ProcessTreeKill = { pid: number; site: string; scope: ProcessTreeKillScope }

type Gate = (kill: ProcessTreeKill) => boolean
let policy: Gate | null = null

export function setProcessTreeKillGate(next: Gate | null): void {
  policy = next
}

export function admitProcessTreeKill(kill: ProcessTreeKill): boolean {
  try {
    const admitted = policy?.(kill)
    if (admitted != null) {
      return admitted
    }
  } catch {}
  return true
}
