export type ChatValues = Record<string, string | string[]>
export type ChatField = {
  id: string
  label: string
  hint?: string
  kind: 'text' | 'single' | 'multi'
  initial?: string | string[]
  required?: boolean
  choices?: {
    id: string
    label: string
    detail?: string
    recommended?: boolean
    preview?: string
  }[]
}
export type ChatActionStyle = 'primary' | 'secondary' | 'danger' | 'warning'
export type ChatBlock = {
  id: string
  title?: string
  body?: string
  html?: string
  artifact?: { id: string; format: 'html' | 'markdown'; pointField?: string }
  fields?: ChatField[]
  actions?: {
    id: string
    label: string
    style?: ChatActionStyle
    submit?: boolean
    confirm?: 'authorize' | 'launch'
  }[]
  messages?: { id: string; author: string; text: string }[]
  layout?: 'stack' | 'columns' | 'compact'
  collapsed?: boolean
}
export type ChatView = {
  version: 1
  title: string
  stepId: string | null
  attention?: string
  blocks: ChatBlock[]
  rail?: ChatBlock[]
  progress?: { id: string; label: string; state: 'past' | 'current' | 'future' }[]
}
export type ChatEvent =
  | { kind: 'start'; text: string }
  | { kind: 'tool'; id: string; input: unknown }
  | { kind: 'action'; id: string; values: ChatValues }
  | { kind: 'draft'; values: ChatValues }
  | { kind: 'settled'; outcome: string; changed: boolean }
  | { kind: 'resume' }
export type ChatEffect =
  | { kind: 'turn'; text: string }
  | { kind: 'store'; id: string; format: 'html' | 'markdown'; content: string }
  | { kind: 'launch'; target: 'current' | 'worktree'; artifact: string; prompt: string }
  | { kind: 'restart' }
export type ChatInput = Readonly<{
  version: 1
  schemaVersion: number
  operationId: string
  revision: number
  state: unknown
  event: ChatEvent
  preferences: Record<string, string>
  locale: string
  provider: string
  workspace: 'folder' | 'git'
  skills: string[]
  actionStyles?: readonly ChatActionStyle[]
  instructions?: { version: string; text: string }
}>
export type ChatTransition = {
  version: 1
  state: unknown
  view: ChatView
  policy: 'restricted' | 'paused' | 'finished'
  instructions: { version: string; text: string }
  effects: ChatEffect[]
  result?: unknown
}
export type ChatHandler = (input: ChatInput) => ChatTransition | Promise<ChatTransition>
