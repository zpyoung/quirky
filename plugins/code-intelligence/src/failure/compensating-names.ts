/** What a step can undo, by the first word of its name. Null means anything. */
const UNDOES: ReadonlyMap<string, readonly string[] | null> = new Map([
  ['refund', ['charge', 'pay', 'capture', 'bill']],
  ['release', ['acquire', 'reserve', 'lock', 'hold', 'claim', 'start']],
  ['unreserve', ['reserve', 'hold']],
  ['unlock', ['lock']],
  ['cancel', ['start', 'launch', 'schedule', 'create', 'send', 'place', 'book']],
  ['stop', ['start', 'launch']],
  ['delete', ['create', 'insert', 'add', 'save', 'write', 'store']],
  ['remove', ['create', 'insert', 'add', 'save', 'write', 'store']],
  ['restore', null],
  ['revert', null],
  ['roll', null],
  ['rollback', null],
  ['undo', null],
  ['compensate', null]
])

/** The words of the last part of a name: `roll`, `back`, `start` for `this.rollBackStart`. */
function words(name: string): string[] {
  const last = name.split(/[.>@#]/).findLast(Boolean) ?? ''
  return last
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean)
}

export function mayCompensate(name: string): boolean {
  const [verb = '', ...rest] = words(name)
  return UNDOES.has(verb) && (verb !== 'roll' || rest[0] === 'back')
}

/** The latest of some earlier steps that one seems to undo, going by their names alone. */
export function undone<T extends { name: string }>(name: string, earlier: readonly T[]): T | null {
  const [verb = '', ...objects] = words(name)
  const verbs = UNDOES.get(verb)
  const known = earlier.map((step) => {
    const [first = '', ...others] = words(step.name)
    const fits = !verbs || verbs.includes(first)
    const shares = objects.some((word) => word.length > 2 && others.includes(word))
    // Without an object on one side there is only the verb to go by.
    const bare = verbs !== null && (objects.length === 0 || others.length === 0)
    return { step, close: fits && shares, loose: fits && bare }
  })
  const found = known.findLast(({ close }) => close) ?? known.findLast(({ loose }) => loose)
  return found?.step ?? null
}
