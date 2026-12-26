import { createHash } from 'node:crypto'
import {
  AgentDoc,
  configure,
  defineDoc,
  defineExtension,
  defineSignal,
  defineTool,
  hook,
  SubmissionSettled,
  ToolTask
} from '@earendil-works/pi-durable'
import { bool, int, obj, opt, str } from '@earendil-works/pi-schema'
import { recordApplied, recordIntent, recordRefused } from './edit-intents.mjs'

const PROVEN_NOT_APPLIED = new Set([
  'preimage-mismatch',
  'path-escape',
  'symlink',
  'stopped',
  'file-too-large',
  'binary-file',
  'scope-unavailable',
  'moved-root',
  'not-a-directory',
  'operation-conflict',
  'file-missing',
  'not-a-file'
])

export const CiResult = defineSignal({
  name: 'quirky.ci-result',
  version: 1,
  schema: obj({ status: str() })
})
export const Approval = defineSignal({
  name: 'quirky.approval',
  version: 1,
  schema: obj({ allow: bool() })
})
export const CI_KEY = 'done'
export const CI_TOOL = 'run_ci'
const APPROVAL_PREFIX = 'edit:'
export const approvalKey = ({ operation }) => `${APPROVAL_PREFIX}${operation}`
export const approvedOperation = (key) => key.slice(APPROVAL_PREFIX.length)

/** The owner's decision for one scoped write, bound to its digest and one deadline. */
export const ToolApproval = defineSignal({
  name: 'quirky.tool-approval',
  version: 1,
  schema: obj({ allow: bool(), digest: str(), expiresAt: int() })
})
export const toolApprovalKey = (digest) => `write:${digest}`

const WRITE_APPROVAL_MS = 24 * 60 * 60 * 1000

/** The same normalization the host binds its approval and receipt to: canonical JSON, sorted keys. */
export function writeDigest({ path, content, expectedDigest }) {
  const canonical = JSON.stringify({
    content,
    expectedDigest: expectedDigest ?? null,
    path,
    tool: 'write_file'
  })
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

const text = (value) => ({ output: [{ type: 'text', text: value }] })
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function createEditTool({ world, hold, recordsIntents, editPauses }) {
  return defineTool({
    name: 'apply_edit',
    description: 'Apply one edit to the practice file',
    parameters: obj({ operation: str() }),
    async execute({ operation }, api, context) {
      world.log('edit.begin', { receipt: String(api.taskId) })
      hold('edit:before-intent')
      if (recordsIntents) {
        await recordIntent(api, operation, context)
      }
      hold('edit:before-effect')
      await pause(editPauses?.before ?? 0)
      world.applyEdit(operation, api.taskId)
      hold('edit:after-effect')
      await pause(editPauses?.after ?? 0)
      if (recordsIntents) {
        await recordApplied(api, context)
        hold('edit:after-receipt')
      }
      return text(`applied ${operation}`)
    }
  })
}

function createReadTool({ world, hold }) {
  return defineTool({
    name: 'read_note',
    description: 'Read a note without changing anything',
    parameters: obj({ name: str() }),
    replay: 'safe',
    async execute({ name }) {
      world.log('read', { name })
      hold('read:running')
      return text(`note ${name}`)
    }
  })
}

function createReadFileTool({ hostTools }) {
  return defineTool({
    name: 'read_file',
    description:
      'Read a text file in this chat\u2019s workspace. Its first line is sha256:<digest> of the file; pass that digest as expectedDigest to overwrite it.',
    parameters: obj({ path: str() }),
    replay: 'safe',
    async execute({ path }, api) {
      const reply = await hostTools.call('read', { taskId: String(api.taskId), path })
      if (!reply.ok) {
        return { output: [{ type: 'text', text: reply.message }], isError: true }
      }
      return text(`sha256:${reply.result.digest}\n${reply.result.content}`)
    }
  })
}

function createWriteFileTool({ hostTools, hold }) {
  return defineTool({
    name: 'write_file',
    description:
      'Write a whole text file in this chat\u2019s workspace. Needs the owner\u2019s approval for this exact edit, and expectedDigest must match the file as last read.',
    parameters: obj({ path: str(), content: str(), expectedDigest: opt(str()) }),
    async execute({ path, content, expectedDigest }, api, context) {
      const digest = writeDigest({ path, content, expectedDigest: expectedDigest ?? null })
      await recordIntent(api, path, context, { tool: 'write_file', inputDigest: digest })
      hold('write:before-effect')
      const reply = await hostTools.call('write', {
        taskId: String(api.taskId),
        operationId: String(api.taskId),
        path,
        content,
        expectedDigest: expectedDigest ?? null,
        inputDigest: digest
      })
      hold('write:after-effect')
      if (!reply.ok) {
        if (PROVEN_NOT_APPLIED.has(reply.code)) {
          await recordRefused(api, context)
        }
        return { output: [{ type: 'text', text: reply.message }], isError: true }
      }
      await recordApplied(api, context)
      return text(
        `wrote ${reply.result.path} (${reply.result.bytes} bytes, digest ${reply.result.postimageDigest})`
      )
    }
  })
}

function createCiTool({ world, hold }) {
  return defineTool({
    name: CI_TOOL,
    description: 'Start CI and wait for its result',
    parameters: obj({ ref: str() }),
    replay: 'safe',
    async execute({ ref }, api, context) {
      const result = await api.readSignal(CiResult, CI_KEY, context)
      if (result?.kind === 'value') {
        return text(`CI ${result.value.status}`)
      }
      const key = await api.memo('ci.key', crypto.randomUUID(), context)
      world.triggerBuild(ref, key)
      hold('ci:after-trigger')
      return { kind: 'sleep', signals: [CiResult.key(CI_KEY)] }
    },
    async cancel(_args, api, context) {
      hold('stop:in-cancel')
      world.cancelBuild(await api.memo('ci.key', context))
    }
  })
}

const LONGEST_WAIT_SECONDS = 24 * 60 * 60

function createWaitTool({ hold }) {
  return defineTool({
    name: 'wait',
    description: 'Wait for a number of seconds without keeping a program running',
    parameters: obj({ seconds: int({ minimum: 1, maximum: LONGEST_WAIT_SECONDS }) }),
    replay: 'safe',
    async execute({ seconds }, api, context) {
      const until = await api.memo('wait.until', Date.now() + seconds * 1000, context)
      if (Date.now() < until) {
        hold('wait:before-sleep')
        return { kind: 'sleep', until }
      }
      hold('wait:after-wake')
      return text(`waited ${seconds} seconds`)
    }
  })
}

const SUBAGENT = 'subagent'

/** Who owns each child a tool started, so a required child can be told from a detached one. */
export const ChildTasks = defineDoc({
  kind: 'quirky.child-tasks',
  version: 1,
  scope: 'session',
  initial: () => ({ byChild: {} }),
  checkpointWhen: () => false
})

async function recordChild(api, context, record) {
  await api.commit(async (tx) => {
    const doc = await tx.doc(ChildTasks)
    doc.byChild[String(record.childId)] = record
  }, context)
}

async function childForTask(runtime, context) {
  const doc = await runtime.snapshot(ChildTasks, context)
  return Object.values(doc?.byChild ?? {})
}

function createSubagentTool({ hold, hostTools }) {
  return defineTool({
    name: SUBAGENT,
    description:
      'Give a task to a child conversation. By default wait for its answer; detach gives it an independent owner and returns at once.',
    parameters: obj({ task: str(), detach: opt(bool()) }),
    replay: 'safe',
    async execute({ task, detach }, api, context) {
      const settled = await api.readSignal(SubmissionSettled, 'answered', context)
      if (settled?.kind === 'value') {
        return text(`child ended: ${settled.value.status}`)
      }
      // Admission precedes creation: the host reserves spend before this child can spend.
      // A replay with a recorded child skips it; a host without scoped tools skips it too.
      if (hostTools?.available) {
        const recorded = (await api.snapshot(ChildTasks, context).catch(() => null))?.byChild ?? {}
        const mine = Object.values(recorded).find(
          (entry) => entry.parentTaskId === String(api.taskId)
        )
        if (!mine) {
          const admission = await hostTools.call('admit-child', {
            taskId: String(api.taskId),
            detached: detach === true
          })
          if (!admission.ok) {
            return {
              output: [{ type: 'text', text: admission.message ?? 'The host refused this child.' }],
              isError: true
            }
          }
        }
      }
      // An ownerless child starts with an empty agent; give it the parent's model explicitly.
      const parentAgent = await api
        .snapshot(AgentDoc, api.conversationId, context)
        .catch(() => null)
      const childId = await api.commit(async (tx) => {
        const doc = await tx.doc(ChildTasks)
        const recorded = Object.values(doc.byChild).find(
          (record) => record.parentTaskId === String(api.taskId)
        )
        if (recorded) {
          return Number(recorded.childId)
        }
        const owned = await tx.scanConversations({ ownerTaskId: api.taskId }, 1)
        if (owned.items[0]) {
          doc.byChild[String(owned.items[0].id)] = {
            childId: String(owned.items[0].id),
            parentTaskId: String(api.taskId),
            detached: detach === true,
            cancelled: false
          }
          return owned.items[0].id
        }
        const child = await tx.createConversation({
          ownership: detach === true ? { kind: 'ownerless' } : { kind: 'task', taskId: api.taskId }
        })
        await configure(
          tx,
          child.id,
          parentAgent?.model
            ? { model: parentAgent.model, thinkingLevel: parentAgent.thinkingLevel }
            : {}
        )
        doc.byChild[String(child.id)] = {
          childId: String(child.id),
          parentTaskId: String(api.taskId),
          detached: detach === true,
          cancelled: false
        }
        return child.id
      }, context)
      hold('child:created')
      const child = await api.conversation(childId, context)
      await child.submit(
        {
          type: 'input',
          content: task,
          requestId: `child:${api.taskId}`,
          notify: { taskId: api.taskId, key: 'answered' }
        },
        context
      )
      if (detach === true) {
        return text(`child ${childId} running detached`)
      }
      return { kind: 'sleep', signals: [SubmissionSettled.key('answered')] }
    },
    async cancel(_args, api, context) {
      hold('child:before-cancel')
      for (const record of await childForTask(api, context)) {
        if (record.parentTaskId !== String(api.taskId) || record.detached) {
          continue
        }
        const child = await api.conversation(Number(record.childId), context)
        await child?.abort(context)
        await recordChild(api, context, { ...record, cancelled: true })
      }
    }
  })
}
export function createToolExtension(options) {
  return defineExtension({
    name: 'practice-tools',
    tools: [
      createReadTool(options),
      createEditTool(options),
      createWaitTool(options),
      // Nothing outside a drill answers a CI wait yet, so a chat would sleep on it for good.
      ...(options.ciWaits ? [createCiTool(options)] : []),
      ...(options.hostTools ? [createReadFileTool(options), createWriteFileTool(options)] : []),
      createSubagentTool(options)
    ]
  })
}

/** Parks an edit until a person decides; every wake and every reopen asks the question again. */
export const ApprovalGate = defineExtension({
  name: 'approval-gate',
  hooks: [
    hook(ToolTask, {
      beforeTool: async (call, api, context) => {
        if (call.name !== 'apply_edit') {
          return undefined
        }
        const key = approvalKey(call.arguments)
        const decision = await api.readSignal(Approval, key, context)
        if (decision === undefined) {
          return { sleep: { signals: [Approval.key(key)] } }
        }
        return decision.kind === 'value' && decision.value.allow
          ? undefined
          : { block: 'A person refused this edit.' }
      }
    })
  ]
})

/**
 * Parks a scoped write until the owner decides on the host. Every wake and reopen asks again;
 * the first deadline for a digest is memoized in the task, so retries share it; a decision for
 * other arguments, or an expired one, never lets this call run. The host consumes the decision
 * once more, by digest, before the effect.
 */
export function createScopedApprovalGate({ hostTools }) {
  return defineExtension({
    name: 'scoped-approval-gate',
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          if (call.name !== 'write_file') {
            return undefined
          }
          const normalized = {
            path: call.arguments.path,
            content: call.arguments.content,
            expectedDigest: call.arguments.expectedDigest ?? null
          }
          const digest = writeDigest(normalized)
          const key = toolApprovalKey(digest)
          const decision = await api.readSignal(ToolApproval, key, context)
          if (decision === undefined) {
            const until = await api.memo(
              `tool-approval.until.${digest}`,
              api.now() + WRITE_APPROVAL_MS,
              context
            )
            await hostTools.notifyApproval({
              taskId: String(api.taskId),
              path: normalized.path,
              digest,
              bytes: Buffer.byteLength(normalized.content, 'utf8'),
              expiresAt: until
            })
            return { sleep: { signals: [ToolApproval.key(key)], until } }
          }
          if (decision.kind !== 'value' || decision.value.digest !== digest) {
            return { block: 'The owner\u2019s decision was for a different edit.' }
          }
          if (api.now() > decision.value.expiresAt) {
            return { block: 'The owner\u2019s approval expired; ask again.' }
          }
          return decision.value.allow ? undefined : { block: 'A person refused this edit.' }
        }
      })
    ]
  })
}
