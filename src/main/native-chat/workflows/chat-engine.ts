import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { createStructuredAgentSessionId } from '../../../shared/structured-agent-session-create'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  chatActionStyle,
  chatEvent,
  validateChatAction,
  type ChatEvent,
  type ChatTransition
} from '../../../shared/plugins/chat-workflow'
import { createStructuredAgentSessionOperationId } from '../../../shared/structured-agent-session-mutation'
import type { PluginChatRegistry } from '../../plugins/plugin-chat-registry'
import { type ChatRecords, digest, type ChatRecord } from './chat-records'
import {
  admitPanelEvent,
  hasWorkflowPanel,
  MAX_WORKFLOW_EVENT_BYTES,
  matchesWorkflowScope,
  readWorkflowRecord,
  readWorkflowSnapshot
} from './chat-view'

export type ChatBinding = {
  project: string
  workspaceId: string
  workspace: 'git' | 'folder'
  provider: StructuredAgentId
  fence: number
  skills: string[]
  priorMode?: string
}
export type ChatRequest = {
  sessionId: string
  pluginKey: string
  workflowId: string
  operationId: string
  generation: string
  expectedRevision: number
  stepId: string | null
  fence: number
  event: ChatEvent
  confirmed?: boolean
  instanceId?: string
  panelRevision?: string
}
export type ChatAuthority = {
  actor: 'owner' | 'agent' | 'host'
  verify: () => void
  launch?: (request: { target: 'worktree'; prompt: string; sessionId: string }) => Promise<string>
  reconcile?: (sessionId: string) => boolean
}
export type ChatPorts = {
  registry: () => Pick<PluginChatRegistry, 'resolve' | 'readPanel' | 'transition'>
  serialize: <T>(session: string, run: () => Promise<T>) => Promise<T>
  context: (session: string) => Promise<ChatBinding>
  check: (session: string, binding: ChatBinding) => void
  preferences: (
    key: string,
    workflow: string,
    source: string
  ) => Promise<{ values: Record<string, string>; locale: string }>
  policy: (record: ChatRecord) => Promise<void>
  publish: (record: ChatRecord) => Promise<void>
  turn: (record: ChatRecord, operationId: string, text: string) => Promise<void>
  restart: (session: string) => Promise<void>
}

function reviewed(record: ChatRecord, id?: string) {
  const visible = [...record.view.blocks, ...(record.view.rail ?? [])].flatMap((block) => {
    const file = block.artifact
    return file?.format === 'markdown' && record.artifacts[file.id]?.format === 'markdown'
      ? [file.id]
      : []
  })
  if (visible.length !== 1 || (id !== undefined && id !== visible[0])) {
    return null
  }
  const name = visible[0]!
  return digest([name, record.artifacts[name]])
}
function validateEffects(
  previous: ChatRecord | null,
  next: ChatTransition,
  event: ChatEvent,
  confirm?: string
) {
  const launch = next.effects.find((e) => e.kind === 'launch')
  const sends = next.effects.filter((e) => e.kind === 'launch' || e.kind === 'turn')
  if (sends.length > 1 || next.effects.filter((e) => e.kind === 'restart').length > 1) {
    throw new Error('Conflicting workflow effects')
  }
  if (next.effects.some((e) => e.kind === 'restart') && event.kind !== 'resume') {
    throw new Error('Owner resume required')
  }
  if (
    event.kind === 'settled' &&
    next.effects.some(
      (e) =>
        e.kind !== 'store' && (e.kind !== 'turn' || previous?.reminded || previous?.view.stepId)
    )
  ) {
    throw new Error('Automatic turn limit')
  }
  if (event.kind === 'tool' && next.effects.some((e) => e.kind !== 'store')) {
    throw new Error('Owner request required')
  }
  if (next.policy === 'finished' && (!confirm || event.kind !== 'action')) {
    throw new Error('Owner confirmation required')
  }
  if (next.policy === 'finished' && sends.length && !launch) {
    throw new Error('Use an approved launch')
  }
  if (launch) {
    if (
      !previous ||
      !previous.signed ||
      previous.signed !== reviewed(previous, launch.artifact) ||
      confirm !== 'launch' ||
      next.policy !== 'finished' ||
      next.effects.length !== 1 ||
      previous.artifacts[launch.artifact]?.format !== 'markdown'
    ) {
      throw new Error('Unapproved workflow artifact')
    }
  }
  if (confirm === 'authorize' && next.effects.some((e) => e.kind === 'store')) {
    throw new Error('Review changed content before signing')
  }
}

export class ChatEngine {
  constructor(
    readonly records: ChatRecords,
    readonly ports: ChatPorts
  ) {}

  read(session: string) {
    return readWorkflowRecord(this.records, this.ports, session)
  }

  snapshot(sessionId: string, includePanel = false, maxSnapshotBytes?: number) {
    return readWorkflowSnapshot(this.records, this.ports, sessionId, includePanel, maxSnapshotBytes)
  }

  async reconcile(request: Omit<ChatRequest, 'event'>, authority: ChatAuthority) {
    if (
      authority.actor !== 'owner' ||
      request.instanceId !== undefined ||
      request.panelRevision !== undefined
    ) {
      throw new Error('scope_denied')
    }
    return this.records.run(request.sessionId, async () => {
      authority.verify()
      const current = await this.read(request.sessionId)
      if (!current) {
        throw new Error('stale_step')
      }
      const { record, route } = current
      const receipt = record.receipts.at(-1)
      const context = await this.ports.context(request.sessionId)
      const check = () => {
        authority.verify()
        this.ports.check(request.sessionId, context)
        const active = this.ports
          .registry()
          .resolve(request.pluginKey, request.workflowId, context.project)
        if (
          route.generation !== request.generation ||
          route.generation !== active.route.generation ||
          active.source !== record.source ||
          route.pluginKey !== request.pluginKey ||
          route.workflow.id !== request.workflowId ||
          request.fence !== context.fence ||
          record.fence !== context.fence ||
          record.provider !== context.provider ||
          record.workspaceId !== context.workspaceId ||
          context.project !== record.project
        ) {
          throw new Error('stale_generation')
        }
      }
      check()
      if (
        !receipt ||
        receipt.id !== request.operationId ||
        request.expectedRevision !== record.revision ||
        request.stepId !== record.view.stepId
      ) {
        throw new Error('stale_step')
      }
      if (receipt.state === 'complete') {
        return { revision: receipt.revision }
      }
      record.generation = route.generation
      return this.finish(record, check, authority)
    })
  }

  async dispatch(request: ChatRequest, authority: ChatAuthority) {
    const submitted = chatEvent.parse(request.event)
    const actor =
      submitted.kind === 'tool' ? 'agent' : submitted.kind === 'settled' ? 'host' : 'owner'
    const panel = request.instanceId !== undefined || request.panelRevision !== undefined
    if (
      actor !== authority.actor ||
      (panel && actor !== 'owner') ||
      Buffer.byteLength(JSON.stringify(submitted)) > MAX_WORKFLOW_EVENT_BYTES
    ) {
      throw new Error('scope_denied')
    }
    return this.records.run(request.sessionId, async () => {
      const { sessionId, pluginKey, workflowId, operationId } = request
      const context = await this.ports.context(sessionId)
      const resolve = () => this.ports.registry().resolve(pluginKey, workflowId, context.project)
      const binding = resolve()
      const { route, source } = binding
      const check = () => {
        authority.verify()
        this.ports.check(sessionId, context)
        const latest = resolve()
        if (
          context.fence !== request.fence ||
          latest.route.generation !== request.generation ||
          latest.source !== source ||
          (panel && (latest.route.revision !== request.panelRevision || !hasWorkflowPanel(latest)))
        ) {
          throw new Error('stale_generation')
        }
      }
      check()
      const stored = await this.records.read(sessionId)
      const previous = stored?.policy === 'finished' && submitted.kind === 'start' ? null : stored
      let event = submitted
      if (panel) {
        check()
        event = admitPanelEvent(previous, submitted, request, context, binding)
      }
      const intent = digest([
        actor,
        sessionId,
        context.project,
        context.workspaceId,
        pluginKey,
        workflowId,
        source,
        submitted,
        request.expectedRevision,
        request.stepId,
        request.confirmed,
        ...(panel ? [request.instanceId, request.panelRevision] : [])
      ])
      const prior = stored?.receipts.find((r) => r.id === operationId)
      if (prior && stored) {
        if (prior.digest !== intent) {
          throw new Error('operation_conflict')
        }
        if (prior.state === 'complete') {
          return { revision: prior.revision, result: prior.result }
        }
        if (
          panel ||
          stored.schemaVersion !== route.workflow.schemaVersion ||
          stored.fence !== context.fence
        ) {
          throw new Error('outcome_unknown')
        }
        stored.generation = route.generation
        return this.finish(stored, check, authority)
      }
      if (stored?.receipts.some((r) => r.state !== 'complete')) {
        throw new Error('outcome_unknown')
      }
      if (!panel && previous && !matchesWorkflowScope(previous, context, binding)) {
        throw new Error('scope_denied')
      }
      if (
        (event.kind === 'start') !== !previous ||
        previous?.policy === 'finished' ||
        (previous?.revision ?? 0) !== request.expectedRevision ||
        (previous?.view.stepId ?? null) !== request.stepId
      ) {
        throw new Error('stale_step')
      }
      const action =
        previous && (event.kind === 'action' || event.kind === 'draft')
          ? validateChatAction(previous.view, event)
          : undefined
      if (action?.confirm && !request.confirmed) {
        throw new Error('Owner confirmation required')
      }
      if (event.kind === 'draft' && previous) {
        const values = panel ? { ...previous.draft, ...event.values } : event.values
        if (Buffer.byteLength(JSON.stringify(values)) > 65536) {
          throw new Error('Draft too large')
        }
        previous.draft = values
        await this.ports.serialize(sessionId, () => this.records.write(previous, check))
        return { revision: previous.revision }
      }
      if (previous?.policy === 'paused' && event.kind !== 'resume') {
        throw new Error('Workflow paused')
      }
      const { values, locale } = await this.ports.preferences(pluginKey, workflowId, source)
      const preferences: Record<string, string> = {}
      for (const pref of route.workflow.preferences ?? []) {
        if (typeof values[pref.id] === 'string') {
          preferences[pref.id] = values[pref.id]!.slice(0, pref.maxLength)
        }
      }
      check()
      const next = await this.ports.registry().transition(route, context.project, {
        version: 1,
        schemaVersion: route.workflow.schemaVersion,
        operationId,
        revision: request.expectedRevision,
        state: previous?.state ?? null,
        event,
        preferences,
        locale,
        provider: context.provider,
        workspace: context.workspace,
        skills: context.skills.filter((skill) => route.workflow.skills?.includes(skill)),
        actionStyles: chatActionStyle.options,
        instructions: previous?.instructions
      })
      validateEffects(previous, next, event, action?.confirm)
      if (
        previous &&
        event.kind === 'settled' &&
        next.effects.length === 0 &&
        previous.policy === next.policy &&
        isDeepStrictEqual(previous.state, next.state)
      ) {
        return { revision: previous.revision }
      }
      const revision = request.expectedRevision + 1
      const artifacts = { ...previous?.artifacts }
      for (const effect of next.effects) {
        if (effect.kind === 'store') {
          artifacts[effect.id] = { format: effect.format, content: effect.content }
        }
        if (
          effect.kind === 'launch' &&
          effect.target === 'worktree' &&
          (context.workspace !== 'git' || !authority.launch)
        ) {
          throw new Error('Worktree unavailable')
        }
      }
      const sameStep = previous?.view.stepId && previous.view.stepId === next.view.stepId
      const restored =
        previous?.pending && previous.pending.stepId === next.view.stepId
          ? previous.pending
          : undefined
      // A provider can finish a turn on the revision that sent its instructions.
      const pinned = sameStep || event.kind === 'tool' ? previous : restored
      const pending =
        event.kind === 'tool' && !sameStep && previous?.view.stepId && next.view.stepId
          ? {
              stepId: previous.view.stepId,
              draft: previous.draft,
              instructions: previous.instructions,
              codeRevision: previous.codeRevision
            }
          : sameStep
            ? previous.pending
            : undefined
      const record: ChatRecord = {
        version: 1,
        id: previous?.id ?? randomUUID(),
        sessionId,
        project: context.project,
        workspaceId: context.workspaceId,
        pluginKey,
        workflowId,
        source,
        schemaVersion: route.workflow.schemaVersion,
        codeRevision: pinned?.codeRevision ?? route.revision,
        pending,
        provider: context.provider,
        generation: route.generation,
        fence: context.fence,
        priorMode: previous?.provider === context.provider ? previous.priorMode : context.priorMode,
        revision,
        reminded:
          event.kind === 'settled'
            ? Boolean(previous?.reminded || next.effects.some((e) => e.kind === 'turn'))
            : actor === 'owner'
              ? false
              : (previous?.reminded ?? false),
        policy: next.policy,
        state: next.state,
        view:
          sameStep && previous.codeRevision !== route.revision
            ? {
                ...next.view,
                blocks: next.view.blocks.map(
                  (block) =>
                    previous.view.blocks.find(
                      (old) => old.id === block.id && old.fields?.length && !old.messages
                    ) ?? block
                )
              }
            : next.view,
        draft: sameStep ? previous.draft : (restored?.draft ?? {}),
        instructions: pinned?.instructions ?? next.instructions,
        delivered:
          event.kind === 'resume' || previous?.provider !== context.provider
            ? undefined
            : previous.delivered,
        signed:
          action?.confirm === 'authorize' && previous
            ? reviewed(previous)
            : next.effects.some((e) => e.kind === 'store')
              ? null
              : (previous?.signed ?? null),
        effects: next.effects,
        artifacts,
        receipts: [
          ...(stored?.receipts ?? []).slice(-127),
          {
            id: operationId,
            digest: intent,
            revision,
            state: 'pending',
            turnId: createStructuredAgentSessionOperationId(randomUUID),
            result: next.result
          }
        ]
      }
      await this.ports.serialize(sessionId, () => this.records.write(record, check))
      return this.finish(record, check, authority)
    })
  }

  private async finish(record: ChatRecord, check: () => void, authority: ChatAuthority) {
    const receipt = record.receipts.at(-1)!
    check()
    await this.ports.policy(record)
    check()
    await this.ports.publish(record)
    const uncertain = receipt.state === 'executing'
    for (const effect of record.effects) {
      if (effect.kind === 'store') {
        continue
      }
      check()
      if (effect.kind === 'restart') {
        if (uncertain) {
          throw new Error('outcome_unknown')
        }
        receipt.state = 'executing'
        await this.records.write(record, check)
        check()
        await this.ports.restart(record.sessionId)
        receipt.state = 'pending'
        record.effects = record.effects.filter((item) => item.kind !== 'restart')
        await this.records.write(record, check)
        continue
      }
      let text: string
      if (effect.kind === 'launch') {
        const path = await this.records.materialize(record, effect.artifact)
        text = `${effect.prompt}\n${path}`
        if (effect.target === 'worktree') {
          const sessionId = createStructuredAgentSessionId(
            (await this.ports.context(record.sessionId)).provider,
            () => record.id
          )
          if (uncertain) {
            if (!authority.reconcile?.(sessionId)) {
              throw new Error('outcome_unknown')
            }
          } else {
            receipt.state = 'executing'
            await this.records.write(record, check)
            check()
            if (!authority.launch) {
              throw new Error('scope_denied')
            }
            await authority.launch({ target: 'worktree', prompt: text, sessionId })
          }
          continue
        }
      } else {
        text = effect.text
        const version = digest(record.instructions)
        if (record.delivered !== version) {
          text = `${record.instructions.text}\n\n${text}`
          record.delivered = version
        }
      }
      check()
      await this.ports.turn(record, receipt.turnId, text)
    }
    // Admission may advance the lease. Acknowledge the committed intent under the same record lock.
    receipt.state = 'complete'
    record.effects = []
    await this.records.write(record, () => {})
    return { revision: record.revision, result: receipt.result }
  }
}
