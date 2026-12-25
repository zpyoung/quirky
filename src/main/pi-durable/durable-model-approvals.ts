import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  MercuryConnectionSchema,
  MercuryProviderSchema,
  mercuryProvider,
  type MercuryBilling,
  type MercuryConnection
} from '../../shared/mercury-connections'
import { pluginAgentHarnessId, pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import {
  PLUGIN_AGENT_MAX_OUTPUT_TOKENS,
  pluginAgentEffortSchema,
  type PluginAgentEffort,
  type PluginAgentModelApproval,
  type PluginAgentModelOutcome,
  type PluginAgentModelProblem
} from '../../shared/plugins/plugin-agent-model'
import { MercuryProviderCredentials } from '../mercury/mercury-provider-credentials'
import { MERCURY_PRICE_BOOK, resolveMercuryGrantPrice } from '../mercury/mercury-spend-prices'
import { buildUpstreamHeadersAndUrl } from '../mercury/mercury-upstream'
import { piDurableModelProblem, type PiDurableModelOutcome } from './durable-model-outcome'

const APPROVALS_FILE = 'approved-models.json'

const approvedModelSchema = z.strictObject({
  connection: MercuryConnectionSchema,
  efforts: z.array(pluginAgentEffortSchema),
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive().max(PLUGIN_AGENT_MAX_OUTPUT_TOKENS),
  /** Names the sealed key, and this approval: approving the model again makes a new one. */
  credentialRef: z.string().regex(/^[0-9a-f]{32}$/),
  /** False only for an endpoint a person approved without a key. */
  needsKey: z.boolean()
})
export type PiDurableApprovedModel = z.infer<typeof approvedModelSchema>

const approvalsSchema = z.strictObject({
  version: z.literal(1),
  agents: z.record(z.string(), z.array(approvedModelSchema))
})
type Approvals = z.infer<typeof approvalsSchema>

/** What a chat picks and shows, in the form Pi lists its models. */
export const piDurableModelId = ({
  provider,
  model
}: Pick<MercuryConnection, 'provider' | 'model'>): string => `${provider}/${model}`

/** Token billing without rates of its own asks the ledger for a price every time. */
export const piDurableGrantBilling = ({
  billing
}: MercuryConnection): MercuryBilling | undefined =>
  billing.kind === 'token' && !billing.rates ? undefined : billing

export const piDurableModelPrice = ({ connection }: PiDurableApprovedModel) =>
  resolveMercuryGrantPrice(
    MERCURY_PRICE_BOOK,
    connection.provider,
    connection.model,
    piDurableGrantBilling(connection)
  )

type ResolvedModel =
  | { approved: PiDurableApprovedModel; effort: PluginAgentEffort | null }
  | { outcome: PiDurableModelOutcome }

/**
 * The models a person approved on this host, by agent, and the keys they gave for them. Kept apart
 * from every Mercury profile and from Pi's own folder: neither's sign-in is read, copied or used.
 */
export class PiDurableModelApprovals {
  private readonly directory: string
  private readonly credentials: MercuryProviderCredentials
  private saved: Approvals | null | undefined

  constructor(stateDirectory: string) {
    this.directory = join(stateDirectory, 'pi-durable-models')
    this.credentials = new MercuryProviderCredentials(this.directory)
  }

  /** Whether a person ever approved a model for the agent here; until then nothing about it changes. */
  isConfigured(agent: string): boolean {
    return this.read()?.agents[agent] !== undefined
  }

  /** The agents of one plugin that a person ever approved a model for. */
  agentsOf(pluginKey: string): string[] {
    return Object.keys(this.read()?.agents ?? {}).filter(
      (agent) => agent === pluginAgentId(pluginKey, pluginAgentHarnessId(agent))
    )
  }

  list(agent: string): readonly PiDurableApprovedModel[] {
    return this.read()?.agents[agent] ?? []
  }

  find(agent: string, id: string): PiDurableApprovedModel | null {
    return this.list(agent).find(({ connection }) => piDurableModelId(connection) === id) ?? null
  }

  /** The approved model a chat asked for, or why not. It never answers with another one. */
  resolve(agent: string, id: string, effort: string | null): ResolvedModel {
    const approved = this.find(agent, id)
    if (!approved) {
      const provider = MercuryProviderSchema.safeParse(id.split('/', 1)[0])
      const isAccount = provider.success && mercuryProvider(provider.data).kind === 'account'
      return {
        outcome: piDurableModelProblem(
          isAccount ? 'unsupported-subscription' : 'unavailable-model',
          id
        )
      }
    }
    const known = approved.efforts.find((level) => level === effort) ?? null
    if (effort !== null && known === null) {
      return { outcome: piDurableModelProblem('unsupported-effort', id) }
    }
    const problem = this.problem(approved)
    return problem ? { outcome: piDurableModelProblem(problem, id) } : { approved, effort: known }
  }

  problem(approved: PiDurableApprovedModel): PluginAgentModelProblem | null {
    if (approved.needsKey && this.key(approved) === null) {
      return 'missing-credential'
    }
    const { price, billingKind } = piDurableModelPrice(approved)
    return price === null && billingKind !== 'flat' ? 'missing-price' : null
  }

  /** Where a request goes and what signs it, made as it is sent and kept nowhere. */
  authorize(approved: PiDurableApprovedModel): { url: URL; headers: Record<string, string> } {
    return buildUpstreamHeadersAndUrl({
      connection: approved.connection,
      secret: this.key(approved)
    })
  }

  destination({ connection }: PiDurableApprovedModel): string {
    return buildUpstreamHeadersAndUrl({ connection, secret: 'no-key-needed-to-name-the-host' }).url
      .host
  }

  /** The approval that was replaced, if any, or why nothing was saved. `beforeSave` runs once
   *  nothing is left to refuse, and one that throws leaves everything as it was. */
  approve(
    agent: string,
    request: PluginAgentModelApproval,
    beforeSave: () => void
  ): { replaced: PiDurableApprovedModel | null } | (PluginAgentModelOutcome & { kind: 'refused' }) {
    const id = `${request.provider}/${request.model}`
    const refuse = (problem: PluginAgentModelProblem) => ({
      kind: 'refused' as const,
      problem,
      message: piDurableModelProblem(problem, id).message
    })
    const provider = MercuryProviderSchema.safeParse(request.provider)
    if (!provider.success) {
      return {
        kind: 'refused',
        problem: 'unavailable-model',
        message: `Quirky can't call a provider named ${request.provider}.`
      }
    }
    const { kind, billing, protocol } = mercuryProvider(provider.data)
    if (kind === 'account') {
      return refuse('unsupported-subscription')
    }
    const billed = request.billing ?? (billing === 'choose' ? 'token' : billing)
    const connection = MercuryConnectionSchema.safeParse({
      provider: provider.data,
      model: request.model,
      protocol: request.protocol ?? protocol,
      ...(request.endpoint ? { endpoint: request.endpoint } : {}),
      billing:
        billed === 'flat'
          ? { kind: 'flat' }
          : { kind: 'token', ...(request.rates ? { rates: request.rates } : {}) }
    })
    if (!connection.success) {
      return {
        kind: 'refused',
        problem: 'unavailable-model',
        message:
          kind === 'endpoint'
            ? 'Name its endpoint: an https URL, or an http one on this computer, with no key in it.'
            : `${provider.data} can't be called with that endpoint, protocol or billing.`
      }
    }
    if (kind === 'key' && !request.apiKey) {
      return refuse('missing-credential')
    }
    const approved: PiDurableApprovedModel = {
      connection: connection.data,
      efforts: [...new Set(request.efforts)],
      contextWindow: request.contextWindow,
      maxOutputTokens: request.maxOutputTokens,
      credentialRef: randomBytes(16).toString('hex'),
      needsKey: request.apiKey !== undefined
    }
    if (piDurableModelPrice(approved).price === null && billed !== 'flat') {
      return refuse('missing-price')
    }
    if (request.apiKey && !this.credentials.protectionAvailable()) {
      return {
        kind: 'refused',
        problem: 'unprotected-credential',
        message: "This computer can't protect a saved key now, so none was saved."
      }
    }
    beforeSave()
    if (request.apiKey) {
      this.credentials.save(approved.credentialRef, request.apiKey)
    }
    const replaced = this.find(agent, id)
    this.replace(agent, replaced, approved)
    return { replaced }
  }

  remove(agent: string, id: string): PiDurableApprovedModel | null {
    const removed = this.find(agent, id)
    if (removed) {
      this.replace(agent, removed, null)
    }
    return removed
  }

  /** Null for one that can't be opened as for one never given: either way no request can be signed. */
  private key({ credentialRef }: PiDurableApprovedModel): string | null {
    try {
      return this.credentials.open(credentialRef)
    } catch {
      return null
    }
  }

  private replace(
    agent: string,
    old: PiDurableApprovedModel | null,
    next: PiDurableApprovedModel | null
  ): void {
    const agents = this.read()?.agents ?? {}
    const kept = (agents[agent] ?? []).filter(
      ({ credentialRef }) => credentialRef !== old?.credentialRef
    )
    this.write({ version: 1, agents: { ...agents, [agent]: next ? [...kept, next] : kept } })
    if (old) {
      this.credentials.remove(old.credentialRef)
    }
  }

  private read(): Approvals | null {
    if (this.saved === undefined) {
      try {
        this.saved = this.load()
      } catch (error) {
        // Nothing readable is approved, so nothing is: every pick of a model is then refused.
        console.warn('[pi-durable] the approved models could not be read:', error)
        this.saved = null
      }
    }
    return this.saved
  }

  private load(): Approvals | null {
    let text: string
    try {
      text = readFileSync(join(this.directory, APPROVALS_FILE), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
    const parsed = approvalsSchema.safeParse(JSON.parse(text))
    if (!parsed.success) {
      throw new Error(`${APPROVALS_FILE} is not a list of approved models`)
    }
    return parsed.data
  }

  private write(approvals: Approvals): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.directory, `.${APPROVALS_FILE}.${randomUUID()}`)
    writeFileSync(temporary, JSON.stringify(approvals, null, 2), { mode: 0o600 })
    renameSync(temporary, join(this.directory, APPROVALS_FILE))
    this.saved = approvals
  }
}
