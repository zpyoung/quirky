import {
  configure,
  defineExtension,
  defineSignal,
  defineTool,
  hook,
  SubmissionSettled,
  ToolTask
} from '@earendil-works/pi-durable'
import { bool, int, obj, str } from '@earendil-works/pi-schema'
import { recordApplied, recordIntent } from './edit-intents.mjs'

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

function createSubagentTool({ hold }) {
  return defineTool({
    name: SUBAGENT,
    description: 'Give a task to a child conversation and wait for its answer',
    parameters: obj({ task: str() }),
    replay: 'safe',
    async execute({ task }, api, context) {
      const settled = await api.readSignal(SubmissionSettled, 'answered', context)
      if (settled?.kind === 'value') {
        return text(`child ended: ${settled.value.status}`)
      }
      const childId = await api.commit(async (tx) => {
        const owned = await tx.scanConversations({ ownerTaskId: api.taskId }, 1)
        if (owned.items[0]) {
          return owned.items[0].id
        }
        const child = await tx.createConversation({
          ownership: { kind: 'task', taskId: api.taskId }
        })
        await configure(tx, child.id, {})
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
      return { kind: 'sleep', signals: [SubmissionSettled.key('answered')] }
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
