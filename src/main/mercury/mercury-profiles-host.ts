// The host's Mercury profiles: one registry, one sealed credential store, one loopback relay and
// one spend gate, rooted beside the profile stores and bound into the host's Mercury supervisor.

import { basename, join } from 'node:path'
import {
  MERCURY_PROFILES_CAPABILITY,
  type MercuryRuntimeAvailability
} from '../../shared/mercury-profiles'
import { MERCURY_MIGRATION_CAPABILITY } from '../../shared/mercury-migration'
import { getAppEnvironment } from '../../shared/app-environment'
import { MERCURY_QUALIFIED_RELEASE } from './mercury-qualified-release'
import {
  bindMercuryProfileHooks,
  currentMercuryHost,
  getMercuryRuntimeManager
} from './mercury-managed-runtime'
import { MercuryMessagesRelay } from './mercury-messages-relay'
import { mercuryProfileKey, mercuryProfilePaths } from './mercury-profile-store'
import { countUnsettledAdmissions } from './mercury-session-store'
import { MercuryProfileRegistry } from './mercury-profile-registry'
import { MercuryProfileService, type MercuryProfileServiceDeps } from './mercury-profile-service'
import { MercuryProviderCredentials } from './mercury-provider-credentials'
import { mercuryIncompatibility } from './mercury-runtime-release'
import {
  MercuryMigrationCoordinator,
  type MercuryMigrationSupervisors
} from './mercury-migration-coordinator'
import { MercuryMigrationJournal } from './mercury-migration-journal'
import { mercuryRolloutApproval } from './mercury-rollout-approval'
import { getMercurySessionService } from './mercury-session-service'
import { OwnerTurnSpendGate } from './mercury-spend-gate'
import {
  MERCURY_RUNTIME_CAPABILITY,
  mercuryIncompatibilityText
} from '../../shared/mercury-runtime'

export type MercuryProfilesHostDeps = Pick<
  MercuryProfileServiceDeps,
  'confirmedSoul' | 'offerSoul' | 'conversationCount'
> & {
  /** Whether an installed release is ready to start owners here. */
  installed: () => boolean
  supervisors: MercuryMigrationSupervisors
}

type MercuryProfilesHost = {
  service: MercuryProfileService
  relay: MercuryMessagesRelay
  migration: MercuryMigrationCoordinator
  quirkyProfileId: string
}

let host: MercuryProfilesHost | null = null

/** The pinned release this host can run, or null when there is none. */
function runnableRelease(): typeof MERCURY_QUALIFIED_RELEASE {
  return mercuryIncompatibility(MERCURY_QUALIFIED_RELEASE, currentMercuryHost()) === null
    ? MERCURY_QUALIFIED_RELEASE
    : null
}

/** What a Settings row and launch eligibility say about the runtime itself. A signed release the
 *  owner hasn't approved for Avatar and Bots never takes a turn, whatever was chosen. */
export function mercuryRuntimeAvailability(installed: boolean): MercuryRuntimeAvailability {
  const incompatible = mercuryIncompatibility(MERCURY_QUALIFIED_RELEASE, currentMercuryHost())
  if (incompatible) {
    return { available: false, reason: mercuryIncompatibilityText(incompatible) }
  }
  if (mercuryRolloutApproval(MERCURY_QUALIFIED_RELEASE) === null) {
    return {
      available: false,
      reason: "This Mercury release hasn't been approved for Avatar and Bots yet."
    }
  }
  return installed
    ? { available: true }
    : { available: false, reason: 'Install Mercury in Settings before choosing it.' }
}

/** The Quirky profile id a profile storage folder belongs to. */
export function quirkyProfileIdOf(profileStorageDirectory: string): string {
  return basename(profileStorageDirectory)
}

/** Builds the host's profiles once, for the Quirky profile whose storage folder is given. */
export function installMercuryProfiles(
  dataDirectory: string,
  profileStorageDirectory: string,
  deps: MercuryProfilesHostDeps
): MercuryProfilesHost {
  if (host) {
    return host
  }
  const mercuryRoot = join(dataDirectory, 'mercury')
  const registry = new MercuryProfileRegistry(mercuryRoot)
  const credentials = new MercuryProviderCredentials(mercuryRoot)
  const spend = new OwnerTurnSpendGate()
  let service: MercuryProfileService | null = null
  const relay = new MercuryMessagesRelay({
    openCredential: (credentialRef) => credentials.open(credentialRef),
    spend,
    onProviderFault: (profileKey, fault) => service?.onProviderFault(profileKey, fault)
  })
  const manager = getMercuryRuntimeManager(dataDirectory)
  service = new MercuryProfileService({
    registry,
    credentials,
    relay,
    spend,
    runtime: () => mercuryRuntimeAvailability(deps.installed()),
    retireOwner: (ref) => manager.retire(ref),
    closeSessions: (ref) => getMercurySessionService(dataDirectory).close(ref, 'profile-stopped'),
    unsettledWork: (ref) =>
      countUnsettledAdmissions(mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref)).root),
    dataPaths: (ref) => mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref)),
    confirmedSoul: deps.confirmedSoul,
    offerSoul: deps.offerSoul,
    conversationCount: deps.conversationCount
  })
  const bound = service
  bindMercuryProfileHooks({
    providerRoute: (ref) => bound.providerRoute(ref),
    prepareProfile: (ref, paths) => bound.prepareProfile(ref, paths)
  })
  const migration = new MercuryMigrationCoordinator({
    journal: new MercuryMigrationJournal(mercuryRoot),
    registry,
    profiles: bound,
    supervisors: deps.supervisors,
    release: () => {
      const release = runnableRelease()
      return {
        pinnedTag: release?.tag ?? null,
        installedVersion: release && deps.installed() ? release.manifest.version : null
      }
    },
    approval: () => mercuryRolloutApproval(runnableRelease()),
    capabilities: () => [
      MERCURY_RUNTIME_CAPABILITY,
      MERCURY_PROFILES_CAPABILITY,
      MERCURY_MIGRATION_CAPABILITY
    ],
    quirkyVersion: () => getAppEnvironment().getVersion()
  })
  host = {
    service,
    relay,
    migration,
    quirkyProfileId: quirkyProfileIdOf(profileStorageDirectory)
  }
  return host
}

export function getMercuryProfiles(): MercuryProfilesHost | null {
  return host
}

/** `mercury-profiles.v1` and `mercury-migration.v1` on the host that runs Avatar and Bots on its own
 *  Mercury profiles. */
export function mercuryProfilesCapabilities(): (
  | typeof MERCURY_PROFILES_CAPABILITY
  | typeof MERCURY_MIGRATION_CAPABILITY
)[] {
  return host ? [MERCURY_PROFILES_CAPABILITY, MERCURY_MIGRATION_CAPABILITY] : []
}

/** Quit: every route closes after the owners drained, so nothing is relayed past shutdown. */
export async function shutdownMercuryProfiles(): Promise<void> {
  await host?.relay.close()
}
