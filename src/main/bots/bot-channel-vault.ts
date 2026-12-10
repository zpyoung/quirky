import { z } from 'zod'
import type { BotExternalChannel } from '../../shared/bots/bot-types'
import { getSecretStore } from '../../shared/secret-store'
import type { BotSideStore } from './bot-side-store'

const vaultSchema = z.record(z.string(), z.string())

/** The desktop host never falls back to plaintext when Keychain protection is unavailable. */
export class BotChannelVault {
  constructor(private readonly store: Pick<BotSideStore, 'getSetting' | 'setSetting'>) {}

  private records(kind: BotExternalChannel): Record<string, string> {
    const raw = this.store.getSetting(`channel-secrets:${kind}`)
    return raw === undefined ? {} : vaultSchema.parse(raw)
  }

  list(kind: BotExternalChannel): string[] {
    return Object.keys(this.records(kind))
  }

  save(kind: BotExternalChannel, id: string, credentials: object): void {
    const secrets = getSecretStore()
    if (!secrets.isEncryptionAvailable() || secrets.describeProtectionGap() !== null) {
      throw new Error('Quirky needs Keychain protection before saving this connection.')
    }
    const records = this.records(kind)
    const ciphertext = secrets.encryptString(JSON.stringify(credentials)).toString('base64')
    this.store.setSetting(`channel-secrets:${kind}`, { ...records, [id]: ciphertext })
  }

  read(kind: BotExternalChannel, id: string): unknown {
    const records = this.records(kind)
    if (!Object.hasOwn(records, id)) {
      return null
    }
    const secrets = getSecretStore()
    if (!secrets.isEncryptionAvailable() || secrets.describeProtectionGap() !== null) {
      throw new Error('Quirky could not open the protected channel credentials.')
    }
    try {
      return JSON.parse(secrets.decryptString(Buffer.from(records[id], 'base64')))
    } catch {
      throw new Error('Quirky could not open the protected channel credentials.')
    }
  }

  remove(kind: BotExternalChannel, id: string): void {
    const records = this.records(kind)
    if (Object.hasOwn(records, id)) {
      delete records[id]
      this.store.setSetting(`channel-secrets:${kind}`, records)
    }
  }
}
