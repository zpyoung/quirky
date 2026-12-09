const LATIN_RUN = /(?:[\u00c0-\u024f\u1e00-\u1eff\ufb00-\ufb06]|[\u0300-\u036f])+/g
const MARKS = /[\u0300-\u036f]+/g
const UNSPLIT: Readonly<Record<string, string>> = {
  ß: 'ss',
  ẞ: 'SS',
  Æ: 'AE',
  æ: 'ae',
  Ð: 'D',
  ð: 'd',
  Đ: 'D',
  đ: 'd',
  Ħ: 'H',
  ħ: 'h',
  ı: 'i',
  Ł: 'L',
  ł: 'l',
  Ø: 'O',
  ø: 'o',
  Œ: 'OE',
  œ: 'oe',
  Þ: 'TH',
  þ: 'th'
}
const UNSPLIT_LETTER = new RegExp(`[${Object.keys(UNSPLIT).join('')}]`, 'g')

export function foldLatinAccents(input: string): string {
  return input.replace(LATIN_RUN, (run) =>
    run
      .replace(MARKS, '')
      .normalize('NFKD')
      .replace(MARKS, '')
      .replace(UNSPLIT_LETTER, (letter) => UNSPLIT[letter])
  )
}
