import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentSessionModelOption } from '../../shared/agent-session-wire'
import {
  PLUGIN_AGENT_EFFORTS,
  type PluginAgentModelApproval,
  type PluginAgentModelOutcome,
  type PluginAgentModels
} from '../../shared/plugins/plugin-agent-model'
import { MercuryMessagesRelay } from '../mercury/mercury-messages-relay'
import { LedgerSpendGate } from '../mercury/mercury-spend-gate'
import { MERCURY_PRICE_BOOK } from '../mercury/mercury-spend-prices'
import { MercurySpendLedger, type MercurySpendScope } from '../mercury/mercury-spend-ledger'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import {
  PiDurableModelApprovals,
  piDurableModelId,
  piDurableModelPrice,
  type PiDurableApprovedModel
} from './durable-model-approvals'
import { piDurableModelProblem } from './durable-model-outcome'

/** What a chat that picked no model runs, and the only one there is until a person approves more. */
export const PRACTICE_MODEL_ID = 'quirky/practice'

const SPEND_HEARTBEAT_MS = 30_000
const RETRY_DELAY_MS = 2_000

/** The spend record's name for an agent: beside the Mercury profiles, under the same shared limit. */
export const piDurableSpendKey = (agent: string): string => `agent/${agent}`

/** What sending one request takes: the loopback route and the record it is counted in. */
export type PiDurableModelProvider = { relay: MercuryMessagesRelay; ledger: MercurySpendLedger }

type OpenProvider = PiDurableModelProvider & { users: number; heartbeat: NodeJS.Timeout }

const effortLabel = (effort: string): string => `${effort[0]?.toUpperCase()}${effort.slice(1)}`

/** A record that is busy, or a newer Quirky's, never stops what was done with it. */
function releaseLedger(ledger: MercurySpendLedger): void {
  try {
    ledger.release()
  } catch (error) {
    // The next holder's heartbeat closes what this one could not.
    console.warn('[pi-durable] the spending record was not released:', error)
  }
}

/** Every Pi Durable agent's models on this host: what is approved, and the one way to call them. */
export class PiDurableModelAccess {
  readonly approvals: PiDurableModelApprovals
  /** Between a request that failed and its next try, doubled each time. */
  retryDelayMs = RETRY_DELAY_MS
  private readonly spendDirectory: string
  private readonly listeners = new Set<(change: { agent: string }) => void>()
  private provider: OpenProvider | null = null

  constructor(stateDirectory: string) {
    this.approvals = new PiDurableModelApprovals(stateDirectory)
    this.spendDirectory = join(stateDirectory, 'mercury')
  }

  onChanged(listener: (change: { agent: string }) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Opened with the first session that calls a model, so a host with none keeps no record open. */
  openProvider(): PiDurableModelProvider {
    this.provider ??= this.createProvider()
    this.provider.users += 1
    return this.provider
  }

  async closeProvider(used: PiDurableModelProvider): Promise<void> {
    const provider = this.provider
    if (provider?.relay !== used.relay || --provider.users > 0) {
      return
    }
    this.provider = null
    clearInterval(provider.heartbeat)
    await provider.relay.close()
    releaseLedger(provider.ledger)
  }

  /** The models a chat may pick, the practice one first because it is what no pick means. */
  options(agent: string): AgentSessionModelOption[] {
    return [
      {
        id: PRACTICE_MODEL_ID,
        label: 'Practice model',
        description: 'Calls no AI model. Its answers are fixed text.',
        isDefault: true,
        efforts: []
      },
      ...this.approvals.list(agent).map((approved): AgentSessionModelOption => {
        const id = piDurableModelId(approved.connection)
        const problem = this.approvals.problem(approved)
        return {
          id,
          label: id,
          description: problem
            ? piDurableModelProblem(problem, id).message
            : `Sent to ${this.approvals.destination(approved)} with the key saved on this computer.`,
          isDefault: false,
          efforts: PLUGIN_AGENT_EFFORTS.filter((effort) => approved.efforts.includes(effort)).map(
            (value) => ({ value, label: effortLabel(value) })
          )
        }
      })
    ]
  }

  summary(agent: string, title: string): PluginAgentModels {
    const readSpending = (
      ledger: MercurySpendLedger
    ): Pick<PluginAgentModels, 'unattended' | 'spending'> => ({
      unattended: ledger.controls(piDurableSpendKey(agent)).unattended,
      spending: ledger
        .totals(piDurableSpendKey(agent))
        .map(({ period, limitMicros, projectedMicros }) => ({
          period,
          limitMicros,
          usedMicros: projectedMicros
        }))
    })
    return {
      title,
      models: this.approvals.list(agent).map((approved) => {
        const { price, billingKind, ratesJson } = piDurableModelPrice(approved)
        return {
          id: piDurableModelId(approved.connection),
          destination: this.approvals.destination(approved),
          efforts: approved.efforts,
          contextWindow: approved.contextWindow,
          maxOutputTokens: approved.maxOutputTokens,
          price:
            billingKind === 'flat'
              ? { source: 'flat' }
              : !price
                ? { source: 'unknown' }
                : ratesJson
                  ? { source: 'your-rates', rates: price }
                  : { source: 'price-book', version: MERCURY_PRICE_BOOK.version },
          problem: this.approvals.problem(approved)
        }
      }),
      // Reading a host that never spent anything leaves it without a record.
      ...(existsSync(this.spendDirectory)
        ? this.withLedger(readSpending)
        : { unattended: false, spending: [] })
    }
  }

  approve(
    agent: string,
    title: string,
    request: PluginAgentModelApproval
  ): PluginAgentModelOutcome {
    // The limit first, so a model is never usable without the one it was approved under.
    const saved = this.approvals.approve(agent, request, () => this.saveSpending(agent, request))
    if ('kind' in saved) {
      return saved
    }
    this.changed(agent, saved.replaced)
    return { kind: 'saved', models: this.summary(agent, title) }
  }

  private saveSpending(
    agent: string,
    { dailyLimitMicros, unattended }: PluginAgentModelApproval
  ): void {
    if (dailyLimitMicros === undefined && unattended === undefined) {
      return
    }
    try {
      this.withLedger((ledger) => {
        const profileKey = piDurableSpendKey(agent)
        const scope: MercurySpendScope = { scope: 'profile', profileKey }
        const isSaved =
          (dailyLimitMicros === undefined ||
            ledger.setLimit(scope, 'day', dailyLimitMicros, ledger.limit(scope, 'day'))) &&
          (unattended === undefined ||
            ledger.setControls(profileKey, ledger.controls(profileKey).revision, { unattended }))
        if (!isSaved) {
          throw new Error('Someone changed the limits at the same time')
        }
      })
    } catch (cause) {
      throw new Error(
        "The model was not approved, because Quirky couldn't save its limit. Try again in a moment.",
        { cause }
      )
    }
  }

  remove(agent: string, title: string, id: string): PluginAgentModelOutcome {
    const removed = this.approvals.remove(agent, id)
    if (!removed) {
      return {
        kind: 'refused',
        problem: 'unavailable-model',
        message: `${id} is not approved here, so nothing changed.`
      }
    }
    this.changed(agent, removed)
    return { kind: 'saved', models: this.summary(agent, title) }
  }

  /** Listeners hear first, so a session can say why the request that is now cut has ended. */
  private changed(agent: string, replaced: PiDurableApprovedModel | null): void {
    this.listeners.forEach((listener) => listener({ agent }))
    if (replaced) {
      this.provider?.relay.revokeCredential(replaced.credentialRef)
    }
  }

  private withLedger<T>(read: (ledger: MercurySpendLedger) => T): T {
    if (this.provider) {
      return read(this.provider.ledger)
    }
    const ledger = new MercurySpendLedger({ directory: this.spendDirectory })
    try {
      return read(ledger)
    } finally {
      releaseLedger(ledger)
    }
  }

  private createProvider(): OpenProvider {
    const ledger = new MercurySpendLedger({ directory: this.spendDirectory })
    const beat = (): void => {
      try {
        ledger.heartbeat()
      } catch (error) {
        // Every reservation is refused while the record can't be written.
        console.warn('[pi-durable] the spending record is unavailable:', error)
      }
    }
    beat()
    const heartbeat = setInterval(beat, SPEND_HEARTBEAT_MS)
    heartbeat.unref()
    const relay = new MercuryMessagesRelay({
      // Every route signs its own requests, so the relay is never asked to open a key.
      openCredential: () => null,
      spend: new LedgerSpendGate(ledger),
      onProviderFault: () => {},
      onRouteRevoked: (launchId) => {
        try {
          ledger.closeLaunch(launchId)
        } catch {
          // The next heartbeat that can write closes them.
        }
      }
    })
    return { relay, ledger, heartbeat, users: 0 }
  }
}

const accessByDirectory = new Map<string, PiDurableModelAccess>()

export function piDurableModelAccess(
  stateDirectory: string = getProfileUserDataPath()
): PiDurableModelAccess {
  const access = accessByDirectory.get(stateDirectory) ?? new PiDurableModelAccess(stateDirectory)
  accessByDirectory.set(stateDirectory, access)
  return access
}
