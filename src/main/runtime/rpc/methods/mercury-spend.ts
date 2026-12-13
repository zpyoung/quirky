// Spending limits for the Avatar's and each Bot's Mercury profile, and the estimates they are
// checked against. Negotiated by `mercury-spend.v1`. Reads are yours or a local script's; every
// change is yours alone, and a limit changes only when it still reads what you reviewed.

import {
  MercurySpendSetControlsParams,
  MercurySpendSetLimitParams,
  MercurySpendSummaryParams,
  type MercurySpendProfileSummary,
  type MercurySpendSummary
} from '../../../../shared/mercury-spend'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, assertBotReader } from './bot-rpc-access'
import { mercuryProfileSlots, requireProfiles, requireSlot } from './mercury-profiles'

function refusedSpend<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    throw new PublicRpcError(
      'invalid_argument',
      'mercury_spend_refused',
      [],
      undefined,
      error instanceof Error ? error.message : String(error)
    )
  }
}

export const MERCURY_SPEND_METHODS = [
  defineMethod({
    name: 'mercurySpend.summary',
    permission: 'workspace',
    params: MercurySpendSummaryParams,
    handler: (_params, context): MercurySpendSummary => {
      assertBotReader(context)
      const service = requireProfiles()
      return refusedSpend(() => service.spending.summary(mercuryProfileSlots(context)))
    }
  }),
  defineMethod({
    name: 'mercurySpend.setLimit',
    permission: 'workspace',
    params: MercurySpendSetLimitParams,
    handler: (params, context): MercurySpendSummary => {
      assertBotOwner(context)
      if (context.clientKind === 'mobile') {
        throw new PublicRpcError(
          'unauthorized',
          'caller_not_allowed',
          [],
          undefined,
          'Change spending limits from Quirky on your computer.'
        )
      }
      const service = requireProfiles()
      const slot = params.target === null ? null : requireSlot(context, params.target)
      return refusedSpend(() => {
        service.spending.setLimit(slot, params.period, params.amountMicros, params.expectedMicros)
        return service.spending.summary(mercuryProfileSlots(context))
      })
    }
  }),
  defineMethod({
    name: 'mercurySpend.setControls',
    permission: 'workspace',
    params: MercurySpendSetControlsParams,
    handler: (params, context): MercurySpendProfileSummary => {
      assertBotOwner(context)
      if (context.clientKind === 'mobile') {
        throw new PublicRpcError(
          'unauthorized',
          'caller_not_allowed',
          [],
          undefined,
          'Change spending settings from Quirky on your computer.'
        )
      }
      const slot = requireSlot(context, params.target)
      return refusedSpend(() =>
        requireProfiles().spending.setControls(slot, params.revision, {
          ...(params.unattended === undefined ? {} : { unattended: params.unattended }),
          ...(params.turnLimitMicros === undefined
            ? {}
            : { turnLimitMicros: params.turnLimitMicros })
        })
      )
    }
  })
]
