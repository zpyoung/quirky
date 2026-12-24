import type { z } from 'zod'
import type { PluginCapabilityKind } from './plugin-capabilities'

export function hostMethod(
  name: string,
  capability: PluginCapabilityKind,
  mutation: boolean,
  params: z.ZodType,
  result: z.ZodType
) {
  return {
    name,
    capability,
    mutation,
    params,
    result,
    since: '2.0',
    scope: 'host-project' as const,
    panel: false
  }
}
