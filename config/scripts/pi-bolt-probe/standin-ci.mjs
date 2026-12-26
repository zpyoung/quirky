import { readFileSync } from 'node:fs'

const ANSWER = '(await globalThis.quirkyProbeCi?.(head)) ?? null'
/** The host reads CI through signed-in programs, so a case answers for them instead. */
const CI_READERS = [
  [
    /getCommitPipelineJobs\(directory, link\.slug, link\.number, head\)/,
    `(async () => ${ANSWER})()`
  ],
  [/const \{ ownerRepo, ghOptions \} = [\s\S]*?(?=\n}\n)/, `return ${ANSWER}`]
]
/** `globalThis.quirkyProbeCi` answers for a commit once a case sets it. */
export const standinCi = {
  name: 'standin-ci',
  setup(build) {
    build.onLoad({ filter: /check-plan\/ci-check-evidence\.ts$/ }, ({ path: file }) => {
      const contents = CI_READERS.reduce(
        (source, [reader, answer]) => {
          if (!reader.test(source)) {
            throw new Error('the reading of CI has moved')
          }
          return source.replace(reader, answer)
        },
        readFileSync(file, 'utf8')
      )
      return { contents, loader: 'ts' }
    })
  }
}
