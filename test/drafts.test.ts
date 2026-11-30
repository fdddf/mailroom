import { describe, expect, it } from 'vitest'
import { MAX_MESSAGE, MAX_RECIPIENTS, MAX_SUBJECT, preview, readyToSend } from '../src/worker/lib/drafts'

describe('readyToSend', () => {
  const draft = { toText: 'Ann <ann@example.com>, bob@example.com', ccText: '', subject: ' Hi ', message: '\nHello\n' }

  it('gives a complete draft as it is sent', () => {
    expect(readyToSend(draft)).toEqual({ ok: true, to: ['Ann <ann@example.com>', 'bob@example.com'], cc: [], subject: 'Hi', message: 'Hello' })
  })

  it('says what is missing or wrong', () => {
    const error = (change: Partial<typeof draft>) => {
      const ready = readyToSend({ ...draft, ...change })
      return ready.ok ? null : ready.error
    }
    expect(error({ toText: ' ' })).toBe('invalid_to')
    expect(error({ toText: 'ann@exam' })).toBe('invalid_to')
    expect(error({ ccText: 'nobody' })).toBe('invalid_cc')
    expect(error({ subject: ' ' })).toBe('invalid_subject')
    expect(error({ subject: 'x'.repeat(MAX_SUBJECT + 1) })).toBe('invalid_subject')
    expect(error({ message: '\n' })).toBe('invalid_message')
    expect(error({ message: 'x'.repeat(MAX_MESSAGE + 1) })).toBe('invalid_message')
    expect(error({ toText: Array.from({ length: MAX_RECIPIENTS }, (_, i) => `a${i}@example.com`).join(','), ccText: 'b@example.com' })).toBe('too_many_recipients')
  })
})

describe('preview', () => {
  it('reads text and HTML, also when cut inside a tag', () => {
    expect(preview('Hi\n\n  there', 'text')).toBe('Hi there')
    expect(preview('<p>Hi <b>Bob</b> &amp; co</p><p class="lo', 'html')).toBe('Hi Bob & co')
  })
})
