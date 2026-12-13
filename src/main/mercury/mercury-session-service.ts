// The host's Mercury sessions, one client per profile, over the host's single Mercury supervisor.
// Nothing here starts on boot or switches a supervisor's engine: a client exists only once a caller
// asks for a profile's chats, and quit detaches every session before the owners drain.

import { join } from 'node:path'
import type { MercuryPolicyGrant } from './mercury-execution-policy'
import { existingMercuryRuntimeManager, getMercuryRuntimeManager } from './mercury-managed-runtime'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from './mercury-profile-store'
import { MercurySessionClient } from './mercury-session-client'
import { MercurySessionStore } from './mercury-session-store'

export type MercurySessionServiceDeps = {
  /** The folder the Mercury supervisor keeps its profiles under. */
  mercuryRoot: string
  acquire: (ref: MercuryProfileRef) => Promise<MercuryOwnerLease>
}

export class MercurySessionService {
  private readonly clients = new Map<string, MercurySessionClient>()
  private closing: Promise<void> | null = null

  constructor(private readonly deps: MercurySessionServiceDeps) {}

  /** The client for one profile; its policy grant is fixed for the client's life. */
  client(ref: MercuryProfileRef, grant?: MercuryPolicyGrant): MercurySessionClient {
    if (this.closing) {
      throw new Error('Mercury sessions are shutting down.')
    }
    const key = mercuryProfileKey(ref)
    let client = this.clients.get(key)
    if (!client) {
      client = new MercurySessionClient({
        ref,
        acquire: this.deps.acquire,
        store: new MercurySessionStore(mercuryProfilePaths(this.deps.mercuryRoot, key).root),
        ...(grant ? { grant } : {})
      })
      this.clients.set(key, client)
    }
    return client
  }

  /** Saves every cursor and detaches; it cancels nothing, so admitted work settles on the owner. */
  shutdown(): Promise<void> {
    this.closing ??= Promise.all(
      [...this.clients.values()].map((client) =>
        client.shutdown().catch((error: unknown) => {
          console.warn('[mercury] a session client did not shut down cleanly:', error)
        })
      )
    ).then(() => {})
    return this.closing
  }
}

let service: MercurySessionService | null = null

/** The host's Mercury sessions, over the supervisor rooted in this Quirky profile's data folder. */
export function getMercurySessionService(dataDirectory: string): MercurySessionService {
  service ??= new MercurySessionService({
    mercuryRoot: join(dataDirectory, 'mercury'),
    acquire: (ref) => getMercuryRuntimeManager(dataDirectory).acquire(ref)
  })
  return service
}

/** Quit and quirkyd shutdown: sessions detach first, then the owners drain their admitted work. */
export async function shutdownMercury(): Promise<void> {
  await service?.shutdown()
  await existingMercuryRuntimeManager()?.shutdown()
}
