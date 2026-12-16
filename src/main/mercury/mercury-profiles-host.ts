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
import { mercuryJourneyProvider } from './mercury-journey-provider'
import { MercuryMessagesRelay } from './mercury-messages-relay'
import { mercuryProfileKey, mercuryProfilePaths } from './mercury-profile-store'
import { countUnsettledAdmissions } from './mercury-session-store'
import { MercuryProfileRegistry } from './mercury-profile-registry'
import { MercuryProfileService, type MercuryProfileServiceDeps } from './mercury-profile-service'
import { MercuryProviderCredentials } from './mercury-provider-credentials'
import { MercuryAccounts } from './mercury-accounts'
import { MERCURY_NATIVE_PROVIDERS } from '../../shared/mercury-connections'
import { mercuryIncompatibility } from './mercury-runtime-release'
import {
  MercuryMigrationCoordinator,
  type MercuryMigrationCoordinatorDeps,
  type MercuryMigrationSupervisors
} from './mercury-migration-coordinator'
import { MercuryMigrationJournal } from './mercury-migration-journal'
import { mercuryRolloutApproval } from './mercury-rollout-approval'
import { bindMercuryOwnerSpendMode, getMercurySessionService } from './mercury-session-service'
import { LedgerSpendGate } from './mercury-spend-gate'
import { MercurySpendLedger } from './mercury-spend-ledger'
import {
  MERCURY_RUNTIME_CAPABILITY,
  mercuryIncompatibilityText
} from '../../shared/mercury-runtime'
import { MERCURY_SPEND_CAPABILITY } from '../../shared/mercury-spend'

export type MercuryProfilesHostDeps = Pick<
  MercuryProfileServiceDeps,
  'confirmedSoul' | 'offerSoul' | 'conversationCount'
> & {
  /** Whether an installed release is ready to start owners here. */
  installed: () => boolean
  supervisors: MercuryMigrationSupervisors
  installCohort: MercuryMigrationCoordinatorDeps['installCohort']
}

type MercuryProfilesHost = {
  service: MercuryProfileService
  relay: MercuryMessagesRelay
  migration: MercuryMigrationCoordinator
  ledger: MercurySpendLedger
  heartbeat: ReturnType<typeof setInterval>
  quirkyProfileId: string
}

const SPEND_HEARTBEAT_MS = 30_000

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
  const ledger = new MercurySpendLedger({ directory: mercuryRoot })
  const beat = (): void => {
    try {
      ledger.heartbeat()
    } catch (error) {
      // every reservation fails closed while the record can't be written
      console.warn('[mercury] the spending record is unavailable:', error)
    }
  }
  beat()
  const heartbeat = setInterval(beat, SPEND_HEARTBEAT_MS)
  heartbeat.unref()
  const spend = new LedgerSpendGate(ledger)
  let service: MercuryProfileService | null = null
  const journey = mercuryJourneyProvider(dataDirectory)
  const openStored = (credentialRef: string): string | null => credentials.open(credentialRef)
  const relay = new MercuryMessagesRelay({
    openCredential: journey ? journey.openCredential(openStored) : openStored,
    ...(journey ? { upstream: journey.upstream } : {}),
    spend,
    onProviderFault: (profileKey, fault) => service?.onProviderFault(profileKey, fault),
    onRouteRevoked: (launchId) => {
      try {
        ledger.closeLaunch(launchId)
      } catch {
        // grants of an unwritable record are closed by the next heartbeat that can write
      }
    }
  })
  const manager = getMercuryRuntimeManager(dataDirectory)
  service = new MercuryProfileService({
    registry,
    credentials,
    // the qualification build must not send its fixture keys to live discovery endpoints
    accounts: new MercuryAccounts(
      credentials,
      mercuryRoot,
      journey
        ? {
            fetch: async () => {
              throw new Error('The signed journey has no external provider access.')
            }
          }
        : undefined
    ),
    nativeProviders: () =>
      MERCURY_QUALIFIED_RELEASE?.manifest.features?.includes(MERCURY_NATIVE_PROVIDERS) === true &&
      mercuryRuntimeAvailability(deps.installed()).available,
    relay,
    ledger,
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
  bindMercuryOwnerSpendMode((ref, mode) => {
    try {
      bound.spending.noteOwnerMode(mercuryProfileKey(ref), mode === 'hard')
    } catch (error) {
      console.warn("[mercury] could not record an owner's metering mode:", error)
    }
  })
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
      MERCURY_SPEND_CAPABILITY,
      MERCURY_MIGRATION_CAPABILITY
    ],
    quirkyVersion: () => getAppEnvironment().getVersion(),
    installCohort: deps.installCohort
  })
  host = {
    service,
    relay,
    migration,
    ledger,
    heartbeat,
    quirkyProfileId: quirkyProfileIdOf(profileStorageDirectory)
  }
  return host
}

export function getMercuryProfiles(): MercuryProfilesHost | null {
  return host
}

/** `mercury-profiles.v1`, the spend capability and `mercury-migration.v1` on the host that runs
 *  Avatar and Bots on its own Mercury profiles. */
export function mercuryProfilesCapabilities(): (
  | typeof MERCURY_PROFILES_CAPABILITY
  | typeof MERCURY_SPEND_CAPABILITY
  | typeof MERCURY_MIGRATION_CAPABILITY
)[] {
  return host
    ? [MERCURY_PROFILES_CAPABILITY, MERCURY_SPEND_CAPABILITY, MERCURY_MIGRATION_CAPABILITY]
    : []
}

/** Quit: every route closes after the owners drained, so nothing is relayed past shutdown. */
export async function shutdownMercuryProfiles(): Promise<void> {
  const current = host
  if (!current) {
    return
  }
  try {
    await current.relay.close()
  } finally {
    clearInterval(current.heartbeat)
    try {
      // whatever is still reserved stays counted as uncertain; nothing is released on the way out
      current.ledger.release()
    } catch (error) {
      // the record closes anyway; another holder counts this one's reservations once it is stale
      console.warn('[mercury] the spending record could not be released on quit:', error)
    }
  }
}
