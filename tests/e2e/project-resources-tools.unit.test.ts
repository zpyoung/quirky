import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { toolCatalog, toolResult } from '../../src/shared/plugins/plugin-tools'
import { pluginManifestSchema, qualifiedPluginKey } from '../../src/shared/plugins/plugin-manifest'
import type { PluginInvocation } from '../../src/shared/plugins/plugin-host-protocol'
import { invokePluginCommand } from '../../src/main/plugins/plugin-command-invocation'
import { applyProposal } from '../../plugins/project-resources/src/agent-resource-commands'
import { suggestionsToolsCommand } from '../../plugins/project-resources/src/suggestion-tools'
import {
  APP,
  entryOf,
  nextOperation,
  prepareResourceCommands
} from '../../plugins/project-resources/src/fixtures/command-caller'

const { call, context } = prepareResourceCommands()
const suggestionsTools = suggestionsToolsCommand(applyProposal)

const entrySchema = z.looseObject({
  id: z.string(),
  revision: z.number(),
  binding: z.looseObject({ revision: z.number() })
})
const listedSchema = z.object({
  ok: z.literal(true),
  value: z.object({ items: z.array(entrySchema) })
})

async function sharedEntry(text: string) {
  const saved = entryOf(
    await call('resources.save', {
      projectKey: APP,
      operationId: nextOperation(),
      target: { kind: 'snippet', text },
      label: 'Cache note'
    })
  ).entry
  const before = listedSchema.parse(
    await call('resources.list', { projectKey: APP, only: saved.id })
  ).value.items[0]
  if (!before) {
    throw new Error('unreachable')
  }
  await call('resources.share', {
    projectKey: APP,
    operationId: nextOperation(),
    id: before.id,
    expectedRevision: before.revision,
    visibility: 'agents'
  })
  const shared = listedSchema.parse(
    await call('resources.list', { projectKey: APP, only: saved.id })
  ).value.items[0]
  if (!shared) {
    throw new Error('unreachable')
  }
  return shared
}

function shippedPlugin() {
  const source = readFileSync('plugins/project-resources/quirky-plugin.json', 'utf8')
  const manifest = pluginManifestSchema.parse(
    JSON.parse(source.replaceAll('__FIRST_V2_HOST__', '2.0.0'))
  )
  return {
    manifest,
    pluginKey: qualifiedPluginKey(manifest),
    projectScopes: [APP],
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: 'test',
    generation: 'current'
  }
}

const controller = {
  ensure: async () => ({
    commands: ['suggestions.tools'],
    invokeCommand: async (_id: string, args: unknown, caller?: PluginInvocation) =>
      suggestionsTools(
        context(
          caller
            ? { kind: caller.kind, subject: caller.subject, projectKeys: caller.projectKeys }
            : undefined
        ),
        args,
        () => {}
      ),
    deliverEvent: vi.fn(),
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: vi.fn(),
    onExit: vi.fn()
  })
}

const cli = { kind: 'local-cli' as const, subject: 'agent-session' }

const plugin = shippedPlugin()

const invokeTools = (request: object) =>
  invokePluginCommand(controller, () => plugin, plugin.pluginKey, 'suggestions.tools', request, cli)

const okValue = (reply: unknown) => {
  const parsed = toolResult.parse(reply)
  if (!parsed.ok) {
    throw new Error('unreachable')
  }
  return parsed.value
}

const ackValue = z.object({ suggestionId: z.string(), outcome: z.string() })
const searchValue = z.object({
  hits: z.array(z.looseObject({ id: z.string(), handle: z.string().optional() }))
})
const readValue = z.looseObject({
  id: z.string(),
  title: z.string().optional(),
  guidance: z.string().optional()
})

it('routes a local agent proposal through the declared tools command to owner acceptance', async () => {
  expect(plugin.manifest.contributes.tools).toBe('suggestions.tools')
  const entry = await sharedEntry('Dispatch cache note')
  const catalog = toolCatalog.parse(await invokeTools({ method: 'list', projectKey: APP }))
  expect(catalog.skill.name).toBe('project-resources')
  expect(catalog.tools.map((tool) => tool.name)).toEqual([
    'propose_resource',
    'search_resources',
    'read_resource'
  ])
  const ack = ackValue.parse(
    okValue(
      await invokeTools({
        method: 'call',
        projectKey: APP,
        name: 'propose_resource',
        input: {
          operationId: nextOperation(),
          payload: {
            sources: [
              {
                resourceId: entry.id,
                revision: entry.revision,
                bindingRevision: entry.binding.revision
              }
            ],
            purpose: 'Release checklist',
            suggestedCollectionId: null,
            rationale: 'The cache note decided the release.',
            retain: 'reference'
          }
        }
      })
    )
  )
  const listed = z
    .object({
      ok: z.literal(true),
      value: z.object({
        items: z.array(
          z.looseObject({
            id: z.string(),
            state: z.string(),
            revision: z.number(),
            digest: z.string(),
            author: z.looseObject({ kind: z.string(), name: z.string() })
          })
        )
      })
    })
    .parse(await call('suggestions.list', { projectKey: APP })).value.items
  const draft = listed.find((one) => one.id === ack.suggestionId)
  expect(draft).toMatchObject({
    state: 'pending',
    author: { kind: 'agent', name: 'agent-session' }
  })
  if (!draft) {
    throw new Error('unreachable')
  }
  const accepted = z
    .object({
      ok: z.literal(true),
      value: z.looseObject({
        suggestion: z.looseObject({ state: z.string(), resultResourceIds: z.array(z.string()) })
      })
    })
    .parse(
      await call('suggestions.accept', {
        projectKey: APP,
        operationId: nextOperation(),
        id: draft.id,
        expectedRevision: draft.revision,
        digest: draft.digest
      })
    )
  expect(accepted.value.suggestion).toMatchObject({
    state: 'accepted',
    resultResourceIds: [entry.id]
  })
})

it('routes guarded search and read through the declared tools command, then stops after revocation', async () => {
  const entry = await sharedEntry('Dispatch zebra cache note')
  await call('resources.annotate', {
    projectKey: APP,
    operationId: nextOperation(),
    id: entry.id,
    expectedRevision: entry.revision,
    description: 'Zebra guidance ships Tuesday',
    assumption: null,
    sourceRevision: null
  })
  const fresh = listedSchema.parse(
    await call('resources.list', { projectKey: APP, only: entry.id })
  ).value.items[0]
  if (!fresh) {
    throw new Error('unreachable')
  }
  await call('policies.setOverride', {
    projectKey: APP,
    operationId: nextOperation(),
    scopeKind: 'resource',
    scopeId: entry.id,
    policy: 'on-demand',
    fields: ['title', 'guidance']
  })
  const hits = searchValue.parse(
    okValue(
      await invokeTools({
        method: 'call',
        projectKey: APP,
        name: 'search_resources',
        input: { query: 'cache' }
      })
    )
  ).hits
  const hit = hits[0]
  if (!hit?.handle) {
    throw new Error('unreachable')
  }
  const readReply = okValue(
    await invokeTools({
      method: 'call',
      projectKey: APP,
      name: 'read_resource',
      input: { id: entry.id, revision: fresh.revision, handle: hit.handle }
    })
  )
  const read = readValue.parse(readReply)
  expect(read).toMatchObject({ title: 'Cache note', guidance: 'Zebra guidance ships Tuesday' })
  expect(read).not.toHaveProperty('provenance')
  expect(read).not.toHaveProperty('text')
  await call('policies.setOverride', {
    projectKey: APP,
    operationId: nextOperation(),
    scopeKind: 'resource',
    scopeId: entry.id,
    policy: 'human-only'
  })
  const revoked = toolResult.parse(
    await invokeTools({
      method: 'call',
      projectKey: APP,
      name: 'read_resource',
      input: { id: entry.id, revision: fresh.revision, handle: hit.handle }
    })
  )
  expect(revoked).toEqual({
    ok: false,
    code: 'invalid_argument',
    message: 'The request could not be completed.'
  })
})
