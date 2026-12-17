type Root = 'A' | 'B'
export type LabDriver = Awaited<ReturnType<typeof startLab>>
export type LabResult = Result
type Result = {
  status: 'ok' | 'error' | 'stale'
  detail?: string
  timing?: { writeAt: number; compileEndAt: number; submittedAt: number; ackedAt: number }
}
export function startLab(directory: string): Promise<{
  attach(root: Root, id: string): Promise<Result>
  save(root: Root, id: string, text: string, delay?: number | Promise<void>): Promise<Result>
  rollback(id: string): Promise<Result>
  detach(id: string): Promise<Result>
  probe(root: Root, parentId: string, otherRoot: Root, childId: string): Promise<void>
  close(): Promise<void>
}>
