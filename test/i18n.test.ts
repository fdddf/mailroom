import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { acceptedLanguages, matchLocale, translate, TRANSLATED, type Table } from '../src/shared/i18n'
import publicMessages from '../src/shared/messages/public'
import { messages } from '../src/web/messages'
import { confirmationEmail } from '../src/worker/lib/subscribe'

const sources = (dir: string) =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((path) => /\.tsx?$/.test(path) && !path.includes('messages') && !path.endsWith('i18n.ts'))
    .map((path) => `${dir}/${path}`)

// The texts written out in calls of the translation functions.
const keysIn = (files: string[], functions: Record<string, number[]>) => {
  const keys = new Set<string>()
  const add = (node: ts.Node | undefined) => {
    if (!node) return
    if (ts.isStringLiteralLike(node)) keys.add(node.text)
    else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(add)
    else if (ts.isParenthesizedExpression(node)) add(node.expression)
  }
  for (const file of files) {
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) for (const i of functions[node.expression.text] ?? []) add(node.arguments[i])
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true))
  }
  return [...keys]
}

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()

const check = (table: Table) => {
  for (const [key, row] of Object.entries(table)) {
    expect(row, key).toHaveLength(TRANSLATED.length)
    for (const text of row) {
      expect(text.trim(), key).not.toBe('')
      expect(placeholders(text), `${key} -> ${text}`).toEqual(placeholders(key))
    }
  }
}

describe('translations', () => {
  it('covers every text of the dashboard', () => {
    const used = keysIn(sources('src/web'), { t: [0], msg: [0], tp: [1, 2] })
    expect(used.filter((key) => !Object.hasOwn(messages, key))).toEqual([])
  })

  it('covers every text of the public pages', () => {
    const files = ['routes/public.ts', 'routes/subscribe.ts', 'routes/oauth.ts', 'lib/subscribe.ts', 'lib/links.ts'].map((f) => `src/worker/${f}`)
    // notice(c, title, text) translates both.
    const used = keysIn(files, { t: [0], tr: [0], notice: [1, 2], errorPage: [1] })
    expect(used.filter((key) => !Object.hasOwn(publicMessages, key))).toEqual([])
  })

  it('keeps the placeholders, in every language', () => {
    check(messages)
    check(publicMessages)
  })

  it('picks the language of the reader', () => {
    expect(matchLocale(['zh-HK'])).toBe('zh-TW')
    expect(matchLocale(['zh-Hans-TW'])).toBe('zh-CN')
    expect(matchLocale(['pt-PT'])).toBe('pt-BR')
    expect(matchLocale(acceptedLanguages('nl, de-CH;q=0.8, en;q=0.9'))).toBe('en')
    expect(matchLocale(acceptedLanguages('nl, de-CH;q=0.8'))).toBe('de')
    expect(translate(publicMessages, 'ja', 'no such text')).toBe('no such text')
  })

  it('writes the confirmation email in that language', () => {
    const mail = confirmationEmail('A & Co', 'https://m.example.com/c/abc', 'zh-CN')
    expect(mail.subject).toBe('确认订阅 A & Co')
    expect(mail.html).toContain('A &amp; Co')
  })
})
