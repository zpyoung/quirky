type Destination = { tabId: string; generation: string }
type Receiver = { generation: string; send: (command: string) => void }
const frames = new Map<string, Receiver>()
let pending: (Destination & { command: string; expires: number }) | undefined

// Only the most recent navigation can be waiting for a newly opened tab.
export function navigatePluginPanel(destination: Destination, command: string): void {
  pending = undefined
  const frame = frames.get(destination.tabId)
  if (frame?.generation === destination.generation) {
    frame.send(command)
    return
  }
  pending = { ...destination, command, expires: Date.now() + 15000 }
}

export function attachPanelNavigation(
  { tabId, generation }: Destination,
  send: (command: string) => void
) {
  const frame = { generation, send }
  frames.set(tabId, frame)
  if (pending?.tabId === tabId && pending.generation === generation) {
    const { command, expires } = pending
    pending = undefined
    if (Date.now() < expires) {
      send(command)
    }
  }
  return () => {
    if (frames.get(tabId) === frame) {
      frames.delete(tabId)
    }
  }
}
