// The public pages and emails speak the visitor's language, from the browser's
// Accept-Language. API and MCP answers stay in English.

import type { Context } from 'hono'
import { acceptedLanguages, matchLocale, translate, type Locale, type Vars } from '../../shared/i18n'
import messages from '../../shared/messages/public'

export type { Locale }

export const localeOf = (c: Context<any, any, any>) => matchLocale(acceptedLanguages(c.req.header('Accept-Language') ?? ''))

export const translator = (locale: Locale) => (key: string, vars?: Vars) => translate(messages, locale, key, vars)
