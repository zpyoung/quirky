import { useSyncExternalStore } from 'react'
import { BOTS_CAPABILITY } from '../../../src/shared/bots/bot-capability'
import { MERCURY_MIGRATION_CAPABILITY } from '../../../src/shared/mercury-migration'
import { MERCURY_CHANGES_CAPABILITY } from '../../../src/shared/mercury-changes'
import {
  MERCURY_LEARNING_CAPABILITY,
  MERCURY_LEARNING_PHONE_CAPABILITY
} from '../../../src/shared/mercury-learning'
import { MERCURY_PROFILES_CAPABILITY } from '../../../src/shared/mercury-profiles'

let botHosts: ReadonlySet<string> = new Set()
let mercuryHosts: ReadonlySet<string> = new Set()
let migrationHosts: ReadonlySet<string> = new Set()
let changeHosts: ReadonlySet<string> = new Set()
let learningHosts: ReadonlySet<string> = new Set()
let phoneLearningHosts: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function withHost(
  hosts: ReadonlySet<string>,
  hostId: string,
  serves: boolean
): ReadonlySet<string> {
  if (hosts.has(hostId) === serves) {
    return hosts
  }
  const next = new Set(hosts)
  if (serves) {
    next.add(hostId)
  } else {
    next.delete(hostId)
  }
  return next
}

export function recordBotsCapability(hostId: string, capabilities: readonly string[]): void {
  const bots = withHost(botHosts, hostId, capabilities.includes(BOTS_CAPABILITY))
  const mercury = withHost(mercuryHosts, hostId, capabilities.includes(MERCURY_PROFILES_CAPABILITY))
  const migration = withHost(
    migrationHosts,
    hostId,
    capabilities.includes(MERCURY_MIGRATION_CAPABILITY)
  )
  const changes = withHost(changeHosts, hostId, capabilities.includes(MERCURY_CHANGES_CAPABILITY))
  const learning = withHost(
    learningHosts,
    hostId,
    capabilities.includes(MERCURY_LEARNING_CAPABILITY)
  )
  const phoneLearning = withHost(
    phoneLearningHosts,
    hostId,
    capabilities.includes(MERCURY_LEARNING_PHONE_CAPABILITY)
  )
  if (
    bots === botHosts &&
    mercury === mercuryHosts &&
    migration === migrationHosts &&
    changes === changeHosts &&
    learning === learningHosts &&
    phoneLearning === phoneLearningHosts
  ) {
    return
  }
  botHosts = bots
  mercuryHosts = mercury
  migrationHosts = migration
  changeHosts = changes
  learningHosts = learning
  phoneLearningHosts = phoneLearning
  for (const listener of listeners) {
    listener()
  }
}

/** Whether a host runs its bots on Mercury profiles it reports; an older host never does. */
export function useMercuryProfilesHost(hostId: string): boolean {
  return useSyncExternalStore(subscribe, () => mercuryHosts).has(hostId)
}

/** Whether a host reports the move of its Avatar and Bots to Mercury; an older host never does. */
export function useMercuryMigrationHost(hostId: string): boolean {
  return useSyncExternalStore(subscribe, () => migrationHosts).has(hostId)
}

/** Whether a host keeps the Mercury proposal history; an older host never does. */
export function useMercuryChangesHost(hostId: string): boolean {
  return useSyncExternalStore(subscribe, () => changeHosts).has(hostId)
}

/** Whether a host serves its Mercury profiles' memory and skills; an older host never does. */
export function useMercuryLearningHost(hostId: string): boolean {
  return useSyncExternalStore(subscribe, () => learningHosts).has(hostId)
}

/** Whether a host lets this phone correct notes and restore or share skills; an older host
 *  never does. */
export function useMercuryLearningPhoneHost(hostId: string): boolean {
  return useSyncExternalStore(subscribe, () => phoneLearningHosts).has(hostId)
}

export function useBotsHostId(pairedHostIds: readonly string[]): string | null {
  const current = useSyncExternalStore(subscribe, () => botHosts)
  return pairedHostIds.find((hostId) => current.has(hostId)) ?? null
}
