import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react'
import { createDurableFieldStore } from './durable-field-store'

export function useDurableTextField(namespace: string, scope: string | null): [string, Dispatch<SetStateAction<string>>] {
  const fields = useMemo(() => createDurableFieldStore({
    namespace,
    empty: '',
    decode: (value) => typeof value === 'string' ? value : undefined
  }), [namespace])
  const text = fields.useValue(scope)
  const setText: Dispatch<SetStateAction<string>> = useCallback((action) => {
    if (scope) {
      fields.update(scope, (previous) => typeof action === 'function' ? action(previous) : action,
        typeof action === 'function' || action === '')
    }
  }, [fields, scope])
  return [text, setText]
}
EOF