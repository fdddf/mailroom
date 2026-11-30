// /mcp — a Model Context Protocol server, so an AI assistant (Claude Code,
// or any MCP client that can send a header) can work with one of our
// domains: add contacts, write and send broadcasts, send an email, or write
// one as a draft (the same drafts as in the dashboard) and send that.
//
// It takes the same API keys as /v1 (Authorization: Bearer mr_…), or an
// OAuth access token from an app approved for a domain (routes/oauth.ts),
// for clients that can only sign in (ChatGPT, claude.ai). Either is good for
// one domain; each tool needs the scope noted on it, and a caller only sees
// the tools it may use. Streamable HTTP, stateless: every POST is answered on
// its own, with JSON. Reference: docs/mcp.md.
//
// /mcp/<domain> is the same server under each domain's own address, for
// apps that allow one connector per URL (claude.ai): signing in there is
// for that domain, and a key or token for another domain is turned away.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js'
import { and, asc, desc, eq, inArray, like, lt, or, sql, type SQL } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'
import { BODY_FORMATS, broadcast, broadcastRecipient, contact, contactSegment, domain, mailbox, draft, segment, type ApiScope, type Broadcast, type Domain, type Draft } from '../db/schema'
import type { AppEnv, Env } from '../env'
import { RECIPIENT_STATES, cancelBroadcast, deliveryCounts, footerText, listRecipients, queueBroadcast, sendTestBroadcast, subscriberCount } from '../lib/broadcast'
import { composeBody } from '../lib/compose'
import { ensureSegments, importContacts, segmentNamesOf } from '../lib/contacts'
import { MAX_DRAFT_MESSAGE, MAX_RECIPIENTS, deleteDraft, draftFiles, listDrafts, readyToSend, sendAsDraft, updateDraft, type Refusal } from '../lib/drafts'
import { prepareFiles, publicBase } from '../lib/files'
import { emailConfigured, resolveSender, sendMail } from '../lib/mailer'
import { findOriginal, replyHead, sendReply } from '../lib/reply'
import { htmlToText, isEmail, parseAddressList } from '../lib/text'
import { optionalFields } from '../lib/validate'
import { contains, getDb } from '../db'
import { oauthGrant } from '../db/schema'
import { mcpPathDomain, verifyAccessToken, wwwAuthenticate } from '../lib/oauth'
import { API_KEY, findApiKey } from './v1'

const MAX_ADD = 1000
// Addresses per DELETE in remove_from_segment, under D1's 100 bound parameters.
const REMOVE_CHUNK = 90

// Who is calling: an API key, or an app signed in with OAuth.
type Caller = AppEnv['Variables']['caller']
type Ctx = { env: Env; db: AppEnv['Variables']['db']; domain: Domain; key: Caller; origin: string }

// The domain is named up front: someone with several domains adds one server
// per domain, and the assistant has to tell them apart.
const instructions = (domain: string) => `Mailroom: email for ${domain}, and only ${domain}; other domains are other servers. Every tool here reads or changes ${domain}: when the user names another domain, use that domain's server instead. Call get_domain to see the mailboxes, segments and what this connection may do.

Bulk email goes out as a broadcast, never as many send_email calls: a broadcast sends each subscriber of a segment their own copy, with an unsubscribe link, and skips everyone who unsubscribed, bounced or complained.
1. add_contacts to put people in a segment (only people who agreed to receive this email).
2. create_broadcast for that segment: it is a draft and sends nothing.
3. send_test_broadcast to check it in a real inbox, and show the user the draft.
4. send_broadcast only once the user has approved this draft and the number of recipients.
send_email is for a single message (at most 50 recipients, who all see each other). It sends at once and needs no draft.

A single message can also be a draft: create_draft and update_draft write it, send_draft sends it. Writing and sending are separate: use send_email when the user wants something sent, and a draft when they want it written, kept or looked over first. These are the same drafts as under Drafts in the dashboard, so one the user wrote there can be found with list_drafts, read with get_draft and sent with send_draft, files included. They have nothing to do with drafts of broadcasts.`

const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] })
const fail = (error: string, message?: string) => ({ isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error, ...(message && { message }) }) }] })

const emailArg = z.string().trim().toLowerCase().describe('Email address')
const broadcastId = z.number().int().positive().describe('The broadcast id')

const broadcastView = (b: Broadcast, segmentName: string | null) => ({
  id: b.id,
  name: b.name,
  status: b.status,
  segment: segmentName,
  from: b.fromAddr,
  subject: b.subject,
  previewText: b.previewText,
  format: b.format,
  source: b.source,
  createdAt: b.createdAt,
  scheduledAt: b.scheduledAt,
  sentAt: b.sentAt,
  total: b.total,
  sent: b.sent,
  failed: b.failed,
})

const findSegment = (x: Ctx, name: string) =>
  x.db.query.segment.findFirst({ where: and(eq(segment.domainId, x.domain.id), eq(segment.name, name.trim())) })

const findBroadcast = (x: Ctx, id: number) => x.db.query.broadcast.findFirst({ where: and(eq(broadcast.id, id), eq(broadcast.domainId, x.domain.id)) })

const segmentName = async (x: Ctx, id: number | null) => (id ? ((await x.db.query.segment.findFirst({ columns: { name: true }, where: eq(segment.id, id) }))?.name ?? null) : null)

const unknownSegment = async (x: Ctx, name: string) => {
  const names = (await x.db.select({ name: segment.name }).from(segment).where(eq(segment.domainId, x.domain.id))).map((s) => s.name)
  return fail('unknown_segment', `No segment "${name}" on ${x.domain.name}. Segments: ${names.length ? names.join(', ') : 'none yet (create_segment or add_contacts makes them)'}`)
}

// The broadcast fields an assistant writes.
const draftFields = {
  subject: z.string().trim().min(1).max(300).describe('Subject line; placeholders work here too'),
  message: z
    .string()
    .trim()
    .min(1)
    .max(200_000)
    .describe(
      'The email. Placeholders: {{first_name}}, {{last_name}}, {{email}}. Do not end it with an unsubscribe line: the domain\'s footer (see get_domain), saying why they get it, with an Unsubscribe link, is added to every email. Only to word that yourself for this one email, use {{unsubscribe_url}} in a sentence or link, e.g. <a href="{{unsubscribe_url}}">Unsubscribe</a>; a bare {{unsubscribe_url}} on its own line is dropped.',
    ),
  format: z.enum(BODY_FORMATS).default('text').describe('"text" (HTML is made from it) or "html" (the text part is made from it)'),
  previewText: z.string().trim().max(200).default('').describe('Optional line that inboxes show after the subject'),
  from: z.string().trim().toLowerCase().optional().describe("One of the domain's mailboxes (see get_domain); the default mailbox when left out"),
  name: z.string().trim().max(200).optional().describe('Name in the dashboard; the subject when left out'),
}

const draftId = z.uuid().describe('The draft id (see list_drafts)')
const draftVersion = z.number().int().positive().describe('The version you have seen, from get_draft, create_draft or update_draft')
// An address or several, as a draft keeps them: one line.
const addresses = z.union([z.string(), z.array(z.string())])
const asLine = (v: string | string[]) => (Array.isArray(v) ? v.join(', ') : v).trim()

// The fields of a draft of a single email. Nothing is required until it is
// sent. No defaults here: in update_draft what is left out must stay.
const emailDraftFields = {
  from: z.string().trim().toLowerCase().optional().describe("One of the domain's mailboxes (see get_domain)"),
  to: addresses.optional().describe('Address or list of addresses; can be added later'),
  cc: addresses.optional(),
  subject: z.string().trim().max(300).optional(),
  message: z.string().max(MAX_DRAFT_MESSAGE).optional().describe('The whole body, in `format`, with a signature if it should have one: none is added'),
  format: z.enum(BODY_FORMATS).optional().describe('"text" or "html" (a text part is made from it when sending)'),
}
type EmailDraftArgs = { [K in keyof typeof emailDraftFields]?: z.infer<(typeof emailDraftFields)[K]> }

const findDraft = (x: Ctx, id: string) => x.db.query.draft.findFirst({ where: and(eq(draft.id, id), eq(draft.domainId, x.domain.id)) })

const draftView = async (x: Ctx, d: Draft) => {
  const { files, missing } = await draftFiles(x.db, publicBase(x.env, x.origin), d)
  const original = await findOriginal(x.db, d.replyToId, x.domain.id)
  return {
    id: d.id,
    version: d.version,
    // Not the email itself: reading drafts is not reading the inbox.
    ...(original && { replyTo: { from: original.fromAddr, subject: original.subject, receivedAt: original.createdAt } }),
    from: d.fromAddr,
    ...(original ? { ...replyHead(original), cc: '' } : { to: d.toText, cc: d.ccText, subject: d.subject }),
    format: d.format,
    message: d.message,
    files: files.map((f) => ({ id: f.file.id, name: f.file.name, size: f.file.size, sentAs: f.link ? 'link' : 'attachment' })),
    ...(missing.length && { missingFiles: missing }),
    updatedAt: d.updatedAt,
  }
}

const REFUSALS: Record<Refusal, string> = {
  draft_gone: 'There is no such draft on this domain: it may have been sent or deleted. Do not write it again to send it without asking the user.',
  draft_sending: 'It is being sent right now.',
  draft_changed: 'It has changed since the version you saw. Read it again with get_draft.',
}
const refuse = (error: Refusal) => fail(error, REFUSALS[error])

// What an assistant gave for a draft, checked: what it says must be usable,
// though it may leave things out.
const draftSet = async (x: Ctx, a: EmailDraftArgs) => {
  for (const key of ['to', 'cc'] as const) {
    if (a[key] !== undefined && !parseAddressList(asLine(a[key]))) return { error: fail(`invalid_${key}`, `An address in ${key} is not valid, or there are more than ${MAX_RECIPIENTS}`) }
  }
  const sender = a.from ? await resolveSender(x.db, { address: a.from, domainId: x.domain.id }) : undefined
  if (a.from && !sender) return { error: fail('unknown_sender', `${a.from} is not a mailbox of ${x.domain.name}`) }
  return {
    set: {
      ...(sender && { fromAddr: sender.email }),
      ...(a.to !== undefined && { toText: asLine(a.to) }),
      ...(a.cc !== undefined && { ccText: asLine(a.cc) }),
      ...(a.subject !== undefined && { subject: a.subject }),
      ...(a.message !== undefined && { message: a.message }),
      ...(a.format !== undefined && { format: a.format }),
    },
  }
}

// Which OAuth scopes a tool needs, as ChatGPT reads them from the tool list.
const oauthScope = (...scopes: ApiScope[]) => ({ securitySchemes: [{ type: 'oauth2', scopes }] })

const register = (mcp: McpServer, x: Ctx) => {
  const may = (scope: ApiScope) => x.key.scopes.includes(scope)
  // Every tool description starts with the domain, so that the same tool of
  // two servers (two domains) reads differently.
  const server = {
    registerTool: ((name: string, config: { description?: string }, cb: unknown) =>
      mcp.registerTool(name, { ...config, description: `[${x.domain.name}] ${config.description ?? ''}` } as never, cb as never)) as McpServer['registerTool'],
  }

  server.registerTool(
    'get_domain',
    {
      title: 'Domain',
      _meta: oauthScope(),
      description: "The domain this key is for, its mailboxes (senders), its segments with how many subscribed contacts each has, the footer its broadcasts end with, and the key's scopes.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const boxes = await x.db.select({ address: mailbox.address, name: mailbox.name, isDefault: mailbox.isDefault }).from(mailbox).where(eq(mailbox.domainId, x.domain.id))
      return text({
        domain: x.domain.name,
        brand: x.domain.brand,
        scopes: x.key.scopes,
        emailSending: emailConfigured(x.env),
        mailboxes: boxes,
        segments: may('contacts') || may('broadcasts') ? await segmentsOf(x) : undefined,
        footer: may('broadcasts') ? footerView(x.domain) : undefined,
      })
    },
  )

  if (may('contacts')) {
    server.registerTool(
      'list_segments',
      { _meta: oauthScope('contacts'), title: 'Segments', description: 'Segments (lists) of the domain, with how many subscribed contacts each has.', annotations: { readOnlyHint: true } },
      async () => text(await segmentsOf(x)),
    )

    server.registerTool(
      'create_segment',
      {
        title: 'Create a segment',
        _meta: oauthScope('contacts'),
        description: 'Make an empty segment (list) to put contacts in later. add_contacts also makes the segments it is given, so this is only needed for one that starts empty. A segment that already exists is left as it is.',
        inputSchema: { name: z.string().trim().min(1).max(100).describe('Segment name, e.g. "newsletter"') },
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      async ({ name }) => {
        const [row] = await x.db.insert(segment).values({ domainId: x.domain.id, name }).onConflictDoNothing().returning({ id: segment.id })
        const seg = row ?? (await findSegment(x, name))!
        return text({ name, created: Boolean(row), subscribers: await subscriberCount(x.db, seg.id) })
      },
    )

    server.registerTool(
      'delete_segment',
      {
        title: 'Delete a segment',
        _meta: oauthScope('contacts'),
        description:
          'Delete a segment. Its contacts stay on file, subscribed or not as they were, and stay in their other segments; they are only no longer in this one. Drafts written for it lose their segment and need another before sending. Refused while a queued broadcast is waiting to go to it: cancel_broadcast first. Confirm with the user first: it cannot be undone.',
        inputSchema: { name: z.string().trim().min(1).describe('Segment name (see list_segments)') },
        annotations: { destructiveHint: true, idempotentHint: true },
      },
      async ({ name }) => {
        const seg = await findSegment(x, name)
        if (!seg) return unknownSegment(x, name)
        const uses = await x.db.select({ id: broadcast.id, status: broadcast.status }).from(broadcast).where(eq(broadcast.segmentId, seg.id))
        // A queued broadcast picks its recipients from the segment when it starts.
        const queued = uses.filter((b) => b.status === 'queued').map((b) => b.id)
        if (queued.length) return fail('segment_in_use', `Queued broadcast${queued.length > 1 ? 's' : ''} ${queued.join(', ')} will go to "${name}"; cancel_broadcast first, or leave the segment`)
        const members = await x.db.$count(contactSegment, eq(contactSegment.segmentId, seg.id))
        await x.db.delete(segment).where(eq(segment.id, seg.id))
        return text({ ok: true, deleted: name, contactsInIt: members, draftsWithoutSegment: uses.filter((b) => b.status === 'draft').map((b) => b.id) })
      },
    )

    server.registerTool(
      'add_contacts',
      {
        title: 'Add contacts',
        _meta: oauthScope('contacts'),
        description: `Add up to ${MAX_ADD} contacts at once and put them all in the given segments (missing segments are made). Only add people who agreed to receive email from this domain. Someone already on file gets the names given and the segments, but keeps their subscription: an unsubscribed contact stays unsubscribed. Invalid addresses are skipped and listed.`,
        inputSchema: {
          contacts: z
            .array(z.object({ email: z.string().describe('Email address'), firstName: z.string().trim().max(100).optional(), lastName: z.string().trim().max(100).optional() }))
            .min(1)
            .max(MAX_ADD),
          segments: z.array(z.string().trim().min(1).max(100)).max(20).default([]).describe('Segment names, e.g. ["newsletter"]'),
        },
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      async ({ contacts, segments }) => {
        const valid = []
        const invalid = []
        for (const p of contacts) {
          const email = p.email.trim().toLowerCase()
          if (isEmail(email)) valid.push({ ...p, email })
          else invalid.push(p.email)
        }
        const ids = valid.length ? await ensureSegments(x.db, x.domain.id, segments) : []
        const result = valid.length ? await importContacts(x.db, x.domain.id, valid, ids, { fillNames: true }) : { added: 0, existing: 0 }
        return text({ ...result, invalid, segments })
      },
    )

    server.registerTool(
      'remove_from_segment',
      {
        title: 'Remove from a segment',
        _meta: oauthScope('contacts'),
        description: `Take up to ${MAX_ADD} contacts out of one segment. They stay on file and in their other segments, and their subscription is unchanged: to stop all broadcasts to someone, use unsubscribe_contact. Addresses that are not in the segment are listed.`,
        inputSchema: {
          segment: z.string().trim().min(1).describe('Segment name (see list_segments)'),
          emails: z.array(emailArg).min(1).max(MAX_ADD),
        },
        annotations: { destructiveHint: true, idempotentHint: true },
      },
      async ({ segment: name, emails }) => {
        const seg = await findSegment(x, name)
        if (!seg) return unknownSegment(x, name)
        const unique = [...new Set(emails)]
        const removed: string[] = []
        for (let i = 0; i < unique.length; i += REMOVE_CHUNK) {
          const chunk = unique.slice(i, i + REMOVE_CHUNK)
          const ids = await x.db
            .select({ id: contact.id, email: contact.email })
            .from(contact)
            .where(and(eq(contact.domainId, x.domain.id), inArray(contact.email, chunk)))
          if (!ids.length) continue
          const gone = await x.db
            .delete(contactSegment)
            .where(and(eq(contactSegment.segmentId, seg.id), inArray(contactSegment.contactId, ids.map((r) => r.id))))
            .returning({ contactId: contactSegment.contactId })
          const goneIds = new Set(gone.map((r) => r.contactId))
          removed.push(...ids.filter((r) => goneIds.has(r.id)).map((r) => r.email))
        }
        const done = new Set(removed)
        return text({ segment: name, removed: removed.length, notInSegment: unique.filter((e) => !done.has(e)), subscribers: await subscriberCount(x.db, seg.id) })
      },
    )

    server.registerTool(
      'list_contacts',
      {
        title: 'List contacts',
        _meta: oauthScope('contacts'),
        description: 'Contacts of the domain, newest first, a page at a time: pass the returned `next` as `after` for the following page.',
        inputSchema: {
          segment: z.string().optional().describe('Only contacts in this segment'),
          status: z.enum(['all', 'subscribed', 'unsubscribed']).default('all'),
          search: z.string().trim().max(100).optional().describe('Part of the address or name'),
          after: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(200).default(50),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ segment: name, status, search, after, limit }) => {
        const where: (SQL | undefined)[] = [eq(contact.domainId, x.domain.id)]
        if (name) {
          const seg = await findSegment(x, name)
          if (!seg) return unknownSegment(x, name)
          where.push(sql`EXISTS (SELECT 1 FROM contact_segment cs WHERE cs.contact_id = ${contact.id} AND cs.segment_id = ${seg.id})`)
        }
        if (status !== 'all') where.push(eq(contact.unsubscribed, status === 'unsubscribed'))
        if (search) {
          const pattern = `%${search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`
          where.push(sql`(${like(contact.email, pattern)} ESCAPE '\\' OR ${like(contact.firstName, pattern)} ESCAPE '\\' OR ${like(contact.lastName, pattern)} ESCAPE '\\')`)
        }
        if (after) where.push(lt(contact.id, after))
        const rows = await x.db
          .select({ id: contact.id, email: contact.email, firstName: contact.firstName, lastName: contact.lastName, unsubscribed: contact.unsubscribed, createdAt: contact.createdAt })
          .from(contact)
          .where(and(...where))
          .orderBy(desc(contact.id))
          .limit(limit + 1)
        const page = rows.slice(0, limit)
        return text({ contacts: page, next: rows.length > limit ? page.at(-1)!.id : null })
      },
    )

    server.registerTool(
      'get_contact',
      { _meta: oauthScope('contacts'), title: 'Contact', description: 'One contact, with their segments.', inputSchema: { email: emailArg }, annotations: { readOnlyHint: true } },
      async ({ email }) => {
        const row = await x.db.query.contact.findFirst({ where: and(eq(contact.domainId, x.domain.id), eq(contact.email, email)) })
        if (!row) return fail('not_found', `${email} is not a contact of ${x.domain.name}`)
        const { token: _, domainId: __, ...view } = row
        return text({ ...view, segments: await segmentNamesOf(x.db, row.id) })
      },
    )

    server.registerTool(
      'unsubscribe_contact',
      {
        title: 'Unsubscribe contact',
        _meta: oauthScope('contacts'),
        description: 'Mark a contact unsubscribed: broadcasts skip them from now on. They stay on file, so adding them again does not resubscribe them.',
        inputSchema: { email: emailArg },
        annotations: { destructiveHint: true, idempotentHint: true },
      },
      async ({ email }) => {
        const rows = await x.db
          .update(contact)
          .set({ unsubscribed: true })
          .where(and(eq(contact.domainId, x.domain.id), eq(contact.email, email)))
          .returning({ id: contact.id })
        return rows.length ? text({ ok: true, email }) : fail('not_found', `${email} is not a contact of ${x.domain.name}`)
      },
    )

    server.registerTool(
      'delete_contact',
      {
        title: 'Delete contact',
        _meta: oauthScope('contacts'),
        description:
          'Forget a contact entirely: their record, segments and unsubscribe status go, and cannot be restored. For test entries and data deletion requests. For someone who no longer wants email, use unsubscribe_contact instead: once deleted, nothing stops them being added back.',
        inputSchema: { email: emailArg },
        annotations: { destructiveHint: true, idempotentHint: true },
      },
      async ({ email }) => {
        const rows = await x.db
          .delete(contact)
          .where(and(eq(contact.domainId, x.domain.id), eq(contact.email, email)))
          .returning({ id: contact.id })
        return rows.length ? text({ ok: true, deleted: email }) : fail('not_found', `${email} is not a contact of ${x.domain.name}`)
      },
    )
  }

  if (may('send')) {
    const list = z.union([z.string(), z.array(z.string())]).optional()
    server.registerTool(
      'send_email',
      {
        title: 'Send an email',
        _meta: oauthScope('send'),
        description:
          'Send one email now, from an address on the domain. All recipients (50 at most) get the same email and see each other in To and Cc. For a mailing to a list of contacts use a broadcast instead (create_broadcast).',
        inputSchema: {
          from: z.string().trim().max(320).optional().describe('"Name <a@domain>" or an address on the domain; the default mailbox when left out'),
          to: list.describe('Address or list of addresses'),
          cc: list,
          bcc: list,
          replyTo: z.string().trim().optional(),
          subject: z.string().trim().min(1).max(998),
          text: z.string().max(400_000).optional().describe('Plain-text body'),
          html: z.string().max(900_000).optional().describe('HTML body; with only html, a text part is made from it'),
        },
        annotations: { destructiveHint: false, openWorldHint: true },
      },
      async (m) => {
        const [to, cc, bcc] = [m.to, m.cc, m.bcc].map((v) => parseAddressList(v ?? ''))
        if (!to || !cc || !bcc) return fail('invalid_recipient', 'An address in to, cc or bcc is not valid')
        const count = to.length + cc.length + bcc.length
        if (!count) return fail('invalid_to', 'Give at least one recipient')
        if (count > 50) return fail('too_many_recipients', 'At most 50 recipients; use a broadcast for a list')
        if (m.replyTo && !isEmail(m.replyTo)) return fail('invalid_reply_to')
        if (!m.text?.trim() && !m.html?.trim()) return fail('invalid_message', 'Give text or html')
        const sent = await sendMail(x.env, x.db, {
          from: m.from,
          domainId: x.domain.id,
          anyAddress: true,
          to,
          cc,
          bcc,
          replyTo: m.replyTo,
          subject: m.subject,
          text: m.text?.trim() ? m.text : htmlToText(m.html ?? ''),
          html: m.html?.trim() ? m.html : undefined,
          source: `mcp:${x.key.name}`,
        })
        return sent.ok ? text({ id: sent.mailId, messageId: sent.messageId }) : fail(sent.error, sent.message)
      },
    )
  }

  if (may('drafts')) {
    server.registerTool(
      'list_drafts',
      {
        title: 'Drafts',
        _meta: oauthScope('drafts'),
        description:
          'Drafts of single emails, last changed first, whether written here or in the dashboard, with the start of each message; `isReply` for replies to received emails. Read one whole with get_draft. Drafts of broadcasts are in list_broadcasts.',
        inputSchema: {
          query: z.string().trim().max(200).optional().describe('Only those with this in a recipient, the subject or the message'),
          limit: z.number().int().min(1).max(200).default(50),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ query, limit }) => {
        const found = query ? or(...[draft.toText, draft.ccText, draft.subject, draft.message].map((col) => contains(col, query))) : undefined
        const rows = await listDrafts(x.db, and(eq(draft.domainId, x.domain.id), found), limit + 1)
        return text({ drafts: rows.slice(0, limit).map(({ domainId: _, replyTo, ...d }) => ({ ...d, isReply: replyTo !== null })), hasMore: rows.length > limit })
      },
    )

    server.registerTool(
      'get_draft',
      {
        title: 'One draft',
        _meta: oauthScope('drafts'),
        description:
          'One draft of a single email as it is now: its whole message, its files, and its version, which update_draft, send_draft and delete_draft need. `missingFiles` are files since deleted from the library: it cannot be sent until they are taken off with update_draft. `replyTo` is the received email it answers, if it is a reply: sending quotes that email under the message and threads with it.',
        inputSchema: { id: draftId },
        annotations: { readOnlyHint: true },
      },
      async ({ id }) => {
        const row = await findDraft(x, id)
        return row ? text(await draftView(x, row)) : refuse('draft_gone')
      },
    )

    server.registerTool(
      'create_draft',
      {
        title: 'Write a draft',
        _meta: oauthScope('drafts'),
        description:
          'Save a single email as a draft, complete or not, without sending it. It shows under Drafts in the dashboard, where it can be changed and sent too. Send it with send_draft. To send something right away use send_email, which needs no draft; for a mailing to a list of contacts use create_broadcast.',
        inputSchema: emailDraftFields,
        annotations: { destructiveHint: false },
      },
      async (a) => {
        const { set, error } = await draftSet(x, a)
        if (error) return error
        // The sender it would go out from, so that it shows.
        const fromAddr = set.fromAddr ?? (await resolveSender(x.db, { domainId: x.domain.id }))?.email ?? ''
        const [row] = await x.db
          .insert(draft)
          .values({ ...set, fromAddr, id: crypto.randomUUID(), domainId: x.domain.id, editor: `mcp:${x.key.name}` })
          .returning()
        return text(await draftView(x, row!))
      },
    )

    server.registerTool(
      'update_draft',
      {
        title: 'Change a draft',
        _meta: oauthScope('drafts'),
        description:
          'Change fields of a draft of a single email, whoever wrote it; the others stay as they are, and so do its files. A reply (`replyTo` in get_draft) goes to whoever wrote the email it answers: its to, cc and subject cannot change. Refused if it has changed since the version given (the user may be writing in it): read it again and change that.',
        inputSchema: {
          id: draftId,
          version: draftVersion,
          ...emailDraftFields,
          removeFiles: z.array(z.number().int().positive()).max(100).optional().describe('Ids of files to take off it, from `files` or `missingFiles` (they stay in the library)'),
        },
        annotations: { destructiveHint: false },
      },
      async ({ id, version, removeFiles, ...a }) => {
        const { set, error } = await draftSet(x, a)
        if (error) return error
        const row = await findDraft(x, id)
        if (!row) return refuse('draft_gone')
        // Only lands on the version given, so on these files if that is this row's.
        if (row.version !== version) return refuse('draft_changed')
        if ((a.to ?? a.cc ?? a.subject) !== undefined && (await findOriginal(x.db, row.replyToId, x.domain.id)))
          return fail('reply_is_fixed', 'It is a reply: its to, cc and subject follow from the email it answers. For someone else, write a new email.')
        const files = removeFiles?.length ? { files: row.files.filter((f) => !removeFiles.includes(f.fileId)) } : {}
        if (!Object.keys({ ...set, ...files }).length) return fail('nothing_to_update', 'Give at least one field to change')
        const saved = await updateDraft(x.db, { id, version, domainId: x.domain.id }, { ...set, ...files }, `mcp:${x.key.name}`)
        return saved.ok ? text(await draftView(x, saved.draft)) : refuse(saved.error)
      },
    )

    server.registerTool(
      'delete_draft',
      {
        title: 'Delete a draft',
        _meta: oauthScope('drafts'),
        description: 'Delete a draft of a single email for good, without sending it. Sending one removes it already. Refused if it has changed since the version given.',
        inputSchema: { id: draftId, version: draftVersion },
        annotations: { destructiveHint: true },
      },
      async ({ id, version }) => {
        const done = await deleteDraft(x.db, { id, version, domainId: x.domain.id })
        return done.ok ? text({ ok: true, deleted: id }) : refuse(done.error)
      },
    )
  }

  // It reads a draft and sends an email, so it takes both.
  if (may('drafts') && may('send')) {
    server.registerTool(
      'send_draft',
      {
        title: 'Send a draft',
        _meta: oauthScope('drafts', 'send'),
        description:
          'Send a draft of a single email now, as it is, whether it was written here or in the dashboard: to its recipients, from its sender, with its files. A reply quotes the email it answers and threads with it. It is then removed from the drafts and shows under Sent. Read it first (get_draft): it is only sent if it is still the version given, so what goes out is what you have seen. If it is refused, nothing was sent.',
        inputSchema: { id: draftId, version: draftVersion },
        annotations: { destructiveHint: false, openWorldHint: true },
      },
      async ({ id, version }) => {
        if (!emailConfigured(x.env)) return fail('email_not_configured', 'Email Sending is not set up on this deployment')
        const row = await findDraft(x, id)
        if (!row) return refuse('draft_gone')
        if (row.version !== version) return refuse('draft_changed')
        const original = await findOriginal(x.db, row.replyToId, x.domain.id)
        const head = original && replyHead(original)
        const ready = readyToSend(head ? { ...row, toText: head.to, ccText: '', subject: head.subject } : row, Boolean(head))
        if (!ready.ok) return fail(ready.error, `${ready.message}. ${ready.error === 'invalid_to' && head ? 'The email it answers has no address to reply to' : 'Change it with update_draft'}.`)
        const files = await prepareFiles(x.env, x.db, publicBase(x.env, x.origin), row.files)
        if (!files.ok) return fail(files.error, files.error === 'unknown_file' ? 'Some of its files are no longer in the library: see missingFiles in get_draft' : undefined)
        // Claims this version, so what was read above is what is sent.
        const seen = { id, version, domainId: x.domain.id }
        const source = `mcp:${x.key.name}`
        const sent = original
          ? await sendReply(x.env, x.db, original, { from: row.fromAddr || undefined, message: ready.message, format: row.format, files, source, draft: seen })
          : await sendAsDraft(x.db, seen, () =>
              sendMail(x.env, x.db, {
                from: row.fromAddr || undefined,
                domainId: x.domain.id,
                to: ready.to,
                cc: ready.cc,
                subject: ready.subject,
                ...composeBody({ message: { format: row.format, body: ready.message }, links: files.links }),
                files: files.files,
                embedImages: true,
                source,
              }),
            )
        if (sent.ok) return text({ id: sent.mailId, messageId: sent.messageId, to: ready.to, ...(ready.cc.length && { cc: ready.cc }) })
        return sent.status === 409 ? refuse(sent.error as Refusal) : fail(sent.error, sent.message)
      },
    )
  }

  if (may('broadcasts')) {
    server.registerTool(
      'update_domain_footer',
      {
        title: 'Change the broadcast footer',
        _meta: oauthScope('broadcasts'),
        description:
          'Set the line every broadcast of the domain ends with, before its Unsubscribe link: usually why the reader gets this email. One line of plain text. It applies to every broadcast sent from now on, including queued ones and one that is going out, so confirm the wording with the user first. An empty footer goes back to the default. To word the end of a single broadcast instead, put {{unsubscribe_url}} in its message.',
        inputSchema: {
          footer: z
            .string()
            .max(300)
            .transform((v) => v.replace(/\s+/g, ' ').trim())
            .describe('e.g. "You get this because you signed up at example.com." Empty for the default'),
        },
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      async ({ footer }) => {
        const [row] = await x.db.update(domain).set({ footer }).where(eq(domain.id, x.domain.id)).returning()
        return text({ ok: true, footer: footerView(row!) })
      },
    )

    server.registerTool(
      'list_broadcasts',
      { _meta: oauthScope('broadcasts'), title: 'Broadcasts', description: 'The domain’s latest 50 broadcasts, newest first, with their status and progress.', annotations: { readOnlyHint: true } },
      async () => {
        const rows = await x.db
          .select({ b: broadcast, segment: segment.name })
          .from(broadcast)
          .leftJoin(segment, eq(segment.id, broadcast.segmentId))
          .where(eq(broadcast.domainId, x.domain.id))
          .orderBy(desc(broadcast.id))
          .limit(50)
        return text(rows.map((r) => broadcastView(r.b, r.segment)))
      },
    )

    server.registerTool(
      'get_broadcast',
      {
        title: 'Broadcast',
        _meta: oauthScope('broadcasts'),
        description:
          'One broadcast: its message as written, status (draft, queued, sending, sent, canceled), how many it went to so far, and the first failures. `delivery` counts recipients by what became of their email (pending, sent, delivered, delivery_delayed, bounced, complained, failed, suppressed); "sent" means no delivery event yet, which is all there is when the domain\'s delivery events are not subscribed. `recipients` is how many subscribers its segment has now. Use list_broadcast_recipients for who.',
        inputSchema: { id: broadcastId },
        annotations: { readOnlyHint: true },
      },
      async ({ id }) => {
        const row = await findBroadcast(x, id)
        if (!row) return fail('not_found', `No broadcast ${id} on ${x.domain.name}`)
        const failures = await x.db
          .select({ email: broadcastRecipient.email, error: broadcastRecipient.error })
          .from(broadcastRecipient)
          .where(and(eq(broadcastRecipient.broadcastId, id), eq(broadcastRecipient.status, 'failed')))
          .limit(20)
        return text({
          ...broadcastView(row, await segmentName(x, row.segmentId)),
          message: row.message,
          recipients: row.segmentId ? await subscriberCount(x.db, row.segmentId) : 0,
          delivery: await deliveryCounts(x.db, id),
          failures,
        })
      },
    )

    server.registerTool(
      'list_broadcast_recipients',
      {
        title: 'Broadcast recipients',
        _meta: oauthScope('broadcasts'),
        description:
          'Who a broadcast went to and what became of each email, oldest first, a page at a time (pass the returned `next` as `after`). Filter by `state`, e.g. "bounced" to see who it did not reach. Empty until sending starts.',
        inputSchema: {
          id: broadcastId,
          state: z.enum(RECIPIENT_STATES).optional().describe('Only recipients in this state'),
          after: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(500).default(100),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ id, state, after, limit }) => {
        if (!(await findBroadcast(x, id))) return fail('not_found', `No broadcast ${id} on ${x.domain.name}`)
        return text(await listRecipients(x.db, id, { state, after, limit }))
      },
    )

    server.registerTool(
      'create_broadcast',
      {
        title: 'Create a broadcast draft',
        _meta: oauthScope('broadcasts'),
        description:
          'Write a broadcast to the subscribed contacts of a segment. It is saved as a draft and sends nothing; the answer says how many it would reach. Check it with send_test_broadcast, and send it with send_broadcast once the user has approved it.',
        inputSchema: { segment: z.string().trim().min(1).describe('Segment name (see list_segments)'), ...draftFields },
        annotations: { destructiveHint: false },
      },
      async ({ segment: name, from, ...b }) => {
        const seg = await findSegment(x, name)
        if (!seg) return unknownSegment(x, name)
        const sender = await resolveSender(x.db, { address: from, domainId: x.domain.id })
        if (!sender) return fail(from ? 'unknown_sender' : 'no_mailbox', from ? `${from} is not a mailbox of ${x.domain.name}` : `${x.domain.name} has no mailbox to send from`)
        const [row] = await x.db
          .insert(broadcast)
          .values({ ...b, name: b.name || b.subject, domainId: x.domain.id, segmentId: seg.id, fromAddr: sender.email, source: `mcp:${x.key.name}` })
          .returning()
        return text({ ...broadcastView(row!, seg.name), recipients: await subscriberCount(x.db, seg.id) })
      },
    )

    server.registerTool(
      'update_broadcast',
      {
        title: 'Change a broadcast draft',
        _meta: oauthScope('broadcasts'),
        description: 'Change fields of a draft; the others stay as they are. Only drafts can change (cancel_broadcast turns a queued one back into a draft).',
        inputSchema: {
          id: broadcastId,
          segment: z.string().trim().min(1).optional().describe('Segment name'),
          ...optionalFields(draftFields),
        },
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      async ({ id, segment: name, from, ...b }) => {
        const row = await findBroadcast(x, id)
        if (!row) return fail('not_found', `No broadcast ${id} on ${x.domain.name}`)
        if (row.status !== 'draft') return fail('not_a_draft', `Broadcast ${id} is ${row.status}`)
        const seg = name ? await findSegment(x, name) : undefined
        if (name && !seg) return unknownSegment(x, name)
        const sender = from ? await resolveSender(x.db, { address: from, domainId: x.domain.id }) : undefined
        if (from && !sender) return fail('unknown_sender', `${from} is not a mailbox of ${x.domain.name}`)
        const set = {
          ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)),
          ...(seg && { segmentId: seg.id }),
          ...(sender && { fromAddr: sender.email }),
          ...(b.subject && !b.name && row.name === row.subject && { name: b.subject }),
        }
        if (!Object.keys(set).length) return fail('nothing_to_update', 'Give at least one field to change')
        const [updated] = await x.db
          .update(broadcast)
          .set(set)
          .where(and(eq(broadcast.id, id), eq(broadcast.status, 'draft')))
          .returning()
        if (!updated) return fail('not_a_draft', `Broadcast ${id} is no longer a draft`)
        return text({
          ...broadcastView(updated, await segmentName(x, updated.segmentId)),
          recipients: updated.segmentId ? await subscriberCount(x.db, updated.segmentId) : 0,
        })
      },
    )

    server.registerTool(
      'send_test_broadcast',
      {
        title: 'Send a test of a broadcast',
        _meta: oauthScope('broadcasts'),
        description: 'Send one copy of a broadcast to a single address (default: its sender), with sample names in the placeholders and "[Test]" before the subject. Not counted as sent.',
        inputSchema: { id: broadcastId, to: z.string().trim().optional().describe('Where to send the test; the broadcast’s sender when left out') },
        annotations: { destructiveHint: false, openWorldHint: true },
      },
      async ({ id, to }) => {
        const row = await findBroadcast(x, id)
        if (!row) return fail('not_found', `No broadcast ${id} on ${x.domain.name}`)
        const sent = await sendTestBroadcast(x.env, x.db, row, { from: row.fromAddr || undefined, domainId: x.domain.id, to, source: `mcp:${x.key.name}`, publicUrl: x.env.PUBLIC_URL || x.origin })
        return sent.ok ? text({ ok: true, to: sent.to }) : fail(sent.error, 'message' in sent ? sent.message : undefined)
      },
    )

    server.registerTool(
      'send_broadcast',
      {
        title: 'Send a broadcast',
        _meta: oauthScope('broadcasts'),
        description:
          'Queue a draft to go out to every subscribed contact of its segment, now or at `scheduledAt`. This emails real people and cannot be undone once they have it: call it only after the user has approved this draft and its number of recipients. `expectedRecipients` must equal the current count (from create_broadcast or get_broadcast); if the segment changed, the call is refused with the new count. It goes out within a minute, a batch at a time; follow it with get_broadcast.',
        inputSchema: {
          id: broadcastId,
          expectedRecipients: z.number().int().positive().describe('How many subscribers the user approved sending to'),
          scheduledAt: z.iso.datetime({ offset: true }).optional().describe('ISO 8601 time to send at, e.g. 2026-12-01T09:00:00+08:00; now when left out'),
        },
        annotations: { destructiveHint: true, openWorldHint: true },
      },
      async ({ id, expectedRecipients, scheduledAt }) => {
        if (!emailConfigured(x.env)) return fail('email_not_configured', 'Email Sending is not set up on this deployment')
        const row = await findBroadcast(x, id)
        if (!row) return fail('not_found', `No broadcast ${id} on ${x.domain.name}`)
        const now = row.segmentId ? await subscriberCount(x.db, row.segmentId) : 0
        if (row.status === 'draft' && now && now !== expectedRecipients)
          return fail('recipients_changed', `The segment now has ${now} subscribed contacts, not ${expectedRecipients}. Confirm the new number with the user before sending.`)
        // As the cron compares it: UTC, with milliseconds.
        const at = scheduledAt ? new Date(scheduledAt).toISOString() : undefined
        const queued = await queueBroadcast(x.db, row, at, x.env.PUBLIC_URL || x.origin)
        if (queued.error) return fail(queued.error, queued.error === 'not_a_draft' ? `Broadcast ${id} is ${row.status}` : undefined)
        return text({ id, status: 'queued', recipients: queued.recipients, scheduledAt: at ?? null })
      },
    )

    server.registerTool(
      'cancel_broadcast',
      {
        title: 'Cancel a broadcast',
        _meta: oauthScope('broadcasts'),
        description: 'A queued broadcast goes back to being a draft. One that is going out stops: whoever has not received it yet never will.',
        inputSchema: { id: broadcastId },
        annotations: { destructiveHint: true },
      },
      async ({ id }) => {
        if (!(await findBroadcast(x, id))) return fail('not_found', `No broadcast ${id} on ${x.domain.name}`)
        const done = await cancelBroadcast(x.db, id)
        return done ? text({ id, status: done.status }) : fail('not_cancelable', `Broadcast ${id} is neither queued nor sending`)
      },
    )
  }
}

const segmentsOf = async (x: Ctx) =>
  x.db
    .select({
      name: segment.name,
      // "segment"."id" is spelled out: Drizzle would write it as a bare "id", which in here is the contact's.
      subscribers: sql<number>`(SELECT COUNT(*) FROM contact_segment cs JOIN contact c ON c.id = cs.contact_id WHERE cs.segment_id = "segment"."id" AND c.unsubscribed = 0)`,
    })
    .from(segment)
    .where(eq(segment.domainId, x.domain.id))
    .orderBy(asc(segment.name))

// The footer as broadcasts use it, and whether it is the domain's own wording.
const footerView = (d: Domain) => ({ text: footerText(d), custom: Boolean(d.footer) })

// last_used_at of a grant is written at most this often.
const TOUCH_MS = 60_000

// An API key (mr_…) or an OAuth access token (mro_…). Without either, the
// 401 says where to sign in (RFC 9728), which is how an OAuth client starts.
const mcpAuth = createMiddleware<AppEnv>(async (c, next) => {
  const { origin, pathname } = new URL(c.req.url)
  const named = mcpPathDomain(pathname) ?? undefined
  const header = c.req.header('Authorization') || ''
  const token = header.match(/^Bearer\s+(\S+)$/i)?.[1]
  const db = getDb(c.env.DB)
  let caller: Caller | null = null
  if (token && API_KEY.test(`Bearer ${token}`)) {
    const row = await findApiKey(c, db, token)
    if (row && named && row.domain.name !== named) {
      return c.json({ error: 'wrong_domain', message: `This key is for ${row.domain.name}: use ${origin}/mcp/${row.domain.name}` }, 403)
    }
    if (row) {
      c.set('domain', row.domain)
      caller = { name: row.key.name, scopes: row.key.scopes }
    }
  } else if (token) {
    const row = await verifyAccessToken(db, token)
    const own = row && (await db.query.domain.findFirst({ where: (d, { eq }) => eq(d.id, row.grant.domainId) }))
    // Signed in for another domain: sign in again, for this one.
    if (row && own && (!named || own.name === named)) {
      c.set('domain', own)
      caller = { name: row.clientName || 'oauth', scopes: row.grant.scopes }
      if (!row.grant.lastUsedAt || Date.now() - Date.parse(row.grant.lastUsedAt) > TOUCH_MS) {
        c.executionCtx.waitUntil(db.update(oauthGrant).set({ lastUsedAt: new Date().toISOString() }).where(eq(oauthGrant.id, row.grant.id)).then(() => {}))
      }
    }
  }
  if (!caller) {
    return c.json(
      { error: 'unauthorized', message: token ? 'Unknown, expired or revoked token' : 'Sign in with OAuth, or send an API key as Authorization: Bearer mr_…' },
      401,
      { 'WWW-Authenticate': wwwAuthenticate(origin, token ? 'invalid_token' : undefined, named) },
    )
  }
  c.set('db', db)
  c.set('caller', caller)
  return next()
})

// Without sessions there is no stream to open (GET) or end (DELETE).
const notAllowed = () => new Response(null, { status: 405, headers: { Allow: 'POST' } })

const serve = async (c: Context<AppEnv>) => {
  const server = new McpServer(
    { name: 'mailroom', title: `Mailroom · ${c.var.domain!.name}`, version: '0.1.0' },
    { instructions: instructions(c.var.domain!.name), jsonSchemaValidator: new CfWorkerJsonSchemaValidator() })
  register(server, { env: c.env, db: c.var.db, domain: c.var.domain!, key: c.var.caller, origin: new URL(c.req.url).origin })
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  return transport.handleRequest(c.req.raw)
}

// A domain's address that is not a domain name: nothing here.
const badDomain = createMiddleware<AppEnv>(async (c, next) =>
  mcpPathDomain(new URL(c.req.url).pathname) ? next() : c.json({ error: 'not_found', message: 'Use /mcp, or /mcp/<domain>' }, 404),
)

export const mcpRoutes = new Hono<AppEnv>()
  .get('/', notAllowed)
  .delete('/', notAllowed)
  .use('/:domain', badDomain)
  .get('/:domain', notAllowed)
  .delete('/:domain', notAllowed)
  .use(mcpAuth)
  .post('/', serve)
  .post('/:domain', serve)
