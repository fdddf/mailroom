// Typed client for /api/admin, inferred from the Hono routes in src/worker.
import { DetailedError, hc, parseResponse, type ClientResponse } from 'hono/client'
import type { AdminApi } from '../worker/app'
import { msg } from '../shared/i18n'
import { domainHeaders } from './domain'
import { t } from './i18n'

// Every request says which domain the dashboard is looking at.
export const api = hc<AdminApi>('/api/admin', { headers: domainHeaders })

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    public detail = '',
  ) {
    super(code)
  }
}

// Await a call; a failure becomes an ApiError carrying the server's error code.
export async function call<R extends ClientResponse<unknown>>(request: Promise<R>) {
  try {
    return await parseResponse(request)
  } catch (err) {
    if (err instanceof DetailedError) {
      const data = (err.detail as { data?: { error?: string; message?: string } } | undefined)?.data
      const status = Number(err.statusCode) || 0
      // A body without our { error } (e.g. a proxy error page) still shows its status.
      throw new ApiError(data?.error ?? 'request_failed', status, data?.message ?? (data?.error ? '' : `HTTP ${status}`))
    }
    throw new ApiError('network_error', 0)
  }
}

const MESSAGES: Record<string, string> = {
  network_error: msg('Network error. Please try again.'),
  request_failed: msg('The request failed.'),
  unauthorized: msg('Your session expired. Please sign in again.'),
  wrong_password: msg('Wrong password.'),
  email_not_configured: msg('Sending is not set up: add the send_email binding named EMAIL (wrangler.jsonc).'),
  unknown_sender: msg('That sender is not one of this domain’s mailboxes.'),
  no_mailbox: msg('This domain has no mailbox to send from yet (see Mailboxes).'),
  unknown_domain: msg('That address is not on one of your domains. Add the domain first.'),
  domain_required: msg('Pick a domain at the top first.'),
  domain_exists: msg('That domain is already here.'),
  invalid_domain: msg('That is not a domain name (e.g. example.com).'),
  unknown_segment: msg('That segment is not one of this domain’s.'),
  segment_exists: msg('This domain already has a segment with that name.'),
  invalid_origin: msg('Enter each website as its address, e.g. https://example.com (no path; http only for localhost).'),
  origin_required: msg('Add at least one website.'),
  invalid_site_key: msg('That does not look like a Turnstile site key.'),
  invalid_secret: msg('That does not look like a Turnstile secret key.'),
  turnstile_secret_rejected: msg('Cloudflare does not recognise that Turnstile secret key.'),
  scope_required: msg('Pick at least one permission.'),
  event_required: msg('Pick at least one event.'),
  too_many_webhooks: msg('A domain can have at most 10 webhooks.'),
  mailbox_exists: msg('That mailbox already exists.'),
  default_mailbox: msg('Make another mailbox of this domain the default first.'),
  admin_not_configured: msg('The dashboard is disabled: add the secret ADMIN_PASSWORD under this Worker\'s Settings → Variables and Secrets in the Cloudflare dashboard.'),
  send_failed: msg('The email could not be sent'),
  draft_gone: msg('This draft was sent or deleted elsewhere.'),
  draft_changed: msg('This draft was changed elsewhere.'),
  draft_sending: msg('This draft is being sent elsewhere right now.'),
  not_a_draft: msg('Only a draft can be changed or sent.'),
  broadcast_in_progress: msg('Stop the broadcast before deleting it.'),
  not_cancelable: msg('This broadcast is not waiting or sending.'),
  empty_segment: msg('Nobody in that segment is subscribed.'),
  ai_not_configured: msg('No AI provider is set up yet (see AI).'),
  key_unreadable: msg('The stored API key cannot be read (the admin password changed since). Enter the key again under AI.'),
  key_required: msg('Enter the API key.'),
  invalid_url: msg('The URL must start with https://'),
  instruction_required: msg('Say what you want written.'),
  ai_auth: msg('The AI provider rejected the API key'),
  ai_model: msg('The AI provider does not know that model'),
  ai_rate_limited: msg('The AI provider is rate limiting'),
  ai_refused: msg('The model declined'),
  ai_too_long: msg('The draft was cut off'),
  ai_empty: msg('The model returned nothing'),
  ai_bad_response: msg('The model answered in an unexpected format'),
  ai_unreachable: msg('The AI provider could not be reached'),
  ai_error: msg('The AI provider returned an error'),
  storage_not_configured: msg('Storage is not set up: add the R2 binding named BUCKET (wrangler.jsonc).'),
  unsupported_image: msg('Use a PNG, JPEG, GIF or WebP image.'),
  image_too_large: msg('That image is over 5 MB.'),
  empty_file: msg('That file is empty.'),
  too_many_contacts: msg('Import at most 5,000 contacts at a time.'),
  empty_reply: msg('Write something first.'),
  too_long: msg('That is too long.'),
  not_found: msg('This no longer exists.'),
  invalid_to: msg('Check the To address.'),
  invalid_cc: msg('Check the Cc address.'),
  invalid_subject: msg('Add a subject.'),
  invalid_message: msg('Add a message.'),
  invalid_email: msg('That email address is not valid.'),
  invalid_name: msg('Add a name.'),
  segment_required: msg('Choose a segment.'),
  attachment_unavailable: msg('The attachment is not available right now.'),
  file_too_large: msg('That file is too big to upload.'),
  attachments_too_large: msg('Too much to attach to one email: send some of the files as links.'),
  too_many_files: msg('One email can carry at most 20 files.'),
  unknown_file: msg('One of the files is no longer in the library.'),
  file_unavailable: msg('One of the files could not be read from storage.'),
  upload_incomplete: msg('The upload did not complete. Please try again.'),
  bad_part: msg('Part of the upload arrived damaged. Please try again.'),
  upload_canceled: msg('Upload canceled.'),
  unknown_signature: msg('That signature no longer exists.'),
}

export const errorText = (err: unknown) => {
  if (!(err instanceof ApiError)) return t(MESSAGES.network_error!)
  const known = MESSAGES[err.code]
  const base = known ? t(known) : t('Error: {code}', { code: err.code })
  return err.detail ? `${base} (${err.detail})` : base
}

// Upload an image for an HTML email; resolves to its public address.
export async function uploadImage(file: Blob) {
  let res: Response
  try {
    res = await fetch('/api/admin/media', { method: 'PUT', headers: { ...domainHeaders(), 'Content-Type': file.type }, body: file })
  } catch {
    throw new ApiError('network_error', 0)
  }
  const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
  if (!res.ok || !data.url) throw new ApiError(data.error ?? 'request_failed', res.status, data.error ? '' : `HTTP ${res.status}`)
  return data.url
}

// POST and read a server-sent-event answer, calling `on` for each event.
export async function stream(path: string, json: unknown, on: (event: string, data: unknown) => void, signal?: AbortSignal) {
  let res: Response
  try {
    res = await fetch(path, { method: 'POST', headers: { ...domainHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(json), signal })
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    throw new ApiError('network_error', 0)
  }
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new ApiError(data.error ?? 'request_failed', res.status, data.message ?? (data.error ? '' : `HTTP ${res.status}`))
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    // Events are separated by a blank line.
    const events = buffer.split('\n\n')
    buffer = events.pop() ?? ''
    for (const block of events) {
      let event = 'message'
      const data: string[] = []
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
      if (!data.length) continue
      try {
        on(event, JSON.parse(data.join('\n')))
      } catch {
        // Not ours to read.
      }
    }
  }
}

// ---- The file library: any size, uploaded in parts ---------------------------

export type LibraryFile = Awaited<ReturnType<typeof call<Awaited<ReturnType<typeof api.files.$get>>>>>['items'][number]

// One part, with upload progress (fetch has none), retried a couple of times.
function putPart(id: number, n: number, body: Blob, onProgress: (loaded: number) => void, signal: AbortSignal) {
  const once = () =>
    new Promise<{ partNumber: number; etag: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', `/api/admin/files/${id}/parts/${n}`)
      for (const [k, v] of Object.entries(domainHeaders())) xhr.setRequestHeader(k, v)
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.upload.onprogress = (e) => onProgress(e.loaded)
      xhr.onload = () => {
        let data: { partNumber?: number; etag?: string; error?: string } = {}
        try {
          data = JSON.parse(xhr.responseText)
        } catch {
          // Not ours (a proxy page): the status says enough.
        }
        if (xhr.status >= 200 && xhr.status < 300 && data.etag) resolve({ partNumber: data.partNumber ?? n, etag: data.etag })
        else reject(new ApiError(data.error ?? 'request_failed', xhr.status, data.error ? '' : `HTTP ${xhr.status}`))
      }
      xhr.onerror = () => reject(new ApiError('network_error', 0))
      xhr.onabort = () => reject(new ApiError('upload_canceled', 0))
      signal.addEventListener('abort', () => xhr.abort(), { once: true })
      xhr.send(body)
    })
  return (async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await once()
      } catch (err) {
        const retry = err instanceof ApiError && (err.status === 0 || err.status >= 500) && err.code !== 'upload_canceled'
        if (!retry || attempt >= 3 || signal.aborted) throw err
        onProgress(0)
        await new Promise((r) => setTimeout(r, 1000 * attempt))
      }
    }
  })()
}

// Upload a file into the library, a few parts at a time; `onProgress` gets
// the bytes sent so far. A failed or canceled upload is cleared away.
export async function uploadFile(file: File, onProgress: (sent: number) => void, outer: AbortSignal) {
  // One part failing stops the others.
  const stop = new AbortController()
  const signal = stop.signal
  outer.addEventListener('abort', () => stop.abort(), { once: true })
  const { id, partSize, parts } = await call(api.files.$post({ json: { name: file.name, type: file.type || 'application/octet-stream', size: file.size } }))
  const param = { id: String(id) }
  const sent = new Array<number>(parts).fill(0)
  const done: { partNumber: number; etag: string }[] = []
  let next = 1
  const lane = async () => {
    while (next <= parts && !signal.aborted) {
      const n = next++
      const blob = file.slice((n - 1) * partSize, Math.min(file.size, n * partSize))
      done.push(
        await putPart(id, n, blob, (loaded) => {
          sent[n - 1] = loaded
          onProgress(sent.reduce((a, b) => a + b, 0))
        }, signal),
      )
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(3, parts) }, lane))
    if (signal.aborted) throw new ApiError('upload_canceled', 0)
    return await call(api.files[':id'].complete.$post({ param, json: { parts: done } }))
  } catch (err) {
    stop.abort()
    await call(api.files[':id'].$delete({ param })).catch(() => {})
    throw outer.aborted ? new ApiError('upload_canceled', 0) : err
  }
}
