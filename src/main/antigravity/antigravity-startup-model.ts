import { homedir } from 'node:os'
import { join } from 'node:path'
import { lstat, readFile } from 'node:fs/promises'
import { z } from 'zod'
import type { AcpStartupModelInput } from '../acp/acp-launch-specs'
import { writeAcpSessionOption } from '../acp/acp-structured-options'
import { antigravityNativeStore, antigravityMissing } from './antigravity-conversation-store'
import { antigravityExecutionHome } from './antigravity-isolated-login'

const setting = z.object({
  model: z.string().trim().min(1).max(256).optional(),
  thinkingLevel: z.string().trim().min(1).max(64).optional()
})

async function configuredModel(): Promise<z.infer<typeof setting> | undefined> {
  const path = join(antigravityNativeStore(antigravityExecutionHome(homedir())), 'settings.json')
  const stats = await lstat(path).catch((error: unknown) => {
    if (!antigravityMissing(error)) {
      throw error
    }
    return null
  })
  if (!stats?.isFile() || stats.size > 1024 * 1024) {
    return undefined
  }
  try {
    return setting.safeParse(JSON.parse(await readFile(path, 'utf8'))).data
  } catch {
    return undefined
  }
}

const cursor = z.object({
  model: z.string().max(256).optional(),
  effort: z.string().max(64).optional()
})
const cursorPattern = /^agy-slot:(native|managed):(.+)$/
const leveledModel = /^(.+)([-:])(none|minimal|low|medium|high|xhigh|max)$/

export function antigravityConversationCursor(
  backend: 'native' | 'managed',
  choice: { model?: string; effort?: string }
): string {
  return `agy-slot:${backend}:${JSON.stringify(cursor.safeParse(choice).data ?? {})}`
}

function resumeChoice(raw: string | undefined): z.infer<typeof cursor> | undefined {
  const json = raw?.match(cursorPattern)?.[2]
  if (!json) {
    return undefined
  }
  try {
    return cursor.safeParse(JSON.parse(json)).data
  } catch {
    return undefined
  }
}

export async function configureAntigravityStartupModel(
  input: AcpStartupModelInput
): Promise<string> {
  const { launch, connection, options, signal, started, timeoutMs, availableModels } = input
  const native = launch.spec.command === 'agy'
  const restored = resumeChoice(launch.resume?.cursor)
  const configured =
    native && started === 'new' && !restored && !launch.intendedOptions?.model
      ? await configuredModel()
      : undefined
  const raw =
    launch.intendedOptions?.model ??
    restored?.model ??
    configured?.model ??
    (launch.intendedOptions?.effort ? options.reported().model : undefined)
  const { models } = options.read()
  const fullId =
    configured && raw
      ? (availableModels?.find(({ modelId, name }) => modelId === raw || name === raw)?.modelId ??
        raw)
      : raw
  const level = fullId?.match(leveledModel)
  const intendedEffort =
    launch.intendedOptions?.effort ?? restored?.effort ?? configured?.thinkingLevel
  const direct =
    fullId && models.find(({ id, label }) => id === fullId || (configured && label === raw))
  const model =
    (level &&
      intendedEffort &&
      models.find(({ id }) => id === `${level[1]}${level[2]}${intendedEffort}`)) ||
    direct ||
    (level && models.find(({ id }) => id === level[1]))
  const effort = intendedEffort ?? (model && level && model.id === level[1] ? level[3] : undefined)
  const strict = Boolean(
    launch.intendedOptions?.model || launch.intendedOptions?.effort || restored?.model
  )
  const unavailable = () =>
    new Error(
      'The saved Antigravity model or thinking level is unavailable on this account. Choose another model and retry.'
    )
  if (raw && !model && strict && models.length > 0) {
    throw unavailable()
  }
  const apply = async (key: 'model' | 'effort', value: string) => {
    if (options.reported()[key] === value) {
      return
    }
    const write = options.write(key, value)
    if (write) {
      await writeAcpSessionOption(connection, options, write, {
        agent: 'antigravity',
        key,
        signal,
        timeoutMs
      })
      if (options.reported()[key] !== value) {
        throw unavailable()
      }
    }
  }
  if (model) {
    if (launch.intendedOptions?.model) {
      options.notePick('model')
    }
    if (launch.intendedOptions?.effort) {
      options.notePick('effort')
    }
    await apply('model', model.id)
    if (effort && (!level || model.id === level[1])) {
      const currentModel = options.read().models.find(({ id }) => id === model.id)
      if (currentModel?.efforts.some(({ value }) => value === effort)) {
        await apply('effort', effort)
      } else if (strict && currentModel?.efforts.length) {
        throw unavailable()
      }
    }
    if (strict && options.reported().model !== model.id) {
      throw unavailable()
    }
  }
  options.useAsMessageDefault()
  const reported = options.reported()
  return antigravityConversationCursor(native ? 'native' : 'managed', {
    model: reported.model ?? restored?.model,
    effort: reported.effort ?? restored?.effort
  })
}
