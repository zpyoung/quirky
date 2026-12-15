// The Avatar's and each Bot's Mercury profile on the host that runs them: engine, model, API key,
// consent, pause, archive, reset and SOUL.md review. Negotiated by `mercury-profiles.v1`. Reads are
// yours or a local script's; every change is yours alone, and an API key is never accepted from a
// phone or returned to anyone.

import {
  MERCURY_API_CONSENT_REVISION,
  MercuryProfilesConsentParams,
  MercuryProfilesListParams,
  MercuryProfilesResetParams,
  MercuryProfilesSetArchivedParams,
  MercuryProfilesSetCredentialParams,
  MercuryProfilesSetEngineParams,
  MercuryProfilesSetModelParams,
  MercuryProfilesSetPausedParams,
  MercuryProfilesSoulResolveParams,
  MercuryProfilesTargetParams,
  type MercuryMigrationPreview,
  type MercuryProfileStatus,
  type MercuryProfileTarget,
  type MercuryProfilesListResult,
  type MercuryResetPreview,
  type MercurySoulReview
} from '../../../../shared/mercury-profiles'
import {
  MercuryAccountsParams,
  MercuryConnectParams,
  MercuryDisconnectParams,
  MercuryLoginParams,
  MercuryModelsParams
} from '../../../../shared/mercury-connections'
import { mercuryReleaseInstalled } from '../../../mercury/mercury-managed-runtime'
import type { MercuryProfileSlot } from '../../../mercury/mercury-profile-registry'
import {
  getMercuryProfiles,
  mercuryRuntimeAvailability
} from '../../../mercury/mercury-profiles-host'
import type { MercuryProfileService } from '../../../mercury/mercury-profile-service'
import {
  mercurySlotFor,
  switchAvatarMercuryConnection,
  switchSupervisorEngine
} from '../../../mercury-supervisor/mercury-supervisor-startup'
import { getProfileUserDataPath } from '../../../quirky-profiles/profile-storage-paths'
import { defineMethod, type RpcContext } from '../core'
import { migrationRefusedAs } from './mercury-migration'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, assertBotReader, requireBot, requireBots } from './bot-rpc-access'

export function requireProfiles(): MercuryProfileService {
  const service = getMercuryProfiles()?.service
  if (!service) {
    throw new PublicRpcError(
      'unavailable',
      'mercury_profiles_unavailable',
      [],
      undefined,
      'Mercury profiles run only on the host that runs Avatar and Bots.'
    )
  }
  return service
}

/** The profile a target names; a bot must exist on this host. */
export function requireSlot(context: RpcContext, target: MercuryProfileTarget): MercuryProfileSlot {
  if (target.role === 'bot') {
    requireBot(requireBots(context), target.botId)
  }
  const slot = mercurySlotFor(target)
  if (!slot) {
    throw new PublicRpcError(
      'unavailable',
      'mercury_profiles_unavailable',
      [],
      undefined,
      'Mercury profiles are not available on this host.'
    )
  }
  return slot
}

/** A change refused for a reason the person can act on, in that reason's own words. */
async function refusedAs<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof PublicRpcError) {
      throw error
    }
    throw new PublicRpcError(
      'invalid_argument',
      'mercury_profile_refused',
      [],
      undefined,
      error instanceof Error ? error.message : String(error)
    )
  }
}

/** The Avatar's profile and every live bot's, in that order. */
export function mercuryProfileSlots(context: RpcContext): MercuryProfileSlot[] {
  const avatar = mercurySlotFor({ role: 'avatar' })
  const bots = requireBots(context)
    .runtime.store.listBots()
    .filter((bot) => bot.deletedAt === null)
  return [
    ...(avatar ? [avatar] : []),
    ...bots.flatMap((bot) => {
      const slot = mercurySlotFor({ role: 'bot', botId: bot.id })
      return slot ? [slot] : []
    })
  ]
}

function listResult(
  context: RpcContext,
  service: MercuryProfileService
): MercuryProfilesListResult {
  return {
    runtime: mercuryRuntimeAvailability(mercuryReleaseInstalled(getProfileUserDataPath())),
    consentRevision: MERCURY_API_CONSENT_REVISION,
    profiles: mercuryProfileSlots(context).map((slot) => {
      const profile = service.status(slot)
      if (slot.role === 'avatar') {
        profile.connection = service.connections.settings(slot, isLocalOwner(context))
      }
      return profile
    })
  }
}

function isLocalOwner(context: RpcContext): boolean {
  return context.caller?.kind === 'desktop' && context.clientKind === undefined
}

function localAvatar(context: RpcContext) {
  assertBotOwner(context)
  if (!isLocalOwner(context)) {
    throw new PublicRpcError(
      'unauthorized',
      'caller_not_allowed',
      [],
      undefined,
      'Manage Avatar connections on the computer running Avatar.'
    )
  }
  const service = requireProfiles()
  const slot = requireSlot(context, { role: 'avatar' })
  return { service, slot, connections: service.connections }
}

export const MERCURY_PROFILE_METHODS = [
  defineMethod({
    name: 'mercuryProfiles.list',
    permission: 'workspace',
    params: MercuryProfilesListParams,
    handler: (_params, context): MercuryProfilesListResult => {
      assertBotReader(context)
      return listResult(context, requireProfiles())
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.accounts',
    permission: 'workspace',
    params: MercuryAccountsParams,
    handler: ({ provider }, context) =>
      refusedAs(() => localAvatar(context).connections.accounts.accounts(provider))
  }),
  defineMethod({
    name: 'mercuryProfiles.beginLogin',
    permission: 'workspace',
    params: MercuryAccountsParams,
    handler: ({ provider }, context) =>
      refusedAs(() => localAvatar(context).connections.accounts.beginLogin(provider))
  }),
  defineMethod({
    name: 'mercuryProfiles.finishLogin',
    permission: 'workspace',
    params: MercuryLoginParams,
    handler: ({ id }, context) =>
      refusedAs(() => localAvatar(context).connections.accounts.finishLogin(id))
  }),
  defineMethod({
    name: 'mercuryProfiles.cancelLogin',
    permission: 'workspace',
    params: MercuryLoginParams,
    handler: ({ id }, context) =>
      refusedAs(() => localAvatar(context).connections.accounts.cancelLogin(id))
  }),
  defineMethod({
    name: 'mercuryProfiles.models',
    permission: 'workspace',
    params: MercuryModelsParams,
    handler: ({ destination, apiKey }, context) => {
      const { slot, connections } = localAvatar(context)
      return refusedAs(() => connections.models(slot, destination, apiKey))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.connect',
    permission: 'workspace',
    params: MercuryConnectParams,
    handler: (params, context) => {
      const { service, slot, connections } = localAvatar(context)
      return refusedAs(async () => {
        await connections.connect(slot, params, (write) =>
          switchAvatarMercuryConnection(params.shareHistory, write)
        )
        return service.status(slot)
      })
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.disconnect',
    permission: 'workspace',
    params: MercuryDisconnectParams,
    handler: ({ destination, revision }, context) => {
      const { service, slot, connections } = localAvatar(context)
      return refusedAs(async () => {
        await connections.disconnect(slot, destination, revision, (write) =>
          switchAvatarMercuryConnection(false, write)
        )
        return service.status(slot)
      })
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.setEngine',
    permission: 'workspace',
    params: MercuryProfilesSetEngineParams,
    handler: async (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const service = requireProfiles()
      const slot = requireSlot(context, params.target)
      await migrationRefusedAs(() => switchSupervisorEngine(params.target, params.engine))
      return service.status(slot)
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.setModel',
    permission: 'workspace',
    params: MercuryProfilesSetModelParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const slot = requireSlot(context, params.target)
      return refusedAs(() => requireProfiles().setModel(slot, params.model))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.setCredential',
    permission: 'workspace',
    params: MercuryProfilesSetCredentialParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      if (context.clientKind === 'mobile') {
        throw new PublicRpcError(
          'unauthorized',
          'caller_not_allowed',
          [],
          undefined,
          'Add an API key from Quirky on your computer.'
        )
      }
      const slot = requireSlot(context, params.target)
      return refusedAs(() => requireProfiles().setCredential(slot, params.apiKey))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.clearCredential',
    permission: 'workspace',
    params: MercuryProfilesTargetParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const slot = requireSlot(context, params.target)
      return refusedAs(() => requireProfiles().clearCredential(slot))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.setConsent',
    permission: 'workspace',
    params: MercuryProfilesConsentParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const slot = requireSlot(context, params.target)
      return refusedAs(() => requireProfiles().setConsent(slot, params.revision, params.accepted))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.setPaused',
    permission: 'workspace',
    params: MercuryProfilesSetPausedParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const slot = requireSlot(context, params.target)
      return refusedAs(() => requireProfiles().setPaused(slot, params.paused))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.setArchived',
    permission: 'workspace',
    params: MercuryProfilesSetArchivedParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const slot = requireSlot(context, params.target)
      return refusedAs(() => requireProfiles().setArchived(slot, params.archived))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.migrationPreview',
    permission: 'workspace',
    params: MercuryProfilesTargetParams,
    handler: (params, context): MercuryMigrationPreview => {
      assertBotReader(context)
      return requireProfiles().migrationPreview(requireSlot(context, params.target))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.resetPreview',
    permission: 'workspace',
    params: MercuryProfilesTargetParams,
    handler: async (params, context): Promise<MercuryResetPreview> => {
      assertBotOwner(context)
      const service = requireProfiles()
      const slot = requireSlot(context, params.target)
      return service.resetPreview(slot, await service.unsettled(slot))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.reset',
    permission: 'workspace',
    params: MercuryProfilesResetParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const slot = requireSlot(context, params.target)
      return refusedAs(() => requireProfiles().reset(slot, params.fromGeneration))
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.soulReview',
    permission: 'workspace',
    params: MercuryProfilesTargetParams,
    handler: async (params, context): Promise<{ review: MercurySoulReview | null }> => {
      assertBotOwner(context)
      const slot = requireSlot(context, params.target)
      if (slot.role !== 'bot') {
        return { review: null }
      }
      return { review: await requireProfiles().soulReview(slot.botId, slot.quirkyProfileId) }
    }
  }),
  defineMethod({
    name: 'mercuryProfiles.soulResolve',
    permission: 'workspace',
    params: MercuryProfilesSoulResolveParams,
    handler: (params, context): Promise<MercuryProfileStatus> => {
      assertBotOwner(context)
      const slot = requireSlot(context, { role: 'bot', botId: params.botId })
      return refusedAs(() =>
        requireProfiles().soulResolve(
          params.botId,
          slot.quirkyProfileId,
          params.hash,
          params.choice
        )
      )
    }
  })
]
