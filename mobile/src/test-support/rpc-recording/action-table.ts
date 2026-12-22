/** A mounted operation's `action`, one entry per scenario action name; `label` names the refusal. */
export function actionTable<Result = unknown>(
  label: string,
  actions: Readonly<Record<string, (args: Record<string, unknown>) => NoInfer<Result>>>
) {
  return (name: string, args: Record<string, unknown>): Result => {
    const step = actions[name]
    if (!step) {
      throw new Error(`Unknown ${label}: ${name}`)
    }
    return step(args)
  }
}
