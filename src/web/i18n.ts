// The dashboard's language: the one picked here, else the browser's. It is
// fixed while the page is open (picking another reloads it), so `t` can be
// used anywhere, at the top of a module too.
import { LOCALES, isLocale, matchLocale, translate, type Locale, type Vars } from '../shared/i18n'
import { messages } from './messages'

const STORAGE_KEY = 'mailroom_locale'

const read = (): Locale => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (isLocale(stored)) return stored
  } catch {
    // Private mode: the browser's language then.
  }
  return matchLocale(globalThis.navigator?.languages ?? [])
}

export const locale = read()
if (typeof document !== 'undefined') document.documentElement.lang = locale

export const setLocale = (next: Locale) => {
  if (next === locale || !LOCALES.includes(next)) return
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    return
  }
  location.reload()
}

export const t = (key: string, vars?: Vars) => translate(messages, locale, key, vars)

// A text about `count` things; {count} is filled in.
const plurals = new Intl.PluralRules(locale)
export const tp = (count: number, one: string, other: string, vars?: Vars) =>
  t(plurals.select(count) === 'one' ? one : other, { count: count.toLocaleString(locale), ...vars })
