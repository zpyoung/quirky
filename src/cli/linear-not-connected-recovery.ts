import type { RemoteServerSelection } from './remote-server-selection'

export function linearConnectCommand(serverFlag?: string): string {
  return `printf %s "$LINEAR_API_KEY" | quirky linear connect${serverFlag ? ` ${serverFlag}` : ''}`
}

/** The runtime cannot know how this shell addressed it, so only the CLI can name the server and the exact connect command. */
export function linearNotConnectedRecovery(
  server: RemoteServerSelection | undefined
): { nextSteps: string[] } | undefined {
  if (!server) {
    return undefined
  }
  return {
    nextSteps: [
      `This command ran on the paired Quirky server selected by ${server.label}, which keeps its own Linear connection. Connect it there: ${linearConnectCommand(server.flag)}`
    ]
  }
}
