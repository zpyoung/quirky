// Runs chats on the real program with the packed Ownership and Workstreams plugins, a stand-in model
// and stand-in owners.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { exclusiveDomainCases } from './exclusive-domain-cases.mjs'
import { loadHost, openHost, shippedExtension } from './harness-bridge-host.mjs'
import { issueRestartCases } from './issue-restart-cases.mjs'
import { ownershipCases } from './ownership-cases.mjs'
import { ownershipDecisionCases } from './ownership-decision-cases.mjs'
import { packOwnership, withOwnership } from './running-ownership.mjs'

/** The release as it was before a chat could ask it. */
function olderThan(release, folder) {
  const copy = mkdtempSync(path.join(folder, 'older-'))
  cpSync(release, copy, { recursive: true })
  const file = path.join(copy, 'quirky-plugin.json')
  const { contributes, ...manifest } = JSON.parse(readFileSync(file, 'utf8'))
  const { avatarActions: _actions, avatarReadActions: _reads, ...earlier } = contributes
  const { avatarActions: _needed, avatarReadActions: _read, ...requires } = manifest.requires
  writeFileSync(
    file,
    JSON.stringify({ ...manifest, version: '1.0.0', requires, contributes: earlier })
  )
  return copy
}

async function runOwnershipChecks(command, only, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-ownership-checks-'))
  let failures = 0
  try {
    const host = await loadHost(folder)
    const extension = await shippedExtension(host)
    const packed = await packOwnership(host, folder)
    const cases = [
      ...ownershipCases,
      ...ownershipDecisionCases,
      ...exclusiveDomainCases,
      ...issueRestartCases
    ].filter(({ title }) => !only || title.includes(only))
    for (const { title, run } of cases) {
      const chats = []
      const openAnother = async (options) => {
        const chat = await openHost(host, { command, extension, ...options })
        chats.push(chat)
        return chat
      }
      const startedAt = Date.now()
      try {
        await withOwnership(host, packed, async (plugins) => {
          try {
            await run({
              host,
              openAnother,
              plugins,
              packed,
              olderThan: (release) => olderThan(release, folder),
              packAll: (ids) => packOwnership(host, folder, ids)
            })
          } finally {
            for (const chat of chats) {
              await chat.close()
            }
          }
        })
        print(`✓ ${title} (${Math.round((Date.now() - startedAt) / 100) / 10} s)`)
      } catch (error) {
        failures += 1
        print(
          `✗ ${title}\n    ${error.stack}\n    ${chats.flatMap(({ log }) => log).join('\n    ')}`
        )
      }
    }
    return cases.length > 0 && failures === 0 ? 0 : 1
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-ownership-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  process.exitCode = await runOwnershipChecks(path.resolve(command), only)
}
