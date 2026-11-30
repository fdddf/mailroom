// Drafts of single emails (table `draft`), shared by the dashboard (Compose
// and replies) and /mcp: either can list, change and send one, whoever wrote it. Someone can have a draft
// open while someone else works on it, so changing, sending or deleting one
// says which version was seen and is refused when that is not the latest;
// and sending claims the draft first, so it goes out once.

import { and, desc, eq, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { nowIso, type Db } from '../db'
import { draft, file, mail, type Draft } from '../db/schema'
import { fileColumns, withUrl } from './files'
import type { SendResult } from './mailer'
import { htmlToText, parseAddressList } from './text'

// What can be sent. A draft can be longer, while it is being cut down.
export const MAX_SUBJECT = 300
export const MAX_MESSAGE = 200_000
export const MAX_REPLY = 20_000
export const MAX_RECIPIENTS = 50
// What can be saved, which keeps a row within what D1 stores.
export const MAX_DRAFT_MESSAGE = 500_000

// Sending takes seconds. A claim this old is of a request that broke off.
const CLAIM_MS = 10 * 60_000

// A draft as someone saw it. `version` is null for one that was never saved as
// far as they know. `editor` (dashboard only): a draft this same editor saved
// last is fine in any version, since it may have missed the answer.
export type Seen = { id: string; domainId?: number } & ({ version: number; editor?: undefined } | { version: number | null; editor: string })

const isSeen = (s: Seen) =>
  and(
    eq(draft.id, s.id),
    s.domainId === undefined ? undefined : eq(draft.domainId, s.domainId),
    or(s.version === null ? sql`0` : eq(draft.version, s.version), s.editor === undefined ? sql`0` : eq(draft.editor, s.editor)),
  )
const isFree = () => or(isNull(draft.sendingAt), lt(draft.sendingAt, new Date(Date.now() - CLAIM_MS).toISOString()))

// Why a draft could not be changed, sent or deleted.
export type Refusal = 'draft_gone' | 'draft_sending' | 'draft_changed'
const refusal = async (db: Db, s: Seen): Promise<Refusal> => {
  const where = and(eq(draft.id, s.id), s.domainId === undefined ? undefined : eq(draft.domainId, s.domainId))
  const [row] = await db.select({ free: sql<number>`coalesce(${isFree()}, 0)` }).from(draft).where(where)
  return !row ? 'draft_gone' : row.free ? 'draft_changed' : 'draft_sending'
}

type Result<T> = ({ ok: true } & T) | { ok: false; status: 409; error: Refusal }
const refused = async (db: Db, s: Seen) => ({ ok: false, status: 409, error: await refusal(db, s) }) as const

export type DraftFields = Pick<Draft, 'fromAddr' | 'toText' | 'ccText' | 'subject' | 'message' | 'format' | 'signatureId' | 'files'>

// Change a draft; what is left out stays. `by` goes into `editor`.
export async function updateDraft(db: Db, s: Seen, set: Partial<DraftFields> & { domainId?: number }, by: string): Promise<Result<{ draft: Draft }>> {
  const [row] = await db
    .update(draft)
    .set({ ...set, editor: by, version: sql`${draft.version} + 1`, sendingAt: null, updatedAt: nowIso() })
    .where(and(isSeen(s), isFree()))
    .returning()
  return row ? { ok: true, draft: row } : refused(db, s)
}

export async function deleteDraft(db: Db, s: Seen): Promise<Result<object>> {
  const rows = await db.delete(draft).where(and(isSeen(s), isFree())).returning({ id: draft.id })
  return rows.length ? { ok: true } : refused(db, s)
}

// Send what was written as draft `s`, with `send`, and remove the draft. Only
// whoever claims it sends. When `send` fails the draft is free again. When it
// throws, the email may have gone out: the claim stays until it runs out.
export async function sendAsDraft(db: Db, s: Seen, send: () => Promise<SendResult>): Promise<SendResult | { ok: false; status: 409; error: Refusal }> {
  const claim = nowIso()
  const claimed = await db.update(draft).set({ sendingAt: claim }).where(and(isSeen(s), isFree())).returning({ id: draft.id })
  if (!claimed.length) {
    const no = await refused(db, s)
    // Sent before it was ever saved: there is nothing to claim.
    if (s.version === null && no.error === 'draft_gone') return send()
    return no
  }
  const sent = await send()
  const mine = and(eq(draft.id, s.id), eq(draft.sendingAt, claim))
  if (sent.ok) {
    // It has gone out: an error here would get it sent again.
    await db
      .delete(draft)
      .where(mine)
      .catch((err: unknown) => console.error('could not remove a sent draft', err))
  } else await db.update(draft).set({ sendingAt: null }).where(mine)
  return sent
}

// A draft as it would be sent, or what is missing. A reply (`reply`) has the
// subject of what it answers, however long, and a shorter limit, since that
// is quoted under it.
export function readyToSend(d: Pick<Draft, 'toText' | 'ccText' | 'subject' | 'message'>, reply = false) {
  const no = (error: string, message: string) => ({ ok: false, error, message }) as const
  const [to, cc] = [parseAddressList(d.toText), parseAddressList(d.ccText)]
  if (!to) return no('invalid_to', 'An address in to is not valid')
  if (!cc) return no('invalid_cc', 'An address in cc is not valid')
  if (!to.length) return no('invalid_to', 'It has no recipient yet')
  if (to.length + cc.length > MAX_RECIPIENTS) return no('too_many_recipients', `At most ${MAX_RECIPIENTS} recipients; use a broadcast for a list`)
  const subject = d.subject.trim()
  if (!reply && (!subject || subject.length > MAX_SUBJECT)) return no('invalid_subject', subject ? `The subject is over ${MAX_SUBJECT} characters` : 'It has no subject yet')
  const message = d.message.trim()
  const limit = reply ? MAX_REPLY : MAX_MESSAGE
  if (!message || message.length > limit) return no('invalid_message', message ? `The message is over ${limit} characters` : 'It has no message yet')
  return { ok: true, to, cc, subject, message } as const
}

// A draft's files as the library lists them (whichever domain they belong
// to), and the ids of those that are no longer there.
export async function draftFiles(db: Db, base: string, d: Pick<Draft, 'files'>) {
  const ids = d.files.map((f) => f.fileId)
  const found = ids.length
    ? await db
        .select(fileColumns)
        .from(file)
        .where(and(inArray(file.id, ids), eq(file.status, 'ready')))
    : []
  const library = new Map(found.map(withUrl(base)).map((f) => [f.id, f]))
  return {
    files: d.files.flatMap(({ fileId, link }) => {
      const picked = library.get(fileId)
      return picked ? [{ file: picked, link }] : []
    }),
    missing: ids.filter((id) => !library.has(id)),
  }
}

// The start of a message, readable. Cutting HTML can leave half a tag at the end.
export const preview = (start: string, format: string) =>
  (format === 'html' ? htmlToText(start.replace(/<[^>]*$/, '')) : start).replace(/\s+/g, ' ').trim().slice(0, 160)

// Last changed first.
export async function listDrafts(db: Db, where: SQL | undefined, limit?: number) {
  const query = db
    .select({
      id: draft.id,
      domainId: draft.domainId,
      from: draft.fromAddr,
      to: draft.toText,
      cc: draft.ccText,
      subject: draft.subject,
      format: draft.format,
      start: sql<string>`substr(${draft.message}, 1, 4000)`,
      fileCount: sql<number>`json_array_length(${draft.files})`,
      // The email it answers, unless that is gone.
      replyTo: mail.id,
      editor: draft.editor,
      updatedAt: draft.updatedAt,
    })
    .from(draft)
    .leftJoin(mail, and(eq(mail.id, draft.replyToId), eq(mail.direction, 'in')))
    .where(where)
    .orderBy(desc(draft.updatedAt))
  const rows = limit ? await query.limit(limit) : await query
  return rows.map(({ start, format, editor, ...row }) => ({
    ...row,
    snippet: preview(start, format),
    // The app or key that saved it last; null when that was the dashboard.
    editedBy: editor.startsWith('mcp:') ? editor.slice(4) : null,
  }))
}
