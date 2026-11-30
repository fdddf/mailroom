import { describe, expect, it, vi } from 'vitest'
import { MAX_MESSAGE, MAX_RECIPIENTS, MAX_REPLY, MAX_SUBJECT, preview, readyToSend } from '../src/worker/lib/drafts'
import { replyHead, sendReply } from '../src/worker/lib/reply'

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

describe('replies', () => {
  const original = { fromAddr: 'Ann <Ann@Example.com>', replyTo: '', subject: 'Hello' }

  it('go to the Reply-To, else the sender', () => {
    expect(replyHead(original)).toEqual({ to: 'ann@example.com', subject: 'Re: Hello' })
    expect(replyHead({ ...original, replyTo: 'Desk <desk@example.com>', subject: 'RE: Hello' })).toEqual({ to: 'desk@example.com', subject: 'RE: Hello' })
    expect(replyHead({ ...original, subject: '' }).subject).toBe('Re:')
  })

  it('can have any subject, but a shorter message', () => {
    const reply = { toText: 'ann@example.com', ccText: '', subject: `Re: ${'x'.repeat(MAX_SUBJECT)}`, message: 'x'.repeat(MAX_REPLY) }
    expect(readyToSend(reply, true).ok).toBe(true)
    expect(readyToSend(reply).ok).toBe(false)
    expect(readyToSend({ ...reply, message: `${reply.message}x` }, true)).toMatchObject({ ok: false, error: 'invalid_message' })
  })
})

describe('sendReply', () => {
  // Enough of the database to send: the sender's mailbox, and writes that
  // resolve to `rows` (none: the draft could not be claimed).
  const setup = (rows: unknown[] = [{ id: 1 }]) => {
    const write = () => {
      const done = Promise.resolve(rows)
      const chain: Record<string, unknown> = { then: done.then.bind(done), catch: done.catch.bind(done) }
      for (const step of ['set', 'values', 'from', 'where', 'returning', 'onConflictDoNothing']) chain[step] = () => chain
      return chain
    }
    const db = {
      query: { mailbox: { findFirst: async () => ({ address: 'hello@example.org', name: 'Hello', domainId: 1 }) } },
      insert: vi.fn(write),
      update: vi.fn(write),
      delete: vi.fn(write),
      select: vi.fn(write),
    }
    const send = vi.fn(async (_email: Record<string, unknown>) => ({ messageId: '<sent@example.org>' }))
    const original = { id: 7, domainId: 1, mailbox: 'hello@example.org', fromAddr: 'Ann <ann@example.com>', replyTo: 'desk@example.com', subject: 'Hello', text: 'One\nTwo', messageId: '<m7@example.com>', createdAt: '2026-11-30T09:00:00.000Z', readAt: null }
    const reply = (draft?: { id: string; version: number }) =>
      sendReply({ EMAIL: { send } } as never, db as never, original as never, { message: 'Hi', format: 'text', files: { ok: true, files: [], links: [] }, source: 'mcp:test', draft })
    return { db, send, reply }
  }

  it('threads with the original, quotes it, and goes to its Reply-To alone', async () => {
    const { db, send, reply } = setup()
    expect((await reply({ id: 'd', version: 2 })).ok).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    const email = send.mock.calls[0]![0]
    expect(email).toMatchObject({
      to: ['desk@example.com'],
      subject: 'Re: Hello',
      text: 'Hi\n\nOn 2026-11-30, Ann <ann@example.com> wrote:\n> One\n> Two',
      headers: { 'In-Reply-To': '<m7@example.com>', References: '<m7@example.com>' },
    })
    expect(email).not.toHaveProperty('cc')
    expect(db.delete).toHaveBeenCalledTimes(1)
  })

  it('keeps the draft when sending fails', async () => {
    const { db, send, reply } = setup()
    send.mockRejectedValueOnce(new Error('no'))
    expect(await reply({ id: 'd', version: 2 })).toMatchObject({ ok: false, error: 'send_failed' })
    expect(db.delete).not.toHaveBeenCalled()
  })

  it('sends nothing for a draft that is gone', async () => {
    const { send, reply } = setup([])
    expect(await reply({ id: 'd', version: 2 })).toMatchObject({ ok: false, status: 409, error: 'draft_gone' })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('preview', () => {
  it('reads text and HTML, also when cut inside a tag', () => {
    expect(preview('Hi\n\n  there', 'text')).toBe('Hi there')
    expect(preview('<p>Hi <b>Bob</b> &amp; co</p><p class="lo', 'html')).toBe('Hi Bob & co')
  })
})
