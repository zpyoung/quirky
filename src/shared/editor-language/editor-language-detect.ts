import { parseSetupScriptShebang } from '../setup-script-shebang'
import { detectMonacoFilenameLanguage } from './monaco-filename-language'

function byLanguage(groups: Record<string, string>) {
  const languages = new Map<string, string>()
  for (const [language, names] of Object.entries(groups)) {
    for (const name of names.split(' ')) {
      languages.set(name, language)
    }
  }
  return languages
}

const extensions = byLanguage({
  // Monaco uses the base language IDs for TSX and JSX, not typescriptreact or javascriptreact.
  typescript: 'ts tsx cts mts',
  javascript: 'js jsx mjs cjs',
  json: 'json jsonc',
  dotenv: 'env',
  notebook: 'ipynb',
  markdown: 'md mdx',
  // the Markdown grammar leaves executable cells such as ```{r} and ```{python} uncolored.
  quarto: 'qmd rmd rmarkdown',
  mermaid: 'mmd mermaid',
  // without a JSP grammar, HTML colors the markup but leaves <% %> and ${} plain.
  html: 'html htm jsp jspf',
  xml: 'xml svg',
  python: 'py pyi',
  rust: 'rs',
  kotlin: 'kt kts',
  c: 'c h',
  cpp: 'cpp cc cxx hpp',
  'cuda-cpp': 'cu cuh',
  csharp: 'cs',
  // Monaco registers only .cls, but triggers and anonymous Apex scripts share its grammar.
  apex: 'cls trigger apex',
  ruby: 'rb',
  shell: 'sh just bash zsh fish',
  bat: 'bat cmd',
  powershell: 'ps1',
  yaml: 'yaml yml',
  ini: 'toml ini cfg conf',
  graphql: 'graphql gql prisma',
  dockerfile: 'dockerfile containerfile',
  makefile: 'make',
  groovy: 'groovy gvy gy gsh gradle jenkinsfile',
  elixir: 'ex exs',
  erlang: 'erl hrl',
  haskell: 'hs',
  clojure: 'clj',
  'glimmer-js': 'gjs',
  'glimmer-ts': 'gts',
  systemverilog: 'sv svh',
  verilog: 'v vh',
  nim: 'nim nims nimble',
  typst: 'typ',
  hcl: 'tf hcl'
})

// jsonl avoids whole-document JSON diagnostics on every record after the first.
// Monaco's Solidity ID is sol, not solidity. The final extension also covers .html.liquid.
const identityExtensions =
  'abap astro cmake css csv dart go java jsonl lean less liquid lua php proto r scala scss sol sql svelte swift tsv twig vue zig'
for (const id of identityExtensions.split(' ')) {
  extensions.set(id, id)
}

// case-insensitive filesystems can return a different spelling of the same filename.
const filenames = byLanguage({
  dockerfile: 'dockerfile containerfile',
  groovy: 'jenkinsfile',
  makefile: 'makefile',
  cmake: 'cmakelists.txt',
  ini: '.gitignore .gitattributes .editorconfig',
  dotenv: '.env .env.local .env.development .env.production',
  // direnv sources .envrc as a shell script, unlike a dotenv file.
  shell:
    'justfile .justfile .envrc .bashrc .bash_profile .bash_login .bash_logout .profile .zshrc .zshenv .zprofile .zlogin .zlogout'
})

const interpreters = byLanguage({
  shell: 'sh bash zsh dash ksh ash fish',
  python: 'python pypy',
  javascript: 'node nodejs deno bun',
  typescript: 'ts-node tsx',
  ruby: 'ruby',
  perl: 'perl',
  php: 'php',
  lua: 'lua luajit',
  powershell: 'pwsh powershell',
  groovy: 'groovy'
})

export function detectLanguage(filePath: string, content?: string): string {
  const filename = filePath.split(/[/\\]/).pop()!
  const name = filename.toLowerCase()
  const dot = name.lastIndexOf('.')
  const extension = dot === -1 ? '' : name.slice(dot + 1)
  const registered =
    filenames.get(name) ?? extensions.get(extension) ?? detectMonacoFilenameLanguage(filename)
  if (registered === undefined) {
    // Jenkinsfile.release is a pipeline, but a known extension such as Jenkinsfile.md wins.
    if (name.startsWith('jenkinsfile.')) {
      return 'groovy'
    }
    // Dockerfile.dev is a build variant; Dockerfile.dockerignore is an ignore file.
    if (
      /^(docker|container)file\./.test(name) &&
      extension !== 'dockerignore' &&
      extension !== 'containerignore'
    ) {
      return 'dockerfile'
    }
    // scoped dotenv names can still have a more specific language, as in .env.local.ts.
    if (name.startsWith('.env.')) {
      return 'dotenv'
    }
  }

  const language = registered ?? 'plaintext'
  // a shebang can identify an extensionless script, but must not override a name like notes.txt.
  if (language === 'plaintext' && dot === -1 && content !== undefined) {
    // bound the scan because detection can run on every keystroke in a large file.
    const interpreter = parseSetupScriptShebang(content.slice(0, 256))?.interpreter
    return interpreters.get(interpreter?.replace(/[\d.]+$/, '') ?? '') ?? language
  }
  return language
}
