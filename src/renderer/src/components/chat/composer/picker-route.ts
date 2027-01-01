import { translate } from '@/i18n/i18n'
import type { AgentSessionModelOption } from '../../../../../shared/agent-session-wire'
import type { ComposerHarnessChoice } from './composer-types'

export function modelChoice(model: AgentSessionModelOption): ComposerHarnessChoice {
  const effort = model.efforts.find((candidate) => candidate.value === model.defaultEffort)
  const effortLabel = effort?.label ?? model.defaultEffort
  return {
    id: model.id,
    label: effortLabel ? `${model.label} · ${effortLabel}` : model.label,
    options: { model: model.id, ...(model.defaultEffort ? { effort: model.defaultEffort } : {}) },
    lastUsed: false,
    catalog: model
  }
}

/** What an engine that lists no models offers: a chat on its own default. */
export function defaultModelChoice(): ComposerHarnessChoice {
  return {
    id: 'default',
    label: translate('components.chat.composer.harnessDefaultModel', 'Default model'),
    lastUsed: false
  }
}

/**
 * A route through the picker: the engine (raw agent ID), the exact
 * provider-qualified model ID, and the effort when the host supports one.
 * The wire value stays the model ID; this type never rewrites it.
 */
export type PickerRoute = { agent: string; model: string; effort?: string }

/** One pickable model of the active engine, as offered to `RouteColumns`. */
export type RouteModel = {
  id: string
  label: string
  description?: string
  disabled?: boolean
}

/**
 * The provider a provider-qualified model ID routes through. The routes
 * whose display names differ from their prefix are named here; any other
 * provider is named from the catalog `description` when it matches the ID's
 * prefix (OMP supplies its provider slug that way, e.g. `deepseek` for
 * `deepseek/deepseek-v4-pro`). A bare model ID or a description that does
 * not match the prefix returns `undefined` rather than a guess.
 */
export function providerLabel(id: string, description?: string): string | undefined {
  if (id.startsWith('openai-codex/')) {
    return 'OpenAI Codex'
  }
  if (id.startsWith('openai/')) {
    return 'OpenAI API'
  }
  if (id.startsWith('openrouter/')) {
    return 'OpenRouter'
  }
  const slash = id.indexOf('/')
  const provider = description?.trim()
  if (slash > 0 && provider && provider.toLowerCase() === id.slice(0, slash).toLowerCase()) {
    return provider
  }
  return undefined
}
