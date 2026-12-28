import type { CommandHandler } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'
import { parseCliAgent } from '../agent-launch-request'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import { getAgentSessionOptionLaunchCatalog } from '../../shared/agent-session-option-launch'
import { finishedListingIds } from '../../shared/structured-agent-session-options'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session-wire'
import { readAgentSessionUnavailable } from '../../shared/agent-session-availability'

const MODEL_LISTING_WAIT_MS = 60_000

const UNAVAILABLE_REASONS: ReadonlyMap<string, string> = new Map([
  ['cliMissing', 'The agent CLI is missing.'],
  ['agentCommandNotRunnable', 'The configured agent command cannot run.'],
  ['notSignedIn', 'The provider account is signed out.']
])

function listedCatalog(agent: string, catalog: AgentSessionModelCatalogResult) {
  if (catalog.origin !== 'unknown' && finishedListingIds(catalog)?.every((id) => id.trim())) {
    return { agent, ...catalog }
  }
  const reason = readAgentSessionUnavailable(catalog.unavailable)?.reason
  const reasonText = reason ? UNAVAILABLE_REASONS.get(reason) : undefined
  const message =
    reasonText ??
    (catalog.listingInProgress
      ? 'The model listing is still in progress. Try again.'
      : 'The host did not return a model listing for this agent.')
  throw new RuntimeClientError('model_catalog_unavailable', `${agent}: ${message}`, {
    agent,
    ...catalog
  })
}

export const AGENT_MODEL_HANDLERS: Record<string, CommandHandler> = {
  'agent models': async ({ flags, client, json }) => {
    const choice = parseCliAgent(getRequiredStringFlag(flags, 'agent'))
    if (choice.kind === 'chat') {
      throw new RuntimeClientError('invalid_argument', '--agent must name an agent, not chat.')
    }
    // Pi-Bolt's models come from its registered host agent, keyed by its registered id. The
    // static Pi catalog carries no worker-launch gate, so no local catalog check applies to it;
    // the host catalog answer (or its refusal) is the authority, as `listedCatalog` enforces.
    const agent = choice.kind === 'pi-bolt' ? PI_BOLT_AGENT_ID : choice.agent
    if (
      choice.kind !== 'pi-bolt' &&
      !getAgentSessionOptionLaunchCatalog(agent)?.supportsWorkerLaunchPreferences
    ) {
      throw new RuntimeClientError(
        'capability_unsupported',
        `Agent ${agent} does not support --model at launch.`
      )
    }
    let response = await client.call<AgentSessionModelCatalogResult>('agentSession.modelCatalog', {
      agent
    })
    // The wait key is sent only after the host reports a listing in progress; older hosts refuse it.
    if (response.result.listingInProgress) {
      response = await client.call<AgentSessionModelCatalogResult>(
        'agentSession.modelCatalog',
        { agent, waitForListing: true },
        { timeoutMs: MODEL_LISTING_WAIT_MS }
      )
    }
    const result = listedCatalog(agent, response.result)
    printResult({ ...response, result }, json, ({ models }) =>
      models.map((row) => `${row.id}\t${row.label}${row.isDefault ? ' (default)' : ''}`).join('\n')
    )
  }
}
