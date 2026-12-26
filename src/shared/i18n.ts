// Translations, for the dashboard and the public pages. The English text is the
// key, and each table gives it in every other language, in the order of
// TRANSLATED. {name} in a text is filled in from `vars`.

export const TRANSLATED = ['zh-CN', 'zh-TW', 'de', 'ja', 'ko', 'fr', 'it', 'pt-BR'] as const
export const LOCALES = ['en', ...TRANSLATED] as const
export type Locale = (typeof LOCALES)[number]

// Each language by its own name, for the picker.
export const LOCALE_NAMES: Record<Locale, string> = {
  en: 'English',
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  de: 'Deutsch',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  it: 'Italiano',
  'pt-BR': 'Português',
}

export type Row = readonly [string, string, string, string, string, string, string, string]
export type Table = Record<string, Row>
export type Vars = Record<string, string | number>

export const isLocale = (value: unknown): value is Locale => LOCALES.includes(value as Locale)

// The first of the reader's languages that there is a translation for. Chinese
// is Traditional for Taiwan, Hong Kong and Macau, or where it says Hant.
export const matchLocale = (preferred: readonly string[]): Locale => {
  for (const tag of preferred) {
    const [language, ...rest] = tag.trim().toLowerCase().split(/[-_]/)
    if (language === 'zh') return rest.includes('hant') || (!rest.includes('hans') && rest.some((r) => r === 'tw' || r === 'hk' || r === 'mo')) ? 'zh-TW' : 'zh-CN'
    const found = LOCALES.find((l) => l.split('-')[0]!.toLowerCase() === language)
    if (found) return found
  }
  return 'en'
}

// The languages of an Accept-Language header, best first.
export const acceptedLanguages = (header: string) =>
  header
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.split(';')
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
      return { tag: tag.trim(), q: q ? Number(q.slice(2)) || 0 : 1 }
    })
    .filter((l) => l.tag && l.q > 0)
    .sort((a, b) => b.q - a.q)
    .map((l) => l.tag)

// A text that is not in the table (one from elsewhere) stays as it is.
export const translate = (table: Table, locale: Locale, key: string, vars?: Vars) => {
  const row = locale !== 'en' && Object.hasOwn(table, key) ? table[key] : undefined
  const text = row ? row[TRANSLATED.indexOf(locale as (typeof TRANSLATED)[number])]! : key
  return vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : text
}

// Marks a text that is translated later, where it is shown.
export const msg = <T extends string>(text: T) => text
