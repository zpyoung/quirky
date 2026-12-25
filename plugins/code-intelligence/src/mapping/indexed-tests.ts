import { functionsIn, nameOf } from '../behavior/function-matching'
import { shortDigest } from '../content-digest'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'

/** One test case. The index keeps digests of its titles, never the titles. */
export type IndexedTest = {
  node: FlowNode
  /** Digests of the titles around it, outermost first. */
  suites: (string | null)[]
  title: string | null
}

type TestName = Pick<IndexedTest, 'suites' | 'title'>

function suitesAround({ facts }: IndexedModule, owner: number | null): (string | null)[] {
  const suites: (string | null)[] = []
  let at = owner
  while (at !== null) {
    const suite = facts.tests.find(({ kind, body }) => kind === 'suite' && body === at)
    if (suite) {
      suites.unshift(suite.titleDigest)
      at = suite.owner
      continue
    }
    // A loop or a function of the file can declare cases too.
    const { name } = facts.symbols[at]!
    const outer = name.slice(0, Math.max(name.lastIndexOf('>'), 0))
    at = outer === '' ? null : facts.symbols.findIndex((one) => one.name === outer)
    at = at === -1 ? null : at
  }
  return suites
}

export function testsIn(module: IndexedModule): IndexedTest[] {
  const functions = new Map(functionsIn(module).map((node) => [node.symbol, node]))
  return module.facts.tests.flatMap(({ kind, body, owner, titleDigest }) => {
    const node = functions.get(body)
    return kind === 'case' && node
      ? [{ node, suites: suitesAround(module, owner), title: titleDigest }]
      : []
  })
}

export function haveSameName(one: TestName, other: TestName): boolean {
  return (
    one.title !== null &&
    one.title === other.title &&
    one.suites.length === other.suites.length &&
    one.suites.every((suite, at) => suite === other.suites[at])
  )
}

/** Whether a title in a question is the one a digest was made of, in any kind of quotes. */
function isTitled(digest: string | null, title: string): boolean {
  const written = title.replaceAll('\\', '\\\\')
  return ["'", '"', '`'].some(
    (quote) => digest === shortDigest(`${quote}${written.replaceAll(quote, `\\${quote}`)}${quote}`)
  )
}

/** The cases a question names, by the function that runs or by the titles as somebody reads them. */
export function testsNamed(
  tests: readonly IndexedTest[],
  wanted: { symbol: string } | { title: string; suites: readonly string[] }
): IndexedTest[] {
  if ('symbol' in wanted) {
    return tests.filter(({ node }) => nameOf(node) === wanted.symbol)
  }
  const { title, suites } = wanted
  return tests.filter(
    (one) =>
      isTitled(one.title, title) &&
      (suites.length === 0 ||
        (one.suites.length === suites.length &&
          suites.every((suite, at) => isTitled(one.suites[at] ?? null, suite))))
  )
}
