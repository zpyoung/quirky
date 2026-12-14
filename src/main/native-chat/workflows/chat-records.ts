import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { chatTransition, chatValues, chatView } from '../../../shared/plugins/chat-workflow'
import { pluginIdSchema } from '../../../shared/plugins/plugin-manifest-fields'
import { writePluginFileAtomically } from '../../plugins/plugin-atomic-file-write'
import { serializePluginMutation } from '../../plugins/plugin-mutation-queue'

const artifact = z.strictObject({
  format: z.enum(['markdown', 'html']),
  content: z.string().max(524288)
})
const receipt = z.strictObject({
  id: z.string(),
  digest: z.string(),
  revision: z.number(),
  result: z.json().optional(),
  state: z.enum(['pending', 'executing', 'complete']),
  turnId: z.string()
})
const schema = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  sessionId: z.string(),
  project: z.string(),
  workspaceId: z.string(),
  pluginKey: z.string(),
  workflowId: pluginIdSchema,
  source: z.string(),
  schemaVersion: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  codeRevision: z.string(),
  generation: z.string(),
  fence: z.number().int(),
  reminded: z.boolean().default(false),
  policy: chatTransition.shape.policy,
  state: z.json(),
  instructions: chatTransition.shape.instructions,
  view: chatView,
  draft: chatValues,
  artifacts: z.record(pluginIdSchema, artifact),
  signed: z.string().nullable(),
  priorMode: z.string().optional(),
  provider: z.string(),
  pending: z
    .strictObject({
      stepId: z.string(),
      draft: chatValues,
      instructions: chatTransition.shape.instructions,
      codeRevision: z.string()
    })
    .optional(),
  delivered: z.string().optional(),
  effects: chatTransition.shape.effects,
  receipts: z.array(receipt).max(128)
})
export type ChatRecord = z.infer<typeof schema>
export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export class ChatRecords {
  private readonly gates = new Map<string, boolean | Promise<boolean>>()
  constructor(private readonly root: string | (() => string)) {}
  private directory(session: string) {
    return join(
      typeof this.root === 'function' ? this.root() : this.root,
      'chat-workflows',
      digest(session)
    )
  }
  run<T>(session: string, fn: () => Promise<T>) {
    return serializePluginMutation(this.directory(session), fn)
  }
  restricted(session: string): boolean | Promise<boolean> {
    const dir = this.directory(session)
    const known = this.gates.get(dir)
    if (known !== undefined) {
      return known
    }
    const pending = this.read(session)
      .then((record): boolean | Promise<boolean> => {
        const current = this.gates.get(dir)
        if (current !== pending) {
          return current ?? this.restricted(session)
        }
        const restricted = Boolean(record && record.policy !== 'finished')
        this.gates.set(dir, restricted)
        return restricted
      })
      .catch((error: unknown) => {
        if (this.gates.get(dir) === pending) {
          this.gates.delete(dir)
        }
        throw error
      })
    this.gates.set(dir, pending)
    return pending
  }
  async read(session: string) {
    try {
      const raw = await readFile(join(this.directory(session), 'current.json'), 'utf8')
      const record = schema.parse(JSON.parse(raw))
      if (record.sessionId !== session) {
        throw new Error('scope_denied')
      }
      return record
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  }
  async write(record: ChatRecord, check: () => void) {
    const dir = this.directory(record.sessionId)
    const data = JSON.stringify(schema.parse(record))
    if (Buffer.byteLength(data) > 8 * 1024 * 1024) {
      throw new Error('Workflow storage quota exceeded')
    }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    check()
    // Refuse writes while entering a restriction. Lift it only after a successful commit.
    const restricted = record.policy !== 'finished'
    if (restricted) {
      this.gates.set(dir, true)
    }
    try {
      await writePluginFileAtomically(join(dir, 'current.json'), data, {
        mode: 0o600,
        beforeRename: check
      })
      this.gates.set(dir, restricted)
    } catch (error) {
      this.gates.delete(dir)
      throw error
    }
  }

  async materialize(record: ChatRecord, id: string) {
    const file = record.artifacts[pluginIdSchema.parse(id)]
    if (file?.format !== 'markdown') {
      throw new Error('Missing approved artifact')
    }
    const path = join(this.directory(record.sessionId), `${digest([record.id, id, file])}.md`)
    await writePluginFileAtomically(path, file.content, { mode: 0o400 })
    return path
  }
}
