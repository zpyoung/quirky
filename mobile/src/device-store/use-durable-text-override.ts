import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react'
import { createDurableFieldStore } from './durable-field-store'

export function useDurableTextOverride(
  namespace: string,
  scope: string | null,
  initial: string
): [string, Dispatch<SetStateAction<string>>] {
  const fields = useMemo(
    () =>
      createDurableFieldStore<string | null>({
        namespace,
        empty: null,
        decode: (value) => (typeof value === 'string' ? value : undefined)
      }),
    [namespace]
  )
  const text = fields.useValue(scope)
  const setText: Dispatch<SetStateAction<string>> = useCallback(
    (action) => {
      if (scope) {
        fields.update(
          scope,
          (previous) => {
            const next = typeof action === 'function' ? action(previous ?? initial) : action
            return next === initial ? null : next
          },
          typeof action === 'function' || action === initial
        )
      }
    },
    [fields, initial, scope]
  )
  return [text ?? initial, setText]
}
