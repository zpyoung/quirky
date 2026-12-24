import { LedgerError } from '../../../../shared/ledger'
import type { RpcContext } from '../core'
import {
  hasRuntimePairedProvenance,
  hasUserTransportProvenance
} from '../user-transport-provenance'

/** Admits only the chat's owner, from the desktop, a phone or a paired desktop. An agent's CLI is
 *  refused by its transport, whatever its params claim. */
export function requireChatOwner(ctx: RpcContext): void {
  if (
    ctx.orchestrationCaller ||
    (!hasUserTransportProvenance(ctx.caller, ctx.clientKind) &&
      !hasRuntimePairedProvenance(ctx.caller, ctx.clientKind))
  ) {
    throw new LedgerError('unauthorized', 'Only the owner can do this')
  }
}
