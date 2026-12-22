/**
 * A deliberately partial fixture that still cannot name or mistype a member the product type lacks.
 * Functions, sets and maps pass whole, and `null` is allowed because hosts send it. Lives in the
 * engine because adapters cannot import each other and `rpc:record` fences other `mobile/src`
 * paths.
 */
export type PartialRecorderFixture<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends ReadonlySet<unknown> | ReadonlyMap<unknown, unknown>
    ? T
    : T extends readonly (infer Element)[]
      ? readonly PartialRecorderFixture<Element>[]
      : T extends object
        ? { readonly [Key in keyof T]?: PartialRecorderFixture<T[Key]> | null }
        : T

/** `NoInfer` makes a member the real type lacks an error here. */
export function mountFixture<T>(value: PartialRecorderFixture<NoInfer<T>>): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked as a deep subset of T above; the recorder supplies every member the action reads.
  return value as T
}

/** Kept here: `typecheck` excludes tests and the seam test refuses an unreachable file. */
type Fixture = {
  readonly onPick: (id: string) => void
  readonly at: Date
  readonly tags: ReadonlySet<string>
  readonly byId: ReadonlyMap<string, number>
  readonly labels: readonly { readonly name: string }[]
  readonly source: { readonly id: string } | undefined
}

export const accepted = mountFixture<Fixture>({
  onPick: () => {},
  labels: [{ name: 'bug' }],
  // JSON spells an absent object `null`, which the product type does not say
  source: null
})

export const refusedCallback = mountFixture<Fixture>({
  // @ts-expect-error a number cannot stand in for the callback the hook invokes
  onPick: 3
})

export const refusedDate = mountFixture<Fixture>({
  // @ts-expect-error a structural stand-in is not the Date the hook reads
  at: { getTime: 5 }
})

export const refusedSet = mountFixture<Fixture>({
  // @ts-expect-error an object with no Set members is not a Set
  tags: {}
})

export const refusedMap = mountFixture<Fixture>({
  // @ts-expect-error an object with no Map members is not a Map
  byId: {}
})

export const refusedMember = mountFixture<Fixture>({
  // @ts-expect-error the product type has no such member
  unknownMember: 'x'
})

export const refusedElement = mountFixture<Fixture>({
  // @ts-expect-error the element type has no such member
  labels: [{ nmae: 'bug' }]
})
