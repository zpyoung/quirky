import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { allModulesPluginCases } from './all-modules-request-cases.mjs'
import { changeImpactCases } from './change-impact-cases.mjs'
import { contractChangeCases } from './contract-change-cases.mjs'
import { loadHost, openHost, shippedExtension } from './harness-bridge-host.mjs'
import { packCodeIntelligence, withCodeIntelligence } from './running-code-intelligence.mjs'
import { withLanguageServers } from './shared-language-servers.mjs'

/** A copy of the released plugin whose manifest `change` has edited. */
function changedRelease(release, folder, change) {
  const copy = mkdtempSync(path.join(folder, 'changed-'))
  cpSync(release, copy, { recursive: true })
  const file = path.join(copy, 'quirky-plugin.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  change(manifest)
  writeFileSync(file, JSON.stringify(manifest))
  return copy
}

/** Runs every case on the real program and the real plugin with a stand-in model. */
async function runChangeImpactChecks(command, only, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-change-impact-'))
  let failures = 0
  try {
    const host = await loadHost(folder)
    const extension = await shippedExtension(host)
    const release = await packCodeIntelligence(host, folder)
    const cases = [...changeImpactCases, ...contractChangeCases, ...allModulesPluginCases]
    for (const { title, run } of cases) {
      if (only && !title.includes(only)) {
        continue
      }
      const chats = []
      const openAnother = async (options) => {
        const chat = await openHost(host, { command, extension, ...options })
        chats.push(chat)
        return chat
      }
      try {
        await withLanguageServers(host, async (servers) => {
          const service = { languageServers: servers.servers }
          const withPlugin = (change, use) =>
            withCodeIntelligence(host, changedRelease(release, folder, change), use, service)
          const rig = { host, servers, openAnother, withPlugin }
          await withCodeIntelligence(host, release, (plugin) => run({ ...rig, plugin }), service)
        })
        print(`✓ ${title}`)
      } catch (error) {
        failures += 1
        const rows = await Promise.all(chats.map((chat) => chat.statusRows()))
        const log = [...chats.flatMap((chat) => chat.log), ...rows.flat()]
        print(`✗ ${title}\n    ${error.stack}\n    ${log.join('\n    ')}`)
      } finally {
        for (const chat of chats) {
          await chat.close()
        }
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-change-impact-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  process.exitCode = await runChangeImpactChecks(path.resolve(command), only)
}
