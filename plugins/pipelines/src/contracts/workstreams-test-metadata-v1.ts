import { z } from 'zod'
import { scopeMemberKey, scopeToken, workspaceHandle } from './workstreams-scope-v1'

export const testMetadataLockfile = z.enum([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'uv.lock',
  'poetry.lock'
])

export const scopeTestMetadataParams = z.strictObject({
  target: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('member'),
      scopeId: scopeToken,
      memberKey: scopeMemberKey
    }),
    z.strictObject({ kind: z.literal('workspace'), workspaceId: workspaceHandle })
  ])
})

/** Facts read from a workspace's root manifests. File contents never leave the owning host. */
export const testMetadataFactsSchema = z.strictObject({
  node: z
    .strictObject({
      hasTestScript: z.boolean(),
      packageManager: z.string().max(64).nullable()
    })
    .nullable(),
  python: z.strictObject({ pytestConfiguredIn: z.array(z.string().max(64)).max(8) }).nullable(),
  cargo: z.strictObject({ workspace: z.boolean() }).nullable(),
  lockfiles: z.array(testMetadataLockfile).max(8),
  unreadable: z.array(z.string().max(64)).max(16)
})

export const scopeTestMetadataResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('read'), facts: testMetadataFactsSchema }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum(['not_found', 'scope_denied', 'peer_unsupported', 'unreachable'])
  })
])

export type TestMetadataLockfile = z.infer<typeof testMetadataLockfile>
export type TestMetadataFacts = z.infer<typeof testMetadataFactsSchema>
export type ScopeTestMetadataRequest = z.infer<typeof scopeTestMetadataParams>
export type ScopeTestMetadataResult = z.infer<typeof scopeTestMetadataResult>
