import { z } from 'zod'
import type { ManagedDataAccountProvider } from '../../../src/shared/managed-account-types'
import type { RpcClient } from '../transport/rpc-client'

export const antigravityAccountStateSchema = z.object({
  accounts: z.array(z.object({ id: z.string().min(1), email: z.string().nullable() })),
  activeAccountId: z.string().nullable(),
  selectedAccountId: z.string().nullable()
})

export type AntigravityAccountState = z.infer<typeof antigravityAccountStateSchema>

const hostTarget = { runtime: 'host' }

export async function listAntigravityAccounts(client: RpcClient): Promise<AntigravityAccountState> {
  const result = await client.sendRequest('accounts.antigravityList', hostTarget)
  if (!result.ok) {
    throw new Error(result.error.message)
  }
  return antigravityAccountStateSchema.parse(result.result)
}

export async function selectAntigravityAccount(
  client: RpcClient,
  accountId: string
): Promise<AntigravityAccountState> {
  const result = await client.sendRequest('accounts.antigravitySelect', {
    target: hostTarget,
    accountId
  })
  if (!result.ok) {
    throw new Error(result.error.message)
  }
  return antigravityAccountStateSchema.parse(result.result)
}

export async function selectManagedDataAccount(
  client: RpcClient,
  provider: ManagedDataAccountProvider,
  accountId: string | null
): Promise<void> {
  const result = await client.sendRequest('accounts.selectData', { provider, accountId })
  if (!result.ok) {
    throw new Error(result.error.message)
  }
}
