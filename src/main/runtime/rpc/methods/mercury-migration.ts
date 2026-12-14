// Moving the host's Avatar and Bots to Mercury and back, negotiated by `mercury-migration.v1`.
// Reads are yours or a local script's. Every change is yours alone, and the move to Mercury itself
// is made from Quirky on your computer, where its billing notice and each profile's key live; a
// phone may decline it or move everything back to Claude.

import {
  MercuryMigrationDeclineParams,
  MercuryMigrationDiagnosticsParams,
  MercuryMigrationMigrateParams,
  MercuryMigrationRollbackParams,
  MercuryMigrationSetPreviewParams,
  MercuryMigrationStatusParams,
  type MercuryMigrationDiagnostics,
  type MercuryMigrationStatus
} from '../../../../shared/mercury-migration'
import {
  MercuryMigrationRefusedError,
  MercurySupervisorBusyError,
  type MercuryMigrationCoordinator
} from '../../../mercury/mercury-migration-coordinator'
import { getMercuryProfiles } from '../../../mercury/mercury-profiles-host'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, assertBotReader } from './bot-rpc-access'

function requireMigration(): MercuryMigrationCoordinator {
  const migration = getMercuryProfiles()?.migration
  if (!migration) {
    throw new PublicRpcError(
      'unavailable',
      'mercury_migration_unavailable',
      [],
      undefined,
      'Mercury migration runs only on the host that runs Avatar and Bots.'
    )
  }
  return migration
}

/** A refusal the person can act on, in that reason's own words, with its blockers for clients. */
export async function migrationRefusedAs<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof PublicRpcError) {
      throw error
    }
    const code =
      error instanceof MercuryMigrationRefusedError
        ? 'mercury_migration_refused'
        : error instanceof MercurySupervisorBusyError
          ? 'mercury_supervisor_busy'
          : 'mercury_profile_refused'
    throw new PublicRpcError(
      'invalid_argument',
      code,
      [],
      undefined,
      error instanceof Error ? error.message : String(error)
    )
  }
}

export const MERCURY_MIGRATION_METHODS = [
  defineMethod({
    name: 'mercuryMigration.status',
    permission: 'workspace',
    params: MercuryMigrationStatusParams,
    handler: (_params, context): MercuryMigrationStatus => {
      assertBotReader(context)
      return requireMigration().status()
    }
  }),
  defineMethod({
    name: 'mercuryMigration.setPreview',
    permission: 'workspace',
    params: MercuryMigrationSetPreviewParams,
    handler: (params, context): Promise<MercuryMigrationStatus> => {
      assertBotOwner(context)
      return migrationRefusedAs(() => requireMigration().setPreview(params.enrolled))
    }
  }),
  defineMethod({
    name: 'mercuryMigration.migrate',
    permission: 'workspace',
    params: MercuryMigrationMigrateParams,
    handler: (params, context): Promise<MercuryMigrationStatus> => {
      assertBotOwner(context)
      if (context.clientKind === 'mobile') {
        throw new PublicRpcError(
          'unauthorized',
          'caller_not_allowed',
          [],
          undefined,
          'Move to Mercury from Quirky on your computer, where you review its API charges.'
        )
      }
      return migrationRefusedAs(() => requireMigration().migrate(params.reviewed))
    }
  }),
  defineMethod({
    name: 'mercuryMigration.decline',
    permission: 'workspace',
    params: MercuryMigrationDeclineParams,
    handler: (_params, context): Promise<MercuryMigrationStatus> => {
      assertBotOwner(context)
      return migrationRefusedAs(() => requireMigration().decline())
    }
  }),
  defineMethod({
    name: 'mercuryMigration.rollback',
    permission: 'workspace',
    params: MercuryMigrationRollbackParams,
    handler: (params, context): Promise<MercuryMigrationStatus> => {
      assertBotOwner(context)
      return migrationRefusedAs(() => requireMigration().rollback(params.stopRunning))
    }
  }),
  defineMethod({
    name: 'mercuryMigration.diagnostics',
    permission: 'workspace',
    params: MercuryMigrationDiagnosticsParams,
    handler: (_params, context): MercuryMigrationDiagnostics => {
      assertBotOwner(context)
      return requireMigration().diagnostics()
    }
  })
]
