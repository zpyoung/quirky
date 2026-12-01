import { z } from 'zod'
import { defineMethod } from '../core'
import type { LedgerRequest } from '../../../../shared/ledger'
import { verifyAndConsumeLedgerUiAttestation } from '../ledger-ui-attestation'

const ledgerRequestBaseSchema = z
  .object({
    operation: z.enum([
      'file',
      'list',
      'show',
      'edit',
      'state',
      'review',
      'revert',
      'import',
      'catalog',
      'approve',
      'bulk-state',
      'delete-entries',
      'delete-ledger',
      'attach',
      'settings',
      'removal-preview'
    ]),
    target: z
      .object({
        workspaceId: z.string().min(1).optional(),
        owner: z.object({ tier: z.enum(['project', 'group']), id: z.string().min(1) }).optional(),
        ledgerId: z.string().min(1).optional(),
        group: z.boolean().optional(),
        groupSelector: z.string().min(1).optional()
      })
      .strict()
      .optional(),
    type: z.enum(['bug', 'deferred', 'test-gap', 'proposal', 'decision']).optional(),
    content: z.record(z.string(), z.unknown()).optional(),
    id: z.string().min(1).optional(),
    ifRevision: z.number().int().nonnegative().optional(),
    toRevision: z.number().int().nonnegative().optional(),
    state: z.enum(['open', 'resolved', 'archived']).optional(),
    filters: z
      .object({
        type: z.enum(['bug', 'deferred', 'test-gap', 'proposal', 'decision']).optional(),
        state: z.enum(['open', 'resolved', 'archived']).optional(),
        reviewed: z.boolean().optional(),
        stale: z.boolean().optional(),
        workspaceId: z.string().min(1).optional(),
        branch: z.string().optional()
      })
      .strict()
      .optional(),
    selections: z
      .array(z.object({ id: z.string().min(1), revision: z.number().int().nonnegative() }).strict())
      .max(10_000)
      .optional(),
    ifLedgerRevision: z.number().int().nonnegative().optional(),
    attachTo: z
      .object({ tier: z.enum(['project', 'group']), id: z.string().min(1) })
      .strict()
      .optional(),
    confirmed: z.boolean().optional(),
    staleAfterDays: z.number().int().nonnegative().max(3650).optional(),
    removal: z
      .object({
        repoId: z.string().min(1).optional(),
        projectGroupId: z.string().min(1).optional(),
        repoIds: z.array(z.string().min(1)).max(10_000).optional(),
        removeContainedProjects: z.boolean().optional(),
        expectedLedgers: z
          .array(
            z
              .object({
                ledgerId: z.string().min(1).max(256),
                revision: z.number().int().safe().positive()
              })
              .strict()
          )
          .max(10_000)
          .optional()
      })
      .strict()
      .optional()
  })
  .strict()

const ledgerRequestSchema: z.ZodType<LedgerRequest> = ledgerRequestBaseSchema.superRefine(
  (request, ctx) => {
    if (['approve', 'delete-entries', 'delete-ledger', 'attach'].includes(request.operation)) {
      ctx.addIssue({
        code: 'custom',
        path: ['operation'],
        message: 'Operation requires the trusted ledger UI path'
      })
    }
  }
) as z.ZodType<LedgerRequest>

/** The workspace a ledger request targets, so an unverified caller's issue records where it ran. */
function issueTargetOf(request: LedgerRequest): { workspace: string } | undefined {
  const workspaceId = request.target?.workspaceId
  return workspaceId ? { workspace: workspaceId } : undefined
}

export const LEDGER_METHODS = [
  defineMethod({
    name: 'ledger.request',
    permission: 'workspace',
    params: z.object({ request: ledgerRequestSchema }).strict(),
    handler: async (params, ctx) => {
      const { runtime } = ctx
      if (runtime.canTranslateLedgerForIssues(params.request)) {
        const translated = await runtime.translateLedgerForIssues(
          params.request,
          await runtime.resolveIssueActor(ctx, issueTargetOf(params.request))
        )
        if (translated) {
          return translated
        }
      }
      return runtime.executeLedgerRequest(params.request, ctx.orchestrationCompatibilityEvidence)
    }
  }),
  defineMethod({
    name: 'ledger.ui',
    permission: 'workspace',
    params: z
      .object({
        request: ledgerRequestBaseSchema,
        attestation: z
          .object({
            timestamp: z.number().int().safe(),
            nonce: z.string().min(1).max(256),
            mac: z.string().min(1).max(256)
          })
          .strict()
      })
      .strict(),
    handler: async (params, { runtime, authenticatedCredential }) => {
      verifyAndConsumeLedgerUiAttestation(
        params.request,
        params.attestation,
        authenticatedCredential
      )
      if (runtime.canTranslateLedgerForIssues(params.request)) {
        const translated = await runtime.translateLedgerForIssues(params.request, {
          kind: 'human'
        })
        if (translated) {
          return translated
        }
      }
      return runtime.executeLedgerUiRequest(params.request)
    }
  })
]
