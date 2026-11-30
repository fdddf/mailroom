// Drafts, for Compose and replies, which save them as they are typed. /mcp
// works on the same ones: see lib/drafts.ts for how the two stay out of each
// other's way. Sending one is POST /mail/send, or /mail/:id/reply for a reply,
// with the draft it was written as.

import { eq, isNull, or } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { BODY_FORMATS, draft, mailbox } from '../../db/schema'
import type { AppEnv } from '../../env'
import { MAX_DRAFT_MESSAGE, draftFiles, listDrafts, updateDraft } from '../../lib/drafts'
import { publicBase } from '../../lib/files'
import { findOriginal } from '../../lib/reply'
import { validate } from '../../lib/validate'

const idParam = z.object({ id: z.uuid('invalid_id') })

// Kept exactly as typed.
const input = z.object({
  // The version this editor last saw (null: not saved yet), and the id it
  // made up for itself.
  version: z.number().int().nullable(),
  editor: z.uuid('invalid_id'),
  // For a new draft: the email it is a reply to.
  replyTo: z.number().int().positive().nullable().default(null),
  from: z.string().trim().toLowerCase().max(320, 'too_long').default(''),
  to: z.string().max(20_000, 'too_long').default(''),
  cc: z.string().max(20_000, 'too_long').default(''),
  subject: z.string().max(2000, 'too_long').default(''),
  message: z.string().max(MAX_DRAFT_MESSAGE, 'too_long').default(''),
  format: z.enum(BODY_FORMATS).default('text'),
  signatureId: z.number().int().positive().nullable().default(null),
  // Looked up together, and D1 allows 100 bound parameters a query.
  files: z
    .array(z.object({ fileId: z.number().int().positive(), link: z.boolean() }))
    .max(90, 'too_many_files')
    .default([]),
})

export const draftRoutes = new Hono<AppEnv>()
  // All of them, or the replies to one email.
  .get('/', validate('query', z.object({ replyTo: z.coerce.number().int().positive().optional() })), async (c) => {
    const { replyTo } = c.req.valid('query')
    const d = c.var.domain
    const where = replyTo ? eq(draft.replyToId, replyTo) : d ? or(eq(draft.domainId, d.id), isNull(draft.domainId)) : undefined
    return c.json({ items: await listDrafts(c.var.db, where) })
  })

  // With its files, and how many of them are no longer in the library.
  .get('/:id', validate('param', idParam), async (c) => {
    const db = c.var.db
    const row = await db.query.draft.findFirst({ where: eq(draft.id, c.req.valid('param').id) })
    if (!row) return c.json({ error: 'not_found' }, 404)
    const { files, missing } = await draftFiles(db, publicBase(c.env, c.req.url), row)
    return c.json({
      id: row.id,
      // The email it answers, unless that is gone.
      replyTo: (await findOriginal(db, row.replyToId))?.id ?? null,
      from: row.fromAddr,
      to: row.toText,
      cc: row.ccText,
      subject: row.subject,
      message: row.message,
      format: row.format,
      signatureId: row.signatureId,
      files,
      missingFiles: missing.length,
      version: row.version,
      updatedAt: row.updatedAt,
    })
  })

  // For an open editor to notice changes made elsewhere; nulls when it is gone.
  .get('/:id/version', validate('param', idParam), async (c) => {
    const row = await c.var.db.query.draft.findFirst({ columns: { version: true, editor: true }, where: eq(draft.id, c.req.valid('param').id) })
    return c.json({ version: row?.version ?? null, editor: row?.editor ?? null })
  })

  // Save a draft, new or not. It belongs to its sender's domain; one without
  // a sender stays where it was, or goes to that of the email it answers, or
  // the picked one. One that is
  // gone (sent, say) is not made again: that takes a new id.
  .put('/:id', validate('param', idParam), validate('json', input), async (c) => {
    const { id } = c.req.valid('param')
    const { version, editor, replyTo, from, to, cc, ...rest } = c.req.valid('json')
    const db = c.var.db
    const sender = from ? await db.query.mailbox.findFirst({ columns: { domainId: true }, where: eq(mailbox.address, from) }) : undefined
    const fields = { ...rest, fromAddr: from, toText: to, ccText: cc }
    if (version === null) {
      const original = await findOriginal(db, replyTo)
      const [made] = await db
        .insert(draft)
        .values({ ...fields, id, editor, replyToId: original?.id ?? null, domainId: sender?.domainId ?? original?.domainId ?? c.var.domain?.id ?? null })
        .onConflictDoNothing()
        .returning({ version: draft.version, updatedAt: draft.updatedAt })
      if (made) return c.json(made)
    }
    const saved = await updateDraft(db, { id, version, editor }, { ...fields, ...(sender && { domainId: sender.domainId }) }, editor)
    if (!saved.ok) return c.json({ error: saved.error }, saved.status)
    return c.json({ version: saved.draft.version, updatedAt: saved.draft.updatedAt })
  })

  // Whatever its version. Fine for one that was never saved, or is gone.
  .delete('/:id', validate('param', idParam), async (c) => {
    await c.var.db.delete(draft).where(eq(draft.id, c.req.valid('param').id))
    return c.json({ ok: true })
  })
