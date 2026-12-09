import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DnrEngine } from './engine'
import { DnrExtensionRules } from './extension-rules'
import { createDnrRequestState } from './request-state'
import type { DnrRule } from './rule-compilation/rule-types'

const key = randomBytes(32)
vi.mock('../../../../shared/secret-store', () => ({
  hasSecretStore: () => true,
  getSecretStore: () => ({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plain: string) => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
    },
    decryptString: (sealed: Buffer) => {
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12))
      decipher.setAuthTag(sealed.subarray(12, 28))
      return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString()
    }
  })
}))

const id = 'abcdefghijklmnopabcdefghijklmnop'
function block(ruleId: number, urlFilter: string): DnrRule {
  return { id: ruleId, action: { type: 'block' }, condition: { urlFilter } }
}

it('publishes only complete valid updates, and reloads persisted rules without copying them to another session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-dnr-rules-'))
  try {
    const manifest = {
      declarative_net_request: {
        rule_resources: [{ id: 'base', path: 'base.json', enabled: true }]
      }
    }
    await writeFile(join(root, 'base.json'), JSON.stringify([block(1, '||static.test^')]))
    let ephemeral: readonly DnrRule[] = []
    const start = async (
      storage: string,
      version = '1',
      restoreSession: readonly DnrRule[] = []
    ) => {
      const engine = new DnrEngine()
      engine.setExtension(id, { installTime: 1 })
      const extension: Electron.Extension = {
        id,
        url: `chrome-extension://${id}/`,
        name: 'Rule fixture',
        path: root,
        version,
        dynamicId: id,
        manifest
      }
      const rules = new DnrExtensionRules(
        extension,
        root,
        storage,
        engine,
        () => true,
        () => {},
        (next) => {
          ephemeral = next
        }
      )
      await rules.load(restoreSession)
      const blocked = (host: string) =>
        engine.evaluateBeforeRequest(
          {
            url: `https://${host}/script`,
            method: 'GET',
            type: 'script',
            initiator: 'https://testing.test',
            tabId: 1
          },
          createDnrRequestState()
        ).actions[0]?.type === 'block'
      return { rules, blocked }
    }
    const firstStore = join(root, 'one')
    const first = await start(firstStore)
    expect(first.blocked('static.test')).toBe(true)
    await first.rules.updateStaticRules('base', [], [1])
    expect(first.blocked('static.test')).toBe(false)
    await first.rules.updateRules('dynamic', [], [block(2, '||sensitive-rule.test^')])
    await expect(
      first.rules.updateRules(
        'dynamic',
        [2],
        [block(3, '||rejected.test^'), block(3, '||duplicate.test^')]
      )
    ).rejects.toThrow('Duplicate rule ID')
    expect(first.blocked('sensitive-rule.test')).toBe(true)
    expect(first.blocked('rejected.test')).toBe(false)
    await first.rules.updateRules('session', [], [block(4, '||session.test^')])
    expect(first.blocked('session.test')).toBe(true)
    await first.rules.updateEnabledRulesets([], ['base'])
    const saved = await readFile(join(firstStore, 'Quirky Extension Rules', `${id}.sealed`), 'utf8')
    expect(Buffer.from(saved, 'base64').includes(Buffer.from('sensitive-rule'))).toBe(false)
    first.rules.close()
    await expect(first.rules.getRules('dynamic')).rejects.toThrow('no longer loaded')
    const isolated = await start(join(root, 'two'))
    expect(isolated.blocked('sensitive-rule.test')).toBe(false)
    expect(isolated.blocked('static.test')).toBe(true)
    const reopened = await start(firstStore, '1', ephemeral)
    expect(reopened.blocked('sensitive-rule.test')).toBe(true)
    expect(reopened.blocked('session.test')).toBe(true)
    expect(await reopened.rules.getEnabledRulesets()).toEqual([])
    const updated = await start(firstStore, '2')
    expect(updated.blocked('sensitive-rule.test')).toBe(true)
    expect(updated.blocked('session.test')).toBe(false)
    expect(updated.blocked('static.test')).toBe(true)
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})
