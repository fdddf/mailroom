// Answering an email that came in, from the inbox or as a draft through /mcp:
// to its Reply-To (or sender), threaded with In-Reply-To/References, quoting
// it. Who it goes to always comes from that email, never from what was saved
// or asked for: the quote would otherwise let someone who may write drafts,
// but not read the inbox, have the email sent to them.

import { and, eq } from 'drizzle-orm'
import { nowIso, type Db } from '../db'
import { mail, mailbox, type BodyFormat } from '../db/schema'
import type { Env } from '../env'
import { composeBody } from './compose'
import { sendAsDraft, type Seen } from './drafts'
import type { PreparedFiles } from './files'
import { sendMail } from './mailer'
import { bareAddress } from './text'

type Original = typeof mail.$inferSelect

// The email a reply answers, if it is (still) here.
export const findOriginal = async (db: Db, id: number | null, domainId?: number): Promise<Original | undefined> =>
  id === null ? undefined : db.query.mail.findFirst({ where: and(eq(mail.id, id), eq(mail.direction, 'in'), domainId === undefined ? undefined : eq(mail.domainId, domainId)) })

export const replyHead = (original: Pick<Original, 'replyTo' | 'fromAddr' | 'subject'>) => ({
  to: bareAddress(original.replyTo || original.fromAddr),
  subject: /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`.trim(),
})

// Send a reply, as draft `draft` if it was one. The original is then read,
// and archived if `archive`.
export async function sendReply(
  env: Env,
  db: Db,
  original: Original,
  r: {
    // The address the original arrived at when left out, if it is (still) a
    // mailbox; else the domain's default.
    from?: string
    message: string
    format: BodyFormat
    files: Extract<PreparedFiles, { ok: true }>
    archive?: boolean
    source: string
    draft?: Seen
  },
) {
  const { to, subject } = replyHead(original)
  const from = r.from || (await db.query.mailbox.findFirst({ columns: { address: true }, where: eq(mailbox.address, original.mailbox) }))?.address
  const send = () =>
    sendMail(env, db, {
      from,
      domainId: original.domainId,
      to: [to],
      subject,
      ...composeBody({
        message: { format: r.format, body: r.message },
        links: r.files.links,
        quote: { attribution: `On ${original.createdAt.slice(0, 10)}, ${original.fromAddr} wrote:`, text: original.text ?? '' },
      }),
      files: r.files.files,
      embedImages: true,
      headers: original.messageId ? { 'In-Reply-To': original.messageId, References: original.messageId } : undefined,
      source: r.source,
    })
  const sent = r.draft ? await sendAsDraft(db, r.draft, send) : await send()
  if (sent.ok) {
    // It has gone out: an error here would get it sent again.
    await db
      .update(mail)
      .set({ readAt: original.readAt ?? nowIso(), ...(r.archive && { archived: true }) })
      .where(eq(mail.id, original.id))
      .catch((err: unknown) => console.error('could not update an answered email', err))
  }
  return sent
}
