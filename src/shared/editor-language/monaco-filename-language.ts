// generated metadata avoids loading Monaco during session restoration.
import associations from './monaco-language-associations.json'

function indexAssociations(field: 'filenames' | 'extensions') {
  const index = new Map<string, string>()
  for (const language of associations) {
    // later registrations win ambiguous associations such as .pp, just as in Monaco.
    for (const name of language[field]) {
      index.set(name.toLowerCase(), language.id)
    }
  }
  return index
}

const exactNames = indexAssociations('filenames')
const extensions = indexAssociations('extensions')
const suffixes = Array.from(extensions.keys()).sort((a, b) => b.length - a.length)

export function detectMonacoFilenameLanguage(filename: string): string | undefined {
  const name = filename.toLowerCase()
  const exact = exactNames.get(name)
  if (exact) {
    return exact
  }

  for (const suffix of suffixes) {
    if (suffix && name.endsWith(suffix)) {
      return extensions.get(suffix)
    }
  }
  return undefined
}
