import { z } from 'zod'
import { AgentTargetSchema, type AgentTarget } from './avatar-agent-contract'
import { AvatarAgentListArgs } from './avatar-agent-list'
import { NoArgs } from './avatar-verb-arg-schemas'
import { inHostVerb, rpcVerb, targetOf } from './avatar-verb-definition'

const AGENT_READ_LIMIT_MAX = 200

const InterruptTargetSchema = z.discriminatedUnion('kind', [
  AgentTargetSchema.options[0],
  AgentTargetSchema.options[1]
])

type AgentRoute = { method: string; params: Record<string, unknown> }

function agentReadRoute(args: { target: AgentTarget; limit?: number }): AgentRoute {
  const limit = args.limit === undefined ? {} : { limit: args.limit }
  switch (args.target.kind) {
    case 'chat':
      return {
        method: 'agentSession.history',
        params: { sessionId: args.target.sessionId, direction: 'tail', ...limit }
      }
    case 'terminal':
      return { method: 'terminal.read', params: { terminal: args.target.handle, ...limit } }
    case 'worker':
      return {
        method: 'orchestration.workerRead',
        params: { dispatch: args.target.workerId, ...limit }
      }
  }
}

function agentInterruptRoute(args: { target: z.infer<typeof InterruptTargetSchema> }): AgentRoute {
  switch (args.target.kind) {
    case 'chat':
      return { method: 'agentSession.cancel', params: { sessionId: args.target.sessionId } }
    case 'terminal':
      return {
        method: 'terminal.send',
        params: {
          terminal: args.target.handle,
          interrupt: true,
          requireAgentStatus: 'sendable'
        }
      }
  }
}

/** Verbs for talking to the agents running in Quirky: chats, terminals and orchestration workers. */
export const AVATAR_AGENT_VERBS = [
  rpcVerb({
    name: 'agent.available',
    method: 'agentSession.agents',
    summary:
      'List registered chat agents on this host, including allowed plugin agents, with IDs and display names for agent.launch',
    keywords: ['available agents', 'plugins', 'enabled agents', 'chat engines', 'agent catalog'],
    effect: 'read',
    args: NoArgs,
    toParams: () => ({})
  }),
  rpcVerb({
    name: 'agent.list',
    method: 'worktree.ps',
    summary:
      'List agents including workstreams outside workspace tabs on this or a paired host; reuse returned targets for agent.read/message. A done turn can still take a reply. Follow nextOffset for more',
    effect: 'read',
    tier: 'core',
    args: AvatarAgentListArgs,
    toParams: (args) => ({ ...args, avatarAgentList: true as const }),
    target: (args, hostId) =>
      args.worktree === undefined ? null : targetOf('worktree', args.worktree, hostId)
  }),
  rpcVerb({
    name: 'agent.read',
    summary: "Read a chat's recent history, an agent terminal's screen, or a worker's output",
    effect: 'read',
    tier: 'core',
    keywords: [
      'transcript',
      'history',
      'output',
      'screen',
      'conversation',
      'what is the agent doing',
      'worker output',
      'terminal output',
      'chat messages'
    ],
    args: z
      .object({
        target: AgentTargetSchema,
        limit: z.number().int().min(1).max(AGENT_READ_LIMIT_MAX).optional()
      })
      .strict(),
    methods: ['agentSession.history', 'terminal.read', 'orchestration.workerRead'],
    routes: agentReadRoute
  }),
  inHostVerb({
    name: 'agent.message',
    summary:
      'Send a message to a chat, an agent terminal or an orchestration worker, labeled as from the avatar',
    effect: 'mutate',
    tier: 'core',
    authority: 'free',
    keywords: ['tell', 'send', 'nudge', 'reply to agent', 'instruct agent', 'prompt'],
    args: z.object({ target: AgentTargetSchema, text: z.string().min(1).max(4000) }).strict()
  }),
  rpcVerb({
    name: 'agent.interrupt',
    summary:
      'Interrupt a chat or terminal agent now; use this instead of a message when the user says stop, then read the agent to confirm it stopped',
    effect: 'mutate',
    tier: 'core',
    stopsWork: true,
    keywords: ['cancel', 'stop', 'abort', 'halt', 'interrupt a turn', 'stop the agent'],
    args: z.object({ target: InterruptTargetSchema }).strict(),
    methods: ['agentSession.cancel', 'terminal.send'],
    routes: agentInterruptRoute
  })
] as const
