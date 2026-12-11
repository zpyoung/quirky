export type RemovedOrchestrationWork = {
  tasks: number
  dispatches: number
  recent: { id: string; kind: 'task' | 'dispatch'; removedAt: string }[]
}
