// What the ownership module of a Pi chat and Quirky say to each other. The Ownership plugin keeps the
// owners, their rules and their decisions, and Quirky reads the files. The module carries the words.

import { z } from 'zod'
import type { HarnessModuleContract } from './harness-module-contracts'

export const OWNERSHIP_LIMITS = {
  /** Of one planned change. */
  paths: 64,
  changes: 16,
  /** What one message to the agent may say. */
  textLength: 8000
} as const

const path = z.string().min(1).max(4096)
const domain = z.string().min(1).max(200)
const text = z.string().max(OWNERSHIP_LIMITS.textLength)

/** `text` is written for the agent. `refused` did nothing. */
const answer = z.object({ status: z.enum(['ok', 'refused']), text })
/** What changed since the news of `told`, which is the last the agent got. */
const news = z.object({
  text: text.nullable(),
  /** Names this news; the next question says it back once the agent has it. */
  revision: z.string().max(128),
  /** Whether more may come without another edit, such as an owner's answer. */
  watching: z.boolean()
})
const told = z.string().max(128).nullable()

export const OWNERSHIP_CONTRACT = {
  id: 'ownership',
  name: 'Ownership',
  access: 'write',
  needs: ['turn-context', 'extension-tools', 'tool-trace', 'output-trimming', 'turn-settlement'],
  requests: {
    /** Whether the plugin can answer this chat now. It starts none. */
    available: {
      params: z.object({}),
      result: z.discriminatedUnion('status', [
        z.object({ status: z.literal('ready') }),
        z.object({
          status: z.literal('unavailable'),
          reason: z.enum([
            'no-provider',
            'not-enabled',
            'not-granted',
            /** The plugin is from before chats could use it. */
            'outdated',
            /** This host has no workspace for the chat, or it works for another chat. */
            'no-workspace'
          ])
        })
      ])
    },
    /** Resolves the owners of a plan and asks those it needs. */
    plan: {
      params: z.object({
        title: z.string().trim().min(1).max(200),
        changes: z
          .array(
            z.object({
              paths: z.array(path).max(OWNERSHIP_LIMITS.paths),
              /** A mapped behavior the change uses or edits. */
              behavior: domain.nullable(),
              /** Why a second implementation of an owned behavior is needed. */
              newMechanism: z.string().trim().min(1).max(2000).nullable()
            })
          )
          .min(1)
          .max(OWNERSHIP_LIMITS.changes)
      }),
      result: answer
    },
    status: { params: z.object({}), result: answer },
    /** Asks the owner. After an objection, or with owners off, a person. */
    ask: {
      params: z.object({ domain, context: z.string().trim().min(1).max(2000).nullable() }),
      result: answer
    },
    /** From now on the domain's files may only change through accepted edits of a specialist. */
    exclusive: { params: z.object({ domain }), result: answer },
    /** The agent is about to edit this file. */
    target: { params: z.object({ path, told }), result: news },
    news: { params: z.object({ told }), result: news }
  },
  events: {},
  commands: {}
} as const satisfies HarnessModuleContract

export type OwnershipAvailability = z.infer<typeof OWNERSHIP_CONTRACT.requests.available.result>
export type OwnershipPlan = z.infer<typeof OWNERSHIP_CONTRACT.requests.plan.params>
export type OwnershipAnswer = z.infer<typeof answer>
export type OwnershipNews = z.infer<typeof news>
