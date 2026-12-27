/**
 * Project Resources policies on a real managed Pi-Bolt request (FAB-166) and an agent-proposed
 * knowledge entry handed off only by its owner (FAB-167), at the Pi-Bolt pilot seam: the
 * extension is the real packed one, the program is the stand-in, and the resources plugin is
 * the built first-party one from the preset profile. The stand-in records every model request
 * the extension leaves behind, so delivered text is asserted on what was actually sent.
 *
 * Re-resolution honesty: in real Pi a compaction, fork or handoff rebuilds context, and the
 * pinned-context module re-asks the manifest on every context build. The stand-in rebuilds
 * context on every request and refuses compact on a small session, so the steps below prove
 * re-resolution on the next request and on a fresh Pi session, not Pi's own compaction
 * summary path. The evidence shape is asserted fail-closed (unresolved blocks the request).
 */

import { existsSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { z } from 'zod'
import {
  allowAgent,
  capture,
  closeSettings,
  composerStop,
  expectReply,
  lookAtPiBolt,
  openNewChat,
  openPluginSettings,
  packPlugin,
  reviewModules,
  send
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { project, runResources, withRepository } from './helpers/project-resources-profile'
import { withPresetApp } from './helpers/preset-workspaces'
import { expect, test } from './helpers/quirky-app'

const KNOWLEDGE = 'Imports take their limit from the settings.'
const REQUIRED_LABEL = 'Required ship note'
const REQUIRED_MARKER = 'REQUIRED-MARKER-7421 ships on Tuesday'
const ONDEMAND_MARKER = 'ONDEMAND-MARKER-7422 handle only'
const REFERENCE_MARKER = 'REFERENCE-MARKER-7423 retrieve later'
const HUMANONLY_LABEL = 'People only diary'
const HUMANONLY_MARKER = 'HUMANONLY-MARKER-7424 never sent'
const EVIDENCE_MARKER = 'EVIDENCE-MARKER-7425 frozen copy missing'

const savedSchema = z.object({
  ok: z.literal(true),
  value: z.looseObject({
    entry: z.looseObject({ id: z.string(), revision: z.number() })
  })
})
const listedSchema = z.object({
  ok: z.literal(true),
  value: z.object({
    items: z.array(
      z.looseObject({
        id: z.string(),
        revision: z.number(),
        binding: z.looseObject({ revision: z.number() })
      })
    )
  })
})
const okSchema = z.object({ ok: z.literal(true) })

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('managed Pi request carries only permitted resource text, across revocation and a fresh session', async function ({}, testInfo) {
  test.setTimeout(600_000)
  const standIn = createPiBoltStandIn({ platform: 'linux-x64' })
  try {
    await packPlugin(standIn)
    await withRepository(async function (base, repository) {
      await withPresetApp(
        testInfo,
        { base, repository },
        {
          env: {
            PATH: standIn.binDir + delimiter + (process.env.PATH ?? ''),
            PI_CODING_AGENT_DIR: standIn.agentDir
          },
          plugins: [{ pluginKey: 'quirky.pi-bolt', root: standIn.pluginDir }]
        },
        async function ({ page }) {
          let operations = 0
          const operation = function () {
            operations += 1
            return `resources-pi-${Date.now()}-${operations}`
          }
          const seed = async function (label: string, marker: string, policy: string) {
            const saved = savedSchema.parse(
              await runResources(page, 'resources.save', {
                projectKey: project,
                operationId: operation(),
                target: { kind: 'snippet', text: marker },
                label
              })
            ).value.entry
            const listed = listedSchema.parse(
              await runResources(page, 'resources.list', {
                projectKey: project,
                only: saved.id
              })
            ).value.items[0]
            okSchema.parse(
              await runResources(page, 'resources.share', {
                projectKey: project,
                operationId: operation(),
                id: listed.id,
                expectedRevision: listed.revision,
                visibility: 'agents'
              })
            )
            okSchema.parse(
              await runResources(page, 'policies.setOverride', {
                projectKey: project,
                operationId: operation(),
                scopeKind: 'resource',
                scopeId: listed.id,
                policy
              })
            )
            return listed.id
          }
          const loggedMessageSchema = z.looseObject({
            timestamp: z.number().optional(),
            content: z
              .array(z.looseObject({ type: z.string(), text: z.string().optional() }))
              .optional()
          })
          const requestEntries = function () {
            const log = join(standIn.agentDir, 'stand-in-requests.jsonl')
            if (!existsSync(log)) {
              throw new Error(
                `stand-in request log missing at ${log}; prompts recorded: ${standIn.prompts().length}`
              )
            }
            return readFileSync(log, 'utf8')
              .trim()
              .split('\n')
              .filter(function (line) {
                return line.length !== 0
              })
              .map(function (line) {
                const parsed = z.object({ messages: z.array(z.string()) }).parse(JSON.parse(line))
                return parsed.messages.map(function (entry) {
                  return loggedMessageSchema.parse(JSON.parse(entry))
                })
              })
          }
          // Only segments Quirky injected for this request (timestamp 0, the pinned-context
          // prepend): transcript echoes such as tool-call arguments never count here.
          const injectedTextOf = function (
            messages: readonly {
              timestamp?: number
              content?: { type: string; text?: string }[]
            }[]
          ) {
            const texts: string[] = []
            for (const message of messages) {
              if (message.timestamp !== 0) {
                continue
              }
              for (const part of message.content ?? []) {
                if (part.type === 'text') {
                  texts.push(part.text ?? '')
                }
              }
            }
            return texts.join('\n')
          }
          const latestRequest = function () {
            const sent = requestEntries()
            const last = sent.at(-1)
            return last ? injectedTextOf(last) : ''
          }
          const requestCount = function () {
            return requestEntries().length
          }
          const openPiChat = async function () {
            const chat = await openNewChat(page)
            const picker = await lookAtPiBolt(page, chat, async function (open) {
              await expect(open.getByText('Stub Large').first()).toBeVisible()
            })
            await page.keyboard.press('Escape')
            await expect(picker).toBeHidden()
            return chat
          }

          await allowAgent(page, standIn)
          await openPluginSettings(page)
          const dialog = await reviewModules(page)
          await dialog.getByRole('checkbox', { name: /^Pinned context/ }).click()
          await dialog.getByRole('checkbox', { name: /^Project knowledge/ }).click()
          await dialog.getByRole('button', { name: 'Allow modules' }).click()
          await expect(dialog).toBeHidden()
          await closeSettings(page)

          const requiredId = await seed(REQUIRED_LABEL, REQUIRED_MARKER, 'required')
          await seed('On demand note', ONDEMAND_MARKER, 'on-demand')
          await seed('Reference note', REFERENCE_MARKER, 'reference')
          await seed(HUMANONLY_LABEL, HUMANONLY_MARKER, 'human-only')

          const chat = await openPiChat()
          await send(page, chat, 'hello from quirky')
          await expectReply(chat, 'Stand-in reply to: hello from quirky')
          expect(latestRequest()).toContain(REQUIRED_MARKER)
          expect(latestRequest()).toContain('instructionAuthority')
          expect(latestRequest()).not.toContain(ONDEMAND_MARKER)
          expect(latestRequest()).not.toContain(REFERENCE_MARKER)
          expect(latestRequest()).not.toContain(HUMANONLY_MARKER)
          expect(latestRequest()).not.toContain(HUMANONLY_LABEL)

          // The agent itself proposes knowledge through its tool. Nothing is sent to a
          // model until the owner approves it in the Context dialog.
          await send(page, chat, 'propose that imports take their limit from the settings')
          await expectReply(chat, 'Proposed.')
          await send(page, chat, 'what imports limit settings did you get first')
          await expectReply(
            chat,
            'Stand-in reply to: what imports limit settings did you get first'
          )
          expect(latestRequest()).not.toContain(KNOWLEDGE)

          await chat.getByRole('button', { name: 'Context', exact: true }).click()
          const knowledge = page
            .getByRole('dialog', { name: 'Pinned context' })
            .getByRole('region', { name: 'Project knowledge' })
          const proposed = knowledge
            .locator('[data-knowledge-entry]')
            .filter({ hasText: KNOWLEDGE })
          await expect(proposed).toContainText('Waiting for you')
          await proposed.getByRole('button', { name: 'Approve' }).click()
          await expect(proposed).not.toContainText('Waiting for you')
          await capture(page, testInfo, 'resources-knowledge-approved')
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog', { name: 'Pinned context' })).toBeHidden()

          await send(page, chat, 'what imports limit settings came through now')
          await expectReply(chat, 'Stand-in reply to: what imports limit settings came through now')
          expect(latestRequest()).toContain(KNOWLEDGE)

          // Revocation re-resolves on the next request: the required text is gone.
          okSchema.parse(
            await runResources(page, 'policies.setOverride', {
              projectKey: project,
              operationId: operation(),
              scopeKind: 'resource',
              scopeId: requiredId,
              policy: 'human-only'
            })
          )
          await send(page, chat, 'after revoke imports limit settings check')
          await expectReply(chat, 'Stand-in reply to: after revoke imports limit settings check')
          expect(latestRequest()).not.toContain(REQUIRED_MARKER)
          expect(latestRequest()).not.toContain(REQUIRED_LABEL)

          // A fresh Pi session rebuilds context and re-resolves the same way, while the
          // owner-approved knowledge entry is project-wide and still delivered.
          const second = await openPiChat()
          await send(page, second, 'hello imports limit settings please')
          await expectReply(second, 'Stand-in reply to: hello imports limit settings please')
          expect(latestRequest()).toContain(KNOWLEDGE)
          expect(latestRequest()).not.toContain(REQUIRED_MARKER)
          expect(latestRequest()).not.toContain(HUMANONLY_MARKER)

          // Evidence without a verified frozen copy fails closed instead of sending text.
          const evidenceId = await seed('Evidence note', EVIDENCE_MARKER, 'evidence')
          const beforeEvidence = requestCount()
          const blockedReply = 'Stand-in reply to: evidence check imports limit settings one'
          const repliesBefore = await second.getByText(blockedReply).count()
          const unresolvedNote = 'Agent resources: 1 offered and 1 required input unresolved.'
          const notesBefore = await second.getByText(unresolvedNote).count()
          await send(page, second, 'evidence check imports limit settings one')
          await expect(second.getByText(unresolvedNote).nth(notesBefore)).toBeVisible({
            timeout: 30_000
          })
          await expect(composerStop(second)).toBeHidden({ timeout: 30_000 })
          expect(requestCount()).toBe(beforeEvidence)
          expect(await second.getByText(blockedReply).count()).toBe(repliesBefore)
          await send(page, second, 'evidence check imports limit settings two')
          await expect(second.getByText(unresolvedNote).nth(notesBefore)).toBeVisible({
            timeout: 30_000
          })
          await expect(composerStop(second)).toBeHidden({ timeout: 30_000 })
          expect(requestCount()).toBe(beforeEvidence)
          expect(await second.getByText(blockedReply).count()).toBe(repliesBefore)
          okSchema.parse(
            await runResources(page, 'policies.setOverride', {
              projectKey: project,
              operationId: operation(),
              scopeKind: 'resource',
              scopeId: evidenceId,
              policy: 'human-only'
            })
          )
          await send(page, second, 'evidence lifted imports limit settings now')
          await expectReply(second, 'Stand-in reply to: evidence lifted imports limit settings now')
          expect(requestCount()).toBeGreaterThan(beforeEvidence)
          expect(latestRequest()).not.toContain(EVIDENCE_MARKER)
          expect(latestRequest()).not.toContain(REQUIRED_MARKER)
          expect(latestRequest()).toContain(KNOWLEDGE)

          // With the provider off the manifest is unavailable and ordinary chat carries on.
          await openPluginSettings(page)
          await page.getByRole('switch', { name: 'Disable Project Resources' }).click()
          await expect(page.getByRole('switch', { name: 'Enable Project Resources' })).toBeVisible()
          await closeSettings(page)
          await send(page, second, 'hello from quirky')
          await expectReply(second, 'Stand-in reply to: hello from quirky')
        }
      )
    })
  } finally {
    standIn.dispose()
  }
})
