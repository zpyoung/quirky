// The host's Mercury sessions, one client per profile, over the host's single Mercury supervisor.
// Nothing here starts on boot or switches a supervisor's engine: a client exists only once a caller
// asks for a profile's chats, and quit detaches every session before the owners drain.

import { join } from 'node:path'
import type { MercuryChatBinder } from './mercury-chat-contract'
import { canonicalMercuryJson, type MercuryPolicyGrant } from './mercury-execution-policy'
import { existingMercuryRuntimeManager, getMercuryRuntimeManager } from './mercury-managed-runtime'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from './mercury-profile-store'
import { MercurySessionClient, type MercurySessionClientDeps } from './mercury-session-client'
import { MercurySessionStore } from './mercury-session-store'

export type MercurySessionServiceDeps = {
  /** The folder the Mercury supervisor keeps its profiles under. */
  mercuryRoot: string
  acquire: (ref: MercuryProfileRef) => Promise<MercuryOwnerLease>
  connect?: MercurySessionClientDeps['connect']
  onSpendMode?: MercurySessionClientDeps['onSpendMode']
  binder?: MercuryChatBinder
}

export class MercurySessionService {
  private readonly clients = new Map<string, MercurySessionClient>()
  private readonly stores = new Map<string, MercurySessionStore>()
  private readonly changing = new Map<string, Promise<MercurySessionClient>>()
  private closing: Promise<void> | null = null

  constructor(private readonly deps: MercurySessionServiceDeps) {}

  /** The client for one profile under `grant`, or under the grant it already has. A newer policy
   *  revision fences the client it replaces before the new one binds; an older or conflicting
   *  one at the same revision is refused. */
  async client(ref: MercuryProfileRef, grant?: MercuryPolicyGrant): Promise<MercurySessionClient> {
    const key = mercuryProfileKey(ref)
    const prior = this.changing.get(key)
    const next = (prior ?? Promise.resolve(null))
      .catch(() => null)
      .then(() => this.replace(key, ref, grant))
    this.changing.set(key, next)
    try {
      return await next
    } finally {
      if (this.changing.get(key) === next) {
        this.changing.delete(key)
      }
    }
  }

  /** Fences one profile's client for good before its store changes: its chats stop sending and
   *  saving, its holds go, and a later `client` for the same key starts from the record again. */
  async close(ref: MercuryProfileRef, reason: string): Promise<void> {
    const key = mercuryProfileKey(ref)
    await this.changing.get(key)?.catch(() => null)
    const existing = this.clients.get(key)
    this.clients.delete(key)
    this.stores.delete(key)
    await existing?.fence(reason)
  }

  /** Saves every cursor and detaches; it cancels nothing, so admitted work settles on the owner. */
  shutdown(): Promise<void> {
    this.closing ??= Promise.all(
      Array.from(this.clients.values(), (client) =>
        client.shutdown().catch((error: unknown) => {
          console.warn('[mercury] a session client did not shut down cleanly:', error)
        })
      )
    ).then(() => {})
    return this.closing
  }

  private async replace(
    key: string,
    ref: MercuryProfileRef,
    grant: MercuryPolicyGrant | undefined
  ): Promise<MercurySessionClient> {
    if (this.closing) {
      throw new Error('Mercury sessions are shutting down.')
    }
    const existing = this.clients.get(key)
    if (existing && (!grant || sameMercuryGrant(existing.grant, grant))) {
      return existing
    }
    if (existing && grant && grant.revision <= existing.grant.revision) {
      throw new Error(
        'A Mercury policy can only be replaced by a higher revision; Quirky kept the bound one.'
      )
    }
    await existing?.fence('policy_superseded')
    let store = this.stores.get(key)
    if (!store) {
      store = new MercurySessionStore(mercuryProfilePaths(this.deps.mercuryRoot, key).root)
      this.stores.set(key, store)
    }
    const client = new MercurySessionClient({
      ref,
      acquire: this.deps.acquire,
      store,
      ...(grant ? { grant } : {}),
      ...(this.deps.connect ? { connect: this.deps.connect } : {}),
      ...(this.deps.onSpendMode ? { onSpendMode: this.deps.onSpendMode } : {}),
      ...(this.deps.binder ? { binder: this.deps.binder } : {})
    })
    this.clients.set(key, client)
    // a successor reconciles what its predecessor left unsettled; an owner that can't start now
    // leaves that to the next attach
    await client.resumeRecorded().catch((error: unknown) => {
      console.warn('[mercury] recorded sessions could not be resumed yet:', error)
    })
    return client
  }
}

function sameMercuryGrant(a: MercuryPolicyGrant, b: MercuryPolicyGrant): boolean {
  return canonicalMercuryJson(a) === canonicalMercuryJson(b)
}

let service: MercurySessionService | null = null
let spendModeListener: MercurySessionClientDeps['onSpendMode'] = undefined

/** Where the host's profiles hear which owners meter their calls; bound once when they install. */
export function bindMercuryOwnerSpendMode(
  listener: NonNullable<MercurySessionClientDeps['onSpendMode']>
): void {
  spendModeListener = listener
}

/** The host's Mercury sessions, over the supervisor rooted in this Quirky profile's data folder. */
export function getMercurySessionService(dataDirectory: string): MercurySessionService {
  service ??= new MercurySessionService({
    mercuryRoot: join(dataDirectory, 'mercury'),
    acquire: (ref) => getMercuryRuntimeManager(dataDirectory).acquire(ref),
    onSpendMode: (ref, mode) => spendModeListener?.(ref, mode),
    binder: (input) => chatBinder?.(input) ?? Promise.resolve(null)
  })
  return service
}

let chatBinder: MercuryChatBinder | null = null

/** Sets how the host's Mercury chats plan each bind; Quirky's tool bridge sets it when it can serve. */
export function bindMercuryChatBinder(binder: MercuryChatBinder | null): void {
  chatBinder = binder
}

/** Quit and quirkyd shutdown: sessions detach first, then the owners drain their admitted work. */
export async function shutdownMercury(): Promise<void> {
  await service?.shutdown()
  await existingMercuryRuntimeManager()?.shutdown()
}
