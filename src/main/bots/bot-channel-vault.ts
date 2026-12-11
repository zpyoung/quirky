import { z } from 'zod'
import type { BotExternalChannel } from '../../shared/bots/bot-types'
import { getSecretStore } from '../../shared/secret-store'
import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'
import type { BotSideStore } from './bot-side-store'

const vaultSchema = z.record(z.string(), z.string())

/** The desktop host never falls back to plaintext when Keychain protection is unavailable. */
export class BotChannelVault {
  private readonly writes = new Map<string, Promise<void>>()

  constructor(private readonly store: Pick<BotSideStore, 'getSetting' | 'setSetting'>) {}

  private records(kind: BotExternalChannel): Record<string, string> {
    const raw = this.store.getSetting(`channel-secrets:${kind}`)
    return raw === undefined ? {} : vaultSchema.parse(raw)
  }

  list(kind: BotExternalChannel): string[] {
    return Object.keys(this.records(kind))
  }

  save(
    kind: BotExternalChannel,
    id: string,
    credentials: object,
    assertCurrent?: () => void
  ): Promise<void> {
    return runKeyedSerializedOperation(this.writes, kind, async () => {
      const secrets = getSecretStore()
      if (
        !(await secrets.isEncryptionAvailable()) ||
        (await secrets.describeProtectionGap()) !== null
      ) {
        throw new Error('Quirky needs Keychain protection before saving this connection.')
      }
      const ciphertext = (await secrets.encryptString(JSON.stringify(credentials))).toString(
        'base64'
      )
      assertCurrent?.()
      this.store.setSetting(`channel-secrets:${kind}`, { ...this.records(kind), [id]: ciphertext })
    })
  }

  async read(kind: BotExternalChannel, id: string): Promise<unknown> {
    const records = this.records(kind)
    if (!Object.hasOwn(records, id)) {
      return null
    }
    const secrets = getSecretStore()
    if (
      !(await secrets.isEncryptionAvailable()) ||
      (await secrets.describeProtectionGap()) !== null
    ) {
      throw new Error('Quirky could not open the protected channel credentials.')
    }
    try {
      return JSON.parse(await secrets.decryptString(Buffer.from(records[id], 'base64')))
    } catch {
      throw new Error('Quirky could not open the protected channel credentials.')
    }
  }

  remove(kind: BotExternalChannel, id: string): Promise<void> {
    return runKeyedSerializedOperation(this.writes, kind, async () => {
      const records = this.records(kind)
      if (Object.hasOwn(records, id)) {
        delete records[id]
        this.store.setSetting(`channel-secrets:${kind}`, records)
      }
    })
  }
}
