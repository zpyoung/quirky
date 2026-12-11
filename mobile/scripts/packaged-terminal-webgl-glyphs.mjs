import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { deflateSync } from 'fflate'

const MIN_PACKED_PATH_LENGTH = 512

async function packGlyphPaths(source) {
  const { tokenizer } = await import('acorn')
  const paths = []
  const chunks = []
  let cursor = 0
  for (const { type, value, start, end } of tokenizer(source, {
    ecmaVersion: 'latest',
    sourceType: 'module'
  })) {
    if (
      type.label !== 'string' ||
      value.length < MIN_PACKED_PATH_LENGTH ||
      !source.endsWith('data:{d:', start) ||
      !/^M[A-Za-z\d., -]+$/.test(value)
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
