export type LocalPreflightContext = { runtimeContextKey: string } | undefined

export function localPreflightContextKey(context: LocalPreflightContext): string {
  return context?.runtimeContextKey ?? 'host'
}
