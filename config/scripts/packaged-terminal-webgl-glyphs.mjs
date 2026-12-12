import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { deflateSync } from 'fflate'

const MIN_PACKED_PATH_LENGTH = 512
const GLYPH_PATH_PATTERN = /^M[A-Za-z\d., -]+$/

/**
 * The slice of an acorn token this packer reads; acorn's Token type has no `value`, so the payload
 * stays `unknown` until the `typeof` guard narrows it.
 * @typedef {{type: {label: string}, value: unknown, start: number, end: number}} GlyphToken
 * @typedef {(
 *   input: string,
 *   options: {ecmaVersion: 'latest', sourceType: 'module'}
 * ) => Iterable<GlyphToken>} GlyphTokenizer
 */

// acorn is a mobile dependency, so it resolves from mobile/ and loads lazily: importing the
// builder must not require the mobile tree to be installed.
/** @type {Promise<GlyphTokenizer> | undefined} */
let tokenizerPromise

/** @returns {Promise<GlyphTokenizer>} */
function loadTokenizer() {
  tokenizerPromise ??= Promise.resolve().then(() => {
    const mobileRequire = createRequire(new URL('../../mobile/package.json', import.meta.url))
    return mobileRequire('acorn').tokenizer
  })
  return tokenizerPromise
}

/**
 * @param {string} source
 * @returns {Promise<string>}
 */
async function packGlyphPaths(source) {
  const tokenizer = await loadTokenizer()
  /** @type {string[]} */
  const paths = []
  /** @type {string[]} */
  const chunks = []
  let cursor = 0
  for (const { type, value, start, end } of tokenizer(source, {
    ecmaVersion: 'latest',
    sourceType: 'module'
  })) {
    if (
      type.label !== 'string' ||
      typeof value !== 'string' ||
      value.length < MIN_PACKED_PATH_LENGTH ||
      !source.endsWith('data:{d:', start) ||
      !GLYPH_PATH_PATTERN.test(value)
    ) {
      continue
    }
    chunks.push(source.slice(cursor, start), `quirkyWebglGlyphPaths[${paths.length}]`)
    paths.push(value)
    cursor = end
  }
  if (paths.length === 0) {
    return source
  }
  chunks.push(source.slice(cursor))
  const packed = Buffer.from(deflateSync(Buffer.from(paths.join('\n')), { level: 9 })).toString(
    'base64'
  )
  return String.raw`import { inflateSync as quirkyInflateGlyphPaths } from 'fflate';
const quirkyWebglGlyphPaths = (() => {
  const encoded = atob(${JSON.stringify(packed)});
  const bytes = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) bytes[i] = encoded.charCodeAt(i);
  return new TextDecoder().decode(quirkyInflateGlyphPaths(bytes)).split('\n');
})();
${chunks.join('')}`
}

/** @returns {import('esbuild').Plugin} */
export function packagedTerminalWebglGlyphsPlugin() {
  return {
    name: 'packaged-terminal-webgl-glyphs',
    setup(build) {
      build.onLoad(
        { filter: /\/@xterm\/addon-webgl\/lib\/addon-webgl\.mjs$/ },
        async ({ path }) => ({
          contents: await packGlyphPaths(await readFile(path, 'utf8')),
          loader: 'js',
          resolveDir: dirname(path)
        })
      )
    }
  }
}
