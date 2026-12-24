import type { Reference } from './module-facts'

/** What a name stands for. A null target is a value only running the code can tell. */
export type Binding = { target: Reference | null }

/** One block's names. `run` tells functions apart, so writes to an outer variable stand out. */
export class LexicalScope {
  private readonly bindings = new Map<string, Binding>()

  constructor(
    private readonly parent: LexicalScope | null,
    readonly run: number
  ) {}

  bind(name: string, target: Reference | null): void {
    this.bindings.set(name, { target })
  }

  bindLocals(names: readonly string[]): void {
    for (const name of names) {
      if (!this.bindings.has(name)) {
        this.bind(name, null)
      }
    }
  }

  find(name: string): { binding: Binding; run: number } | null {
    const binding = this.bindings.get(name)
    return binding ? { binding, run: this.run } : (this.parent?.find(name) ?? null)
  }
}
