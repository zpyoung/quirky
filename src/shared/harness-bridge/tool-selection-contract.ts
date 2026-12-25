// What the extension's tool selection and Quirky say to each other. Quirky decides which tools fit a
// task and what the chat may reach; the extension only turns them on and off inside Pi.

import { z } from 'zod'
import type { HarnessModuleContract } from './harness-module-contracts'

const TOOL_SELECTION_TASKS = ['explore', 'edit', 'verify', 'review'] as const

export const TOOL_SELECTION_LIMITS = {
  pins: 32,
  loaded: 32,
  activeTools: 256,
  /** Capabilities one answer may bring. */
  found: 5,
  /** Tools one answer names when nothing matched. */
  others: 10,
  /** Leaves an answer well inside one message of the bridge. */
  answerBytes: 40 * 1024
} as const

/** How the tool for a plugin's declared read starts. Nothing that can write is ever offered. */
export const GRANTED_READ_PREFIX = 'quirky__'

const piToolName = z.string().min(1).max(256)
/** A name every provider accepts. */
const offeredName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const task = z.enum(TOOL_SELECTION_TASKS)

/** What the person picked. No task means Pi's own tools, all of them. */
const toolChoiceSchema = z.object({
  task: task.nullable(),
  /** Tools that stay, whatever the task. */
  pins: z.array(piToolName).max(TOOL_SELECTION_LIMITS.pins)
})

/** Something the chat may read through Quirky. `id` names it to Quirky and grants nothing. */
const offeredCapabilitySchema = z.object({
  id: z.string().min(1).max(1024),
  name: offeredName,
  description: z.string().min(1).max(1024),
  inputSchema: z.record(z.string(), z.unknown())
})

/** Not added, but there to be asked for by name. */
const otherTool = z.object({ name: piToolName, description: z.string().max(200) })

const withheldCapability = z.object({
  name: offeredName,
  reason: z.enum(['makes-changes', 'too-large'])
})

const invokeAnswerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('result'), text: z.string() }),
  z.object({
    kind: z.literal('refused'),
    /** `not-granted` and `changed` mean the tool the model was shown is out of date. */
    reason: z.enum(['not-granted', 'changed', 'failed']),
    message: z.string().max(1024).optional()
  })
])

export const TOOL_SELECTION_CONTRACT = {
  id: 'tool-selection',
  name: 'Tool selection',
  // It reads for the agent, but it changes what the model is sent.
  access: 'write',
  needs: ['tool-selection', 'turn-context'],
  requests: {
    plan: {
      params: z.object({
        /** Null asks for what the chat was last left with. */
        choice: toolChoiceSchema.nullable(),
        loaded: z.array(offeredName).max(TOOL_SELECTION_LIMITS.loaded),
        tools: z
          .array(z.object({ name: piToolName, owner: z.enum(['pi', 'extension']) }))
          .max(TOOL_SELECTION_LIMITS.activeTools)
      }),
      result: z.object({
        choice: toolChoiceSchema,
        holdBack: z.array(piToolName),
        /** The pinned and loaded capabilities this chat may still read. */
        capabilities: z.array(offeredCapabilitySchema),
        /** False when a source did not answer, so one missing above may still be granted. */
        complete: z.boolean(),
        /** Whether looking for more could find anything. */
        findable: z.boolean()
      })
    },
    find: {
      params: z.object({
        query: z.string().min(1).max(200),
        task: task.nullable(),
        heldBack: z.array(piToolName).max(TOOL_SELECTION_LIMITS.activeTools)
      }),
      result: z.object({
        restore: z.array(piToolName),
        capabilities: z.array(offeredCapabilitySchema),
        withheld: z.array(withheldCapability),
        /** What is still held back, and what else there is when nothing matched. */
        others: z.array(otherTool),
        /** False when a source of capabilities did not answer, so an empty result proves nothing. */
        complete: z.boolean()
      })
    },
    /** Authorized again for every call; the extension can't name another project. */
    invoke: {
      params: z.object({
        id: z.string().min(1).max(1024),
        input: z.record(z.string(), z.unknown()),
        toolCallId: z.string().min(1).max(512)
      }),
      result: invokeAnswerSchema
    }
  },
  events: { chosen: toolChoiceSchema },
  commands: {}
} as const satisfies HarnessModuleContract

export type ToolSelectionTask = z.infer<typeof task>
export type ToolChoice = z.infer<typeof toolChoiceSchema>
export type OfferedCapability = z.infer<typeof offeredCapabilitySchema>
export type OtherTool = z.infer<typeof otherTool>
export type WithheldCapability = z.infer<typeof withheldCapability>
export type InvokeAnswer = z.infer<typeof invokeAnswerSchema>
