import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import { hasPiDurableSavedWork } from './durable-saved-schedule'
import { piDurableHome } from './durable-session-storage'

type AgentRoster = {
  metadata: () => readonly { presentation?: { driver?: string } }[]
  subscribe: (listener: () => void) => () => void
}

/**
 * Builds the chat host as soon as an approved agent of this driver can go on with work it saved.
 * Without this a server that restarts would wait for its first client. A host with no such work is
 * left alone, so it costs nothing at startup.
 */
export function openChatsWithSavedWork(input: {
  stateDirectory: string
  openChatHost: () => Promise<void>
  roster?: AgentRoster
}): () => void {
  const { stateDirectory, openChatHost, roster = structuredAgentRoster } = input
  const report = (error: unknown) =>
    console.warn('[pi-durable] Saved work was not looked for at startup', error)
  let isDone = false
  const look = () => {
    const isRegistered = roster
      .metadata()
      .some(({ presentation }) => presentation?.driver === 'pi-durable')
    if (isDone || !isRegistered) {
      return
    }
    isDone = true
    unsubscribe()
    hasPiDurableSavedWork(piDurableHome(stateDirectory))
      .then((hasWork) => (hasWork ? openChatHost() : undefined))
      .catch(report)
  }
  const unsubscribe = roster.subscribe(look)
  look()
  return () => {
    isDone = true
    unsubscribe()
  }
}
