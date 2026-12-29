import { execFileSync } from 'node:child_process'
import { posix } from 'node:path'

const extensions = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx', '.json']

function firstImports(git, revision) {
  let tracked
  const cache = new Map()
  return (paths, result) => {
    tracked ??= new Set(git('ls-tree', '-r', '--name-only', '-z', revision).split('\0'))
    for (const path of paths) {
      if (!tracked.has(path) || !/\.[cm]?[jt]sx?$/.test(path)) {
        continue
      }
      if (!cache.has(path)) {
        const imports = new Set()
        const text = git('show', `${revision}:${path}`)
        for (const [, specifier] of text.matchAll(
          /\b(?:from\s*|import\s*(?:\(\s*)?|require(?:\.resolve)?\s*\(\s*)['"`]([^'"`\r\n]+)['"`]/g
        )) {
          const target = specifier.startsWith('.')
            ? posix.join(posix.dirname(path), specifier)
            : specifier
                .replace(/^@(?:renderer)?\//, 'src/renderer/src/')
                .replace(/^@quirky\//, 'src/packages/')
          const stem = target.replace(/\.[cm]?jsx?$/, '')
          for (const name of [target, stem, `${stem}/index`, `${stem}/src/index`]) {
            for (const ext of extensions) {
              if (tracked.has(name + ext)) {
                imports.add(name + ext)
              }
            }
          }
        }
        cache.set(path, imports)
      }
      for (const file of cache.get(path)) {
        result.add(file)
      }
    }
  }
}

export function readPrDiff(base, source, cwd = process.cwd()) {
  const git = (...args) =>
    new TextDecoder('utf-8', { fatal: true }).decode(
      execFileSync('git', args, { cwd, maxBuffer: 128 * 1024 * 1024 })
    )
  // Raw NUL-delimited paths and patch sections are in the same order. Never parse quoted filenames.
  const diff = git(
    'diff',
    '--raw',
    '-z',
    '--patch',
    '-U0',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '--ignore-submodules=none',
    base,
    source,
    '--'
  )
  const end = diff.indexOf('\0\0')
  if (end === -1) {
    throw new Error('Missing or incomplete PR diff')
  }
  const fields = diff.slice(0, end).split('\0')
  const patches = diff
    .slice(end + 2)
    .split(/^diff --git /m)
    .slice(1)
  if (patches.length * 2 !== fields.length) {
    throw new Error('Incomplete PR diff patches')
  }
  const files = [],
    links = [],
    edited = []
  const lines = new Map()
  for (const [index, patch] of patches.entries()) {
    const file = fields[index * 2 + 1]
    const [before, after] = fields[index * 2].slice(1).split(' ')
    for (const [mode, revision] of [
      [before, base],
      [after, source]
    ]) {
      if (mode === '120000') {
        const name = /^\.claude\/skills\/([\w-]+)$/.exec(file)?.[1]
        if (
          !name ||
          git('show', `${revision}:${file}`) !== `../../.agents/skills/${name}` ||
          !git('ls-tree', revision, '--', `.agents/skills/${name}/SKILL.md`).startsWith(
            '100644 blob '
          )
        ) {
          throw new Error(`Unverified skill link: ${file}`)
        }
      } else if (!['000000', '100644', '100755'].includes(mode)) {
        throw new Error(`Unsupported Git mode for ${file}`)
      }
    }
    if ([before, after].every((mode) => mode === '120000' || mode === '000000')) {
      links.push(file)
    }
    if (after.startsWith('100')) {
      edited.push(file)
    }
    files.push(file)
    const hunks = patch.indexOf('\n@@ ')
    lines.set(
      file,
      hunks === -1
        ? ''
        : [...patch.slice(hunks).matchAll(/^[+-](.*)$/gm)].map((match) => match[1]).join('\n')
    )
  }
  const trees = [firstImports(git, base), firstImports(git, source)]
  return {
    base,
    source,
    files,
    lines,
    links,
    edited,
    versions(path) {
      return [base, source].flatMap((revision) =>
        git('ls-tree', revision, '--', path) ? [git('show', `${revision}:${path}`)] : []
      )
    },
    imports(paths) {
      const result = new Set()
      for (const tree of trees) {
        tree(paths, result)
      }
      return result
    }
  }
}
