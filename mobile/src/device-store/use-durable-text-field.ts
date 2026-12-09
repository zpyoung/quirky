import type { Dispatch, SetStateAction } from 'react'
import { useDurableTextOverride } from './use-durable-text-override'

export function useDurableTextField(
  namespace: string,
  scope: string | null
): [string, Dispatch<SetStateAction<string>>] {
  return useDurableTextOverride(namespace, scope, '')
}
