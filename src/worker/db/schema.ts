// D1 schema, the source of truth for Drizzle queries and for new migrations
// (`npm run db:generate` writes the SQL into migrations/, applied with
// `wrangler d1 migrations apply`).
//
// Everything except the AI providers belongs to a domain: its mailboxes, the
// mail sent and received at them, its contacts, segments and broadcasts, its
// API keys and webhooks. Templates can also be shared by every domain.

import { sql } from 'drizzle-orm'
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

// A domain of ours. Sending needs it onboarded to Cloudflare Email Sending;
// receiving needs its Email Routing pointed at this Worker (docs/domains.md).
export const domain = sqliteTable('domain', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // Bare and lowercase: example.com
  name: text('name').notNull().unique(),
  // Who the mail is from, in words: the unsubscribe page, the broadcast
  // footer and the writing assistant use it.
  brand: text('brand').notNull().default(''),
  // Mail to an address with no mailbox is kept (true) or refused (false).
  catchAll: integer('catch_all', { mode: 'boolean' }).notNull().default(true),
  // Under every broadcast, before the unsubscribe link; empty for the default.
  footer: text('footer').notNull().default(''),
  // What the writing assistant should know about who writes these emails.
  about: text('about').notNull().default(''),
  createdAt: text('created_at').notNull().default(now),
})

// A file on an email. `id` is its R2 key: mail/… for what arrived with
// received mail, files/… for a file from the library (table `file`) that
// went out with sent mail. `link` is set when it went out as a download link
// in the body rather than attached.
export type Attachment = { id: string; filename: string | null; size: number; content_type: string; link?: string }

export const BODY_FORMATS = ['text', 'html'] as const
export type BodyFormat = (typeof BODY_FORMATS)[number]

// Added under what is written when sending; each mailbox can have a default
// one. Without a domain, every domain can use it.
export const signature = sqliteTable(
  'signature',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id').references(() => domain.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    format: text('format', { enum: BODY_FORMATS }).notNull().default('text'),
    body: text('body').notNull().default(''),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [index('signature_domain').on(t.domainId)],
)

// Our own addresses: what mail can be sent from, and what the inbox groups by.
export const mailbox = sqliteTable(
  'mailbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    // Bare and lowercase, on its domain: hello@example.com
    address: text('address').notNull().unique(),
    // Display name in the From header.
    name: text('name').notNull().default(''),
    // Its domain's sender when nothing else is chosen.
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    // A verified Email Routing destination that also gets a copy of its mail.
    forwardTo: text('forward_to').notNull().default(''),
    // Picked when writing from it; none when empty.
    signatureId: integer('signature_id').references(() => signature.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('mailbox_domain').on(t.domainId)],
)

// The file library: anything uploaded to send, attached or as a download
// link. The bytes are in R2 at files/<token>, uploaded in parts (R2 multipart)
// so their size is not limited by what one request can carry; until the last
// part is in it is 'uploading', and the cron clears what was abandoned.
// Anyone with its address (/f/<token>/<name>) can download it.
export const file = sqliteTable(
  'file',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    // Without one, it is offered for every domain.
    domainId: integer('domain_id').references(() => domain.id, { onDelete: 'cascade' }),
    // Unguessable: the secret in its public address.
    token: text('token').notNull().unique(),
    name: text('name').notNull(),
    contentType: text('content_type').notNull().default('application/octet-stream'),
    size: integer('size').notNull(),
    status: text('status', { enum: ['uploading', 'ready'] }).notNull().default('uploading'),
    // R2's multipart upload, while uploading.
    uploadId: text('upload_id'),
    downloads: integer('downloads').notNull().default(0),
    lastDownloadAt: text('last_download_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('file_domain').on(t.domainId), index('file_status').on(t.status, t.createdAt)],
)

// Every email sent or received here.
export const mail = sqliteTable(
  'mail',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    direction: text('direction', { enum: ['in', 'out'] }).notNull(),
    // Unique per email: Email Sending's id for sent mail, a delivery key for
    // received mail, so a second delivery is ignored.
    key: text('key').unique(),
    // Which of our addresses sent or received it (bare, lowercase).
    mailbox: text('mailbox').notNull().default(''),
    // Sent mail: 'dashboard', or 'api:<key name>'.
    source: text('source').notNull().default(''),
    createdAt: text('created_at').notNull().default(now),
    fromAddr: text('from_addr').notNull().default(''),
    toAddrs: text('to_addrs', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    ccAddrs: text('cc_addrs', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    replyTo: text('reply_to').notNull().default(''),
    subject: text('subject').notNull().default(''),
    text: text('text'),
    html: text('html'),
    // RFC 5322 Message-ID, for threading replies.
    messageId: text('message_id').notNull().default(''),
    attachments: text('attachments', { mode: 'json' }).$type<Attachment[]>().notNull().default(sql`'[]'`),
    // Outgoing: the last delivery event (sent, delivered, bounced, …).
    status: text('status').notNull().default(''),
    // Incoming only: the whole message as received (.eml), in R2.
    rawKey: text('raw_key'),
    readAt: text('read_at'),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    index('mail_inbox').on(t.domainId, t.direction, t.archived, sql`${t.id} DESC`),
    index('mail_mailbox').on(t.mailbox, sql`${t.id} DESC`),
    check('mail_direction_check', sql`${t.direction} IN ('in', 'out')`),
  ],
)

// An email being written, in Compose or as a reply (saved as it is typed), or
// through /mcp:
// nothing in it has to be complete or valid yet. Either side can change and
// send a draft, whoever wrote it (lib/drafts.ts); sending it removes it.
export const draft = sqliteTable(
  'draft',
  {
    // Made up by the editor, so saving again after a lost answer changes the
    // same draft instead of adding another.
    id: text('id').primaryKey(),
    // Its sender's domain. Without one, it is listed for every domain.
    domainId: integer('domain_id').references(() => domain.id, { onDelete: 'cascade' }),
    // The mailbox it would be sent from.
    fromAddr: text('from_addr').notNull().default(''),
    // The email this is a reply to (lib/reply.ts). Once that is deleted, it is
    // a new email to the same person. Like the signature and files below, not
    // a foreign key.
    replyToId: integer('reply_to_id'),
    // As typed, unlike in `mail`: possibly half an address. A reply's are only
    // for show, and for when the email it answers is gone.
    toText: text('to_text').notNull().default(''),
    ccText: text('cc_text').notNull().default(''),
    subject: text('subject').notNull().default(''),
    message: text('message').notNull().default(''),
    format: text('format', { enum: BODY_FORMATS }).notNull().default('text'),
    // The signature picked; its text is already in the message. This and the
    // files are not foreign keys: deleting one must not get in the way of
    // saving a draft that is open with it.
    signatureId: integer('signature_id'),
    files: text('files', { mode: 'json' }).$type<{ fileId: number; link: boolean }[]>().notNull().default(sql`'[]'`),
    // One more with every save: what someone changes or sends must be what
    // they have seen.
    version: integer('version').notNull().default(1),
    // Who saved it last: an id that each opened Compose makes up, or
    // 'mcp:<app or key name>'.
    editor: text('editor').notNull().default(''),
    // Set while it is being sent, so that it is sent once.
    sendingAt: text('sending_at'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [index('draft_domain').on(t.domainId, t.updatedAt), index('draft_reply').on(t.replyToId)],
)
export type Draft = typeof draft.$inferSelect

// ---- Marketing: contacts, segments, broadcasts -------------------------------

// People who asked for a domain's emails. The same person on two domains is
// two contacts, each with their own subscription.
export const contact = sqliteTable(
  'contact',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    // Bare and lowercase.
    email: text('email').notNull(),
    firstName: text('first_name').notNull().default(''),
    lastName: text('last_name').notNull().default(''),
    // Set by the link in every broadcast, by a hard bounce or spam complaint,
    // through the API, or by hand; broadcasts skip them.
    unsubscribed: integer('unsubscribed', { mode: 'boolean' }).notNull().default(false),
    // The secret in their unsubscribe link.
    token: text('token').notNull().unique(),
    // When they last clicked the link in a confirmation email: the record of
    // their consent. Empty for contacts added any other way.
    confirmedAt: text('confirmed_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('contact_domain_email').on(t.domainId, t.email)],
)

export const segment = sqliteTable(
  'segment',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('segment_domain_name').on(t.domainId, t.name)],
)

export const contactSegment = sqliteTable(
  'contact_segment',
  {
    contactId: integer('contact_id')
      .notNull()
      .references(() => contact.id, { onDelete: 'cascade' }),
    segmentId: integer('segment_id')
      .notNull()
      .references(() => segment.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.segmentId] }), index('contact_segment_segment').on(t.segmentId)],
)

// A sign-up form on an outside website: what its submissions may look like,
// and which segment they join once confirmed.
export const subscribeForm = sqliteTable(
  'subscribe_form',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    // In the form's address, /subscribe/<public id>; not a secret.
    publicId: text('public_id').notNull().unique(),
    name: text('name').notNull(),
    // Without one (it was deleted) the form takes no submissions.
    segmentId: integer('segment_id').references(() => segment.id, { onDelete: 'set null' }),
    // The websites it may be on, e.g. https://example.com. Also the hostnames
    // accepted from Turnstile.
    allowedOrigins: text('allowed_origins', { mode: 'json' }).$type<string[]>().notNull(),
    turnstileSiteKey: text('turnstile_site_key').notNull(),
    // Encrypted with a key derived from ADMIN_PASSWORD (lib/crypto); never sent
    // to the dashboard.
    turnstileSecret: text('turnstile_secret').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    // Why the latest submission failed on our side, for the dashboard: visitors
    // cannot be told, and would not know what to do about it.
    lastError: text('last_error').notNull().default(''),
    lastErrorAt: text('last_error_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('subscribe_form_domain').on(t.domainId)],
)

// Someone who submitted a form and has not clicked the link in the
// confirmation email. They are kept apart from contacts, so nothing can write
// to an address nobody has confirmed. Confirming makes the contact and removes
// this row; the cron removes the ones that expire.
export const pendingSubscription = sqliteTable(
  'pending_subscription',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    formId: integer('form_id')
      .notNull()
      .references(() => subscribeForm.id, { onDelete: 'cascade' }),
    // Bare and lowercase.
    email: text('email').notNull(),
    firstName: text('first_name').notNull().default(''),
    lastName: text('last_name').notNull().default(''),
    // SHA-256 of the secret in the confirmation link, hex.
    tokenHash: text('token_hash').notNull().unique(),
    // Who submitted it, to limit submissions per address.
    ip: text('ip').notNull().default(''),
    lastSentAt: text('last_sent_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('pending_subscription_email').on(t.domainId, t.email),
    index('pending_subscription_form').on(t.formId),
    index('pending_subscription_ip').on(t.ip, t.lastSentAt),
    index('pending_subscription_expires').on(t.expiresAt),
  ],
)

// draft -> queued (waiting for its time, or for the next cron run) ->
// sending -> sent. A queued one can go back to draft; a sending one can be
// stopped (canceled).
export const BROADCAST_STATUSES = ['draft', 'queued', 'sending', 'sent', 'canceled'] as const
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number]

export const broadcast = sqliteTable(
  'broadcast',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    name: text('name').notNull().default(''),
    segmentId: integer('segment_id').references(() => segment.id, { onDelete: 'set null' }),
    // One of the domain's mailboxes; its default mailbox when empty.
    fromAddr: text('from_addr').notNull().default(''),
    subject: text('subject').notNull().default(''),
    previewText: text('preview_text').notNull().default(''),
    // As written: plain text (HTML is made from it when sending) or HTML,
    // per `format`. The unsubscribe footer is added when sending.
    message: text('message').notNull().default(''),
    format: text('format', { enum: BODY_FORMATS }).notNull().default('text'),
    status: text('status', { enum: BROADCAST_STATUSES }).notNull().default('draft'),
    scheduledAt: text('scheduled_at'),
    // The address the dashboard was on when it was queued. The cron that sends
    // it has no request to read one from, and unsubscribe links need it.
    publicUrl: text('public_url').notNull().default(''),
    sentAt: text('sent_at'),
    createdAt: text('created_at').notNull().default(now),
    // Who wrote it: 'dashboard', or 'mcp:<app or key name>'.
    source: text('source').notNull().default('dashboard'),
    // Filled in as it goes out.
    total: integer('total').notNull().default(0),
    sent: integer('sent').notNull().default(0),
    failed: integer('failed').notNull().default(0),
  },
  (t) => [index('broadcast_status').on(t.status), index('broadcast_domain').on(t.domainId)],
)

// Who a broadcast goes to, fixed when sending starts, so a run that stops
// (daily quota, a crash) picks up where it left off without sending twice.
export const broadcastRecipient = sqliteTable(
  'broadcast_recipient',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    broadcastId: integer('broadcast_id')
      .notNull()
      .references(() => broadcast.id, { onDelete: 'cascade' }),
    contactId: integer('contact_id').notNull(),
    email: text('email').notNull(),
    token: text('token').notNull(),
    // pending -> claimed (a run is sending it) -> sent | failed
    status: text('status', { enum: ['pending', 'claimed', 'sent', 'failed'] }).notNull().default('pending'),
    claimedAt: text('claimed_at'),
    error: text('error').notNull().default(''),
    // Email Sending's id for the email, which its delivery events carry.
    messageId: text('message_id').notNull().default(''),
    // What became of it after it was sent, from those events: delivered,
    // delivery_delayed, bounced, complained, failed or suppressed; empty
    // until one arrives (or when the domain's events are not subscribed).
    delivery: text('delivery').notNull().default(''),
    deliveryAt: text('delivery_at'),
  },
  (t) => [
    uniqueIndex('broadcast_recipient_unique').on(t.broadcastId, t.contactId),
    index('broadcast_recipient_status').on(t.broadcastId, t.status),
    index('broadcast_recipient_message').on(t.messageId),
  ],
)

// ---- Templates and AI -------------------------------------------------------

// Reusable emails: a starting point for Compose and Broadcasts. Without a
// domain, every domain can use it.
export const template = sqliteTable(
  'template',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id').references(() => domain.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    subject: text('subject').notNull().default(''),
    format: text('format', { enum: BODY_FORMATS }).notNull().default('html'),
    body: text('body').notNull().default(''),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [index('template_domain').on(t.domainId)],
)

// What the inbox keeps out. Mail from a blocked address or domain, or with a
// blocked word in its subject or body, is filed straight into Archived: read,
// without a notification, webhook or forward (lib/spam.ts). Without a
// domain, a rule applies to all of them.
export const BLOCK_KINDS = ['address', 'domain', 'keyword'] as const
export type BlockKind = (typeof BLOCK_KINDS)[number]

export const blockRule = sqliteTable(
  'block_rule',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id').references(() => domain.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: BLOCK_KINDS }).notNull(),
    // Lowercase: an address, a domain name, or a word or phrase.
    value: text('value').notNull(),
    // Emails it has caught.
    hits: integer('hits').notNull().default(0),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('block_rule_domain').on(t.domainId)],
)

// Where the writing assistant sends its requests. 'anthropic' is the Claude
// API; 'openai' is any service with an OpenAI-compatible /chat/completions.
export const AI_KINDS = ['anthropic', 'openai'] as const
export type AiKind = (typeof AI_KINDS)[number]

export const aiProvider = sqliteTable('ai_provider', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  kind: text('kind', { enum: AI_KINDS }).notNull(),
  // Empty means the service's own endpoint.
  baseUrl: text('base_url').notNull().default(''),
  model: text('model').notNull(),
  // Encrypted with a key derived from ADMIN_PASSWORD (lib/crypto); never sent
  // to the dashboard.
  apiKey: text('api_key').notNull().default(''),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull().default(now),
})

// ---- Integration: API keys and webhooks ---------------------------------------

// What an API key may do through /v1 and /mcp (docs/api.md, docs/mcp.md).
export const API_SCOPES = ['send', 'drafts', 'contacts', 'broadcasts'] as const
export type ApiScope = (typeof API_SCOPES)[number]

// A key for /v1, good for one domain. It is looked up by its hash; a copy
// encrypted with a key derived from ADMIN_PASSWORD (lib/crypto) lets the
// dashboard show it again.
export const apiKey = sqliteTable(
  'api_key',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // The start of the key, to tell keys apart: mr_ab12cd34
    prefix: text('prefix').notNull(),
    // SHA-256 of the whole key, hex.
    hash: text('hash').notNull().unique(),
    // The key, encrypted (encryptSecret). Empty for keys made before keys were
    // kept, or unreadable after ADMIN_PASSWORD changed: those cannot be shown.
    secret: text('secret').notNull().default(''),
    scopes: text('scopes', { mode: 'json' }).$type<ApiScope[]>().notNull(),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('api_key_domain').on(t.domainId)],
)

// What a webhook can be told about.
export const WEBHOOK_EVENTS = ['mail.received', 'mail.status'] as const
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]

// A URL that is POSTed a signed JSON event when something happens on a
// domain (docs/api.md#webhooks).
export const webhook = sqliteTable(
  'webhook',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    events: text('events', { mode: 'json' }).$type<WebhookEvent[]>().notNull(),
    // For the HMAC signature; readable, since every delivery needs it.
    secret: text('secret').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    // The last delivery, for the dashboard.
    lastAt: text('last_at'),
    lastStatus: integer('last_status'),
    lastError: text('last_error').notNull().default(''),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('webhook_domain').on(t.domainId)],
)

// ---- OAuth, for MCP clients that sign in (ChatGPT, claude.ai) -----------------
// Mailroom is its own authorization server (lib/oauth.ts): someone who knows
// the dashboard password approves an app for one domain and some scopes, and
// the app gets tokens for /mcp. docs/mcp.md.

// An app that asked to sign in: registered by itself (RFC 7591, `dcr`), or
// known by the URL of its metadata document, which is its client id (`cimd`).
export const oauthClient = sqliteTable('oauth_client', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // Random for a registered app; the metadata document's URL otherwise.
  clientId: text('client_id').notNull().unique(),
  kind: text('kind', { enum: ['dcr', 'cimd'] }).notNull(),
  name: text('name').notNull().default(''),
  redirectUris: text('redirect_uris', { mode: 'json' }).$type<string[]>().notNull(),
  // SHA-256 of its secret, for a registered app that asked for one; empty
  // for public clients, which prove themselves with PKCE alone.
  secretHash: text('secret_hash').notNull().default(''),
  // When a metadata document was last read.
  fetchedAt: text('fetched_at'),
  createdAt: text('created_at').notNull().default(now),
})

// One approval: this app may use /mcp for this domain with these scopes,
// until it is disconnected in the dashboard or its refresh token expires.
export const oauthGrant = sqliteTable(
  'oauth_grant',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    clientId: integer('client_id')
      .notNull()
      .references(() => oauthClient.id, { onDelete: 'cascade' }),
    domainId: integer('domain_id')
      .notNull()
      .references(() => domain.id, { onDelete: 'cascade' }),
    scopes: text('scopes', { mode: 'json' }).$type<ApiScope[]>().notNull(),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('oauth_grant_domain').on(t.domainId), index('oauth_grant_client').on(t.clientId)],
)

// Codes and tokens of a grant, by the SHA-256 of their value.
export const oauthToken = sqliteTable(
  'oauth_token',
  {
    hash: text('hash').primaryKey(),
    grantId: integer('grant_id')
      .notNull()
      .references(() => oauthGrant.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['code', 'access', 'refresh'] }).notNull(),
    expiresAt: text('expires_at').notNull(),
    // An authorization code's: where it was sent, and the PKCE challenge.
    redirectUri: text('redirect_uri').notNull().default(''),
    codeChallenge: text('code_challenge').notNull().default(''),
  },
  (t) => [index('oauth_token_grant').on(t.grantId), index('oauth_token_expires').on(t.expiresAt)],
)

export type Domain = typeof domain.$inferSelect
export type Mail = typeof mail.$inferSelect
export type Mailbox = typeof mailbox.$inferSelect
export type Contact = typeof contact.$inferSelect
export type Segment = typeof segment.$inferSelect
export type SubscribeForm = typeof subscribeForm.$inferSelect
export type Broadcast = typeof broadcast.$inferSelect
export type Template = typeof template.$inferSelect
export type Signature = typeof signature.$inferSelect
export type FileRow = typeof file.$inferSelect
export type AiProvider = typeof aiProvider.$inferSelect
export type ApiKey = typeof apiKey.$inferSelect
export type Webhook = typeof webhook.$inferSelect
export type OauthClient = typeof oauthClient.$inferSelect
