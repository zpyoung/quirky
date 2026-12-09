import type { AgentSessionModelCatalogResult } from '../../shared/agent-session-wire'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type { CommandHandler } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'
import { getOptionalWorktreeSelector } from '../selectors'

const MODEL_CATALOG_TIMEOUT_MS = 90_000
const MAX_LISTING_POLLS = 16

export const AGENT_MODEL_HANDLERS: Record<string, CommandHandler> = {
  'agent models': async ({ flags, client, cwd, json }) => {
    const agent = getRequiredStringFlag(flags, 'agent')
    if (!isTuiAgent(agent)) {
      throw new RuntimeClientError('invalid_argument', `Unknown agent "${agent}"`)
    }
    const worktree = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    const params = { agent, waitForListing: true, ...(worktree ? { worktree } : {}) }
    const deadline = Date.now() + MODEL_CATALOG_TIMEOUT_MS
    let response
    try {
      response = await client.call<AgentSessionModelCatalogResult>(
        'agentSession.modelCatalog',
        params,
        { timeoutMs: MODEL_CATALOG_TIMEOUT_MS }
      )
      for (
        let polls = 0;
        response.result.listingInProgress && polls < MAX_LISTING_POLLS && Date.now() < deadline;
        polls += 1
      ) {
        response = await client.call<AgentSessionModelCatalogResult>(
          'agentSession.modelCatalog',
          params,
          { timeoutMs: Math.max(1_000, deadline - Date.now()) }
        )
      }
    } catch (error) {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update Quirky on the connected host to list agent models.'
        )
      }
      throw error
    }
    const catalog = response.result
    if (catalog.origin === 'unknown' || catalog.listingInProgress) {
      throw new RuntimeClientError(
        'model_catalog_unavailable',
        `${agent}: the host has no finished model listing yet. Try again.`,
        { agent, ...catalog }
      )
    }
    printResult({ ...response, result: { agent, ...catalog } }, json, ({ models }) =>
      models.map((row) => `${row.id}\t${row.label}${row.isDefault ? ' (default)' : ''}`).join('\n')
    )
  }
}
