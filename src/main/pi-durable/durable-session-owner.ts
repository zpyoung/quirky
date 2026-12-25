import { compareSemverVersions } from '../../shared/app-version'
import { providerDiagnostic, withProviderDiagnostic } from '../../shared/agent-session-failure'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { thisProcess } from '../runtime/self-named-process'
import type { PiDurableSessionStorage } from './durable-session-storage'
import { readPiDurableWorkerProcess } from './durable-worker-exit'

const OWNER_VARIABLE = 'QUIRKY_PI_DURABLE_OWNER'
/** An older worker opens a session without asking who owns it. */
const FIRST_OWNING_WORKER = '0.1.2'

/** What names this host's data for good: both ids outlive a restart, a move and an update. */
export type PiDurableHostIdentity = { hostId: string; profileId: string }

/**
 * Who opens a saved session. In the environment and not the arguments, because an older worker
 * refuses arguments it does not know and never looks at this.
 */
export function piDurableOwnerEnvironment(
  { hostId, profileId }: PiDurableHostIdentity,
  { conversation }: Pick<PiDurableSessionStorage, 'conversation'>,
  owner: { agent: string; sessionId: string; fence: number }
): Record<string, string> {
  const { agent, sessionId, fence } = owner
  const identity = { host: hostId, profile: profileId, agent, session: sessionId, conversation }
  return { [OWNER_VARIABLE]: JSON.stringify({ fence, identity, host: thisProcess() }) }
}

export function piDurableRefusal(message: string): AgentSessionAcquisitionRefusal {
  return withProviderDiagnostic(
    new AgentSessionAcquisitionRefusal(message),
    providerDiagnostic(message, 'person')
  )
}

/** Asked before the program runs at all: an older one would open the session and change it. */
export async function refuseOlderPiDurableWorker(
  storage: PiDurableSessionStorage,
  version: string | null
): Promise<void> {
  const isOlder = version !== null && compareSemverVersions(version, FIRST_OWNING_WORKER) < 0
  if (isOlder && (await readPiDurableWorkerProcess(storage))) {
    throw piDurableRefusal(
      `This chat was saved by a newer version of the Pi Durable plugin than ${version}, which is installed. Update the plugin to go on. Nothing in the chat was changed.`
    )
  }
}
