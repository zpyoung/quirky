export type SpawnObserver = (command: string, args: readonly string[], blockMs: number) => void

let listener: SpawnObserver | null = null

export function setSpawnObserver(next: SpawnObserver | null): void {
  listener = next
}

export function hasSpawnObserver(): boolean {
  return listener !== null
}

export function notifySpawnObserver(
  command: string,
  args: readonly string[],
  blockMs: number
): void {
  listener?.(command, args, blockMs)
}
