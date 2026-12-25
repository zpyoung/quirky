/** Prints a long build log, and what `find` returns half way through it. */
const buildProgram = (find) => `#!${process.execPath}
const { readFileSync } = require('node:fs')
const problems = (${find})(readFileSync('src/orders.ts', 'utf8').split('\\n'))
for (let step = 1; step <= 600; step += 1) {
  console.log('compiled module ' + step + ' of 600 in ' + (step % 90) + ' ms')
  if (step === 300) {
    problems.forEach((problem) => console.log(problem))
  }
}
process.exitCode = problems.length > 0 ? 2 : 0
`
const wrongTypes = (lines) =>
  lines.flatMap((line, at) =>
    line.includes(": number = '")
      ? [
          `src/orders.ts(${at + 1},7): error TS2322: Type 'string' is not assignable to type 'number'.`
        ]
      : []
  )

const VALUES = 160
/** The lines the compiler refuses. */
const WRONG = [41, 97]
const orders = Array.from({ length: VALUES }, (_, at) =>
  WRONG.includes(at)
    ? `export const value${at}: number = '${at}' // first`
    : `export const value${at} = ${at} // first`
)
export const COMPILE_ERROR = wrongTypes(orders)[0]

/** A project whose tests pass, whose compiler fails, and with one long source file. */
export const PROJECT_FILES = {
  'bin/vitest': buildProgram('() => []'),
  'bin/tsc': buildProgram(wrongTypes),
  'src/orders.ts': `${orders.join('\n')}\n`
}

export const RUN_TESTS = { name: 'bash', input: { command: 'bin/vitest 2>&1' } }
export const COMPILE = { name: 'bash', input: { command: 'bin/tsc --noEmit' } }
export const READ_ORDERS = { name: 'read', input: { path: 'src/orders.ts' } }
export const replaceInOrders = (oldText, newText) => ({
  name: 'edit',
  input: { path: 'src/orders.ts', edits: [{ oldText, newText }] }
})
/** Changes one line of the long file, a different one for each `at`. */
export const editOrders = (at) =>
  replaceInOrders(
    `export const value${at} = ${at} // first`,
    `export const value${at} = ${at} // changed`
  )
