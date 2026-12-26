// Email rendering and picking a sender. Anything from a customer or an email is
// rendered as text by React; HTML bodies only ever go into a sandboxed iframe
// without allow-scripts, so nothing in them runs, with remote images blocked
// until asked for. allow-same-origin lets the dashboard measure the email; never
// add allow-scripts beside it, as the two together undo the sandbox.
import { Anchor, Badge, Box, Button, Group, Paper, Select, Stack, Text } from '@mantine/core'
import { IconLink, IconPaperclip } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'
import { fmtFull, type Session } from '../hooks'
import { DeliveryBadge } from './ui'
import classes from '../dashboard.module.css'
import { t } from '../i18n'

export type MailView = {
  id: number
  direction: 'in' | 'out'
  mailbox?: string
  createdAt: string
  fromAddr: string
  toAddrs: string[]
  ccAddrs: string[]
  subject: string
  text: string | null
  hasHtml: boolean
  attachments: { id: string; filename: string | null; size: number; link?: string }[]
  status: string
}

function fitFrame(el: HTMLIFrameElement) {
  const doc = el.contentDocument
  if (!doc?.body || !el.clientWidth) return
  // Collapsed while measuring: a document is never shorter than its frame, so
  // it could not shrink otherwise. Nothing is painted in between, but the
  // scroll position can be clamped, so it is put back.
  const scrolled: [Element, number][] = []
  for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollTop) scrolled.push([p, p.scrollTop])
  // Twice at most: the new height can add or remove the page's own scrollbar,
  // and with it change the width the email wraps at.
  for (let pass = 0; pass < 2; pass++) {
    const width = el.clientWidth
    el.style.width = `${el.offsetWidth}px`
    el.style.height = '0'
    const height = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight)
    // The frame's border, and the scrollbar of an email wider than the frame.
    const extra = el.offsetHeight - el.clientHeight + (doc.documentElement.scrollWidth > width ? 16 : 0)
    el.style.height = `${height + extra}px`
    el.style.width = ''
    if (el.clientWidth === width) break
  }
  // min-height: 100vh follows the frame, so the email outgrows any height given.
  const root = doc.documentElement
  const overflows = () => root.scrollHeight > el.clientHeight + 1
  if (overflows()) {
    for (const node of doc.querySelectorAll<HTMLElement>('body, body *')) {
      if (parseFloat(getComputedStyle(node).minHeight) >= el.clientHeight) node.style.setProperty('min-height', '0', 'important')
    }
  }
  // Whatever still does not fit can be scrolled to rather than cut off.
  root.style.setProperty('overflow-y', overflows() ? 'auto' : 'hidden', 'important')
  for (const [p, top] of scrolled) p.scrollTop = top
}

// srcdoc for HTML we have in hand (sent mail, broadcasts) or a URL served
// with its own sandbox CSP (received mail). As tall as the email, so the page
// scrolls and not the frame.
export function HtmlFrame({ src, html, remoteImages = false }: { src?: string; html?: string | null; remoteImages?: boolean }) {
  const csp = `default-src 'none'; img-src data: ${remoteImages ? 'https:' : ''}; style-src 'unsafe-inline'; font-src data:`
  const frame = useRef<HTMLIFrameElement>(null)

  // A new width wraps the email differently (and a hidden frame has none).
  useEffect(() => {
    const el = frame.current
    if (!el) return
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fitFrame(el)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const ready = () => {
    const el = frame.current
    const doc = el?.contentDocument
    if (!el || !doc?.body) return
    // Emails that size or scroll their own page would hide the real height.
    const set = (node: HTMLElement, styles: Record<string, string>) => {
      for (const [name, value] of Object.entries(styles)) node.style.setProperty(name, value, 'important')
    }
    set(doc.documentElement, { height: 'auto', 'max-height': 'none', 'overflow-x': 'auto', 'overflow-y': 'hidden' })
    set(doc.body, { height: 'auto', 'max-height': 'none', overflow: 'visible' })
    // Lazy images and <details> change the height later on.
    for (const event of ['load', 'error', 'toggle']) doc.addEventListener(event, () => fitFrame(el), true)
    fitFrame(el)
  }

  return (
    <iframe
      ref={frame}
      onLoad={ready}
      className={classes.frame}
      title={t('Email content')}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      src={src}
      srcDoc={
        src
          ? undefined
          : `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">${html ?? ''}`
      }
    />
  )
}

function ReceivedHtml({ id, inline }: { id: number; inline: boolean }) {
  const [shown, setShown] = useState(inline)
  const [images, setImages] = useState(false)
  if (!shown) {
    return (
      <Button variant="subtle" size="compact-sm" onClick={() => setShown(true)} w="fit-content">
        {t('Show HTML version')}
      </Button>
    )
  }
  return (
    <Stack gap={6}>
      <Group gap="sm">
        <Text size="xs" c="dimmed">
          {images ? t('HTML version (remote images loaded)') : t('HTML version (remote images blocked)')}
        </Text>
        {!images && (
          <Button variant="subtle" size="compact-xs" onClick={() => setImages(true)}>
            {t('Load remote images')}
          </Button>
        )}
      </Group>
      <HtmlFrame src={`/api/admin/mail/${id}/html${images ? '?images=1' : ''}`} />
    </Stack>
  )
}

export function MailCard({ mail, collapse = false }: { mail: MailView; collapse?: boolean }) {
  const long = collapse && (mail.text?.length ?? 0) > 600
  const [collapsed, setCollapsed] = useState(long)
  const out = mail.direction === 'out'
  const who = out
    ? `${mail.mailbox || t('Me')} → ${mail.toAddrs.join(', ')}${mail.ccAddrs.length ? ` (cc ${mail.ccAddrs.join(', ')})` : ''}`
    : `${mail.fromAddr} → ${mail.mailbox}`

  return (
    <Paper
      withBorder
      p="sm"
      style={{ borderLeft: `3px solid var(--mantine-color-${out ? 'brand-5' : 'teal-6'})` }}
      bg={out ? 'var(--mantine-primary-color-light)' : undefined}
    >
      <Group justify="space-between" gap="xs" mb={6} wrap="wrap">
        <Text size="xs" style={{ overflowWrap: 'anywhere' }}>
          <Text span fw={600} size="xs">
            {who}
          </Text>
          {mail.subject && <Text span c="dimmed" size="xs">{` · ${mail.subject}`}</Text>}
        </Text>
        <Group gap={6}>
          {out && <DeliveryBadge event={mail.status} />}
          <Text size="xs" c="dimmed">
            {fmtFull(mail.createdAt)}
          </Text>
        </Group>
      </Group>
      <Stack gap="xs">
        {mail.text && (
          <pre className={`${classes.body} ${collapsed ? classes.collapsed : ''}`} onClick={() => setCollapsed(false)} title={collapsed ? t('Click to expand') : undefined}>
            {mail.text}
          </pre>
        )}
        {!mail.text && !mail.hasHtml && (
          <Text size="sm" c="dimmed">
            {t('(no body)')}
          </Text>
        )}
        {mail.hasHtml && <ReceivedHtml id={mail.id} inline={!mail.text} />}
        {mail.attachments.length > 0 && (
          <Group gap="xs">
            {mail.attachments.map((a) => (
              <Badge
                key={a.id}
                component="a"
                href={`/api/admin/mail/${mail.id}/attachments/${encodeURIComponent(a.id)}`}
                target="_blank"
                rel="noopener"
                variant="default"
                // Sent as a download link rather than attached.
                leftSection={a.link ? <IconLink size={12} /> : <IconPaperclip size={12} />}
                title={a.link ? t('Sent as a link: {link}', { link: a.link }) : undefined}
                style={{ cursor: 'pointer', textTransform: 'none' }}
              >
                {a.filename || t('attachment')} ({formatSize(a.size)})
              </Badge>
            ))}
          </Group>
        )}
      </Stack>
    </Paper>
  )
}

// The body as a mail app shows it: the HTML version when there is one (remote
// images still blocked until asked for), else the text; with a switch between them.
export function MailBody({ mail }: { mail: MailView }) {
  const [html, setHtml] = useState(mail.hasHtml)
  const [images, setImages] = useState(false)
  return (
    <Stack gap="xs">
      {mail.hasHtml && (
        <Group gap="sm" justify="space-between">
          <Group gap={6}>
            {html && !images && (
              <>
                <Text size="xs" c="dimmed">
                  {t('Remote images are blocked.')}
                </Text>
                <Button variant="subtle" size="compact-xs" onClick={() => setImages(true)}>
                  {t('Load images')}
                </Button>
              </>
            )}
          </Group>
          {mail.text && (
            <Button variant="subtle" color="gray" size="compact-xs" onClick={() => setHtml(!html)}>
              {html ? t('Plain text') : t('HTML version')}
            </Button>
          )}
        </Group>
      )}
      {html ? (
        <HtmlFrame src={`/api/admin/mail/${mail.id}/html${images ? '?images=1' : ''}`} />
      ) : mail.text ? (
        <pre className={classes.body}>{mail.text}</pre>
      ) : (
        <Text size="sm" c="dimmed">
          {t('(no body)')}
        </Text>
      )}
      {mail.attachments.length > 0 && <AttachmentList mail={mail} />}
    </Stack>
  )
}

function AttachmentList({ mail }: { mail: MailView }) {
  return (
    <Group gap="xs">
      {mail.attachments.map((a) => (
        <Badge
          key={a.id}
          component="a"
          href={`/api/admin/mail/${mail.id}/attachments/${encodeURIComponent(a.id)}`}
          target="_blank"
          rel="noopener"
          variant="default"
          leftSection={a.link ? <IconLink size={12} /> : <IconPaperclip size={12} />}
          title={a.link ? t('Sent as a link: {link}', { link: a.link }) : undefined}
          style={{ cursor: 'pointer', textTransform: 'none' }}
        >
          {a.filename || t('attachment')} ({formatSize(a.size)})
        </Badge>
      ))}
    </Group>
  )
}

const formatSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

type Mailboxes = Session['mailboxes']
const senderLabel = (m: Mailboxes[number]) => (m.name ? `${m.name} <${m.address}>` : m.address)

// Which of our addresses to send from. `value` is a mailbox address.
export function FromSelect({
  mailboxes,
  value,
  onChange,
  label = t('From'),
  ...rest
}: {
  mailboxes: Mailboxes
  value: string
  onChange: (address: string) => void
  label?: string | null
  size?: 'xs' | 'sm'
  w?: number | string
}) {
  return (
    <Select
      label={label ?? undefined}
      aria-label={t('From')}
      data={mailboxes.map((m) => ({ value: m.address, label: senderLabel(m) }))}
      value={value || null}
      onChange={(v) => v && onChange(v)}
      allowDeselect={false}
      placeholder={t('Add a mailbox first')}
      {...rest}
    />
  )
}

// The sender to start with: `preferred` if it is one of ours, else the default.
export const initialSender = (mailboxes: Mailboxes, preferred?: string | null) =>
  mailboxes.find((m) => m.address === preferred)?.address ?? mailboxes.find((m) => m.isDefault)?.address ?? mailboxes[0]?.address ?? ''

export function NoEmailHint({ mailto }: { mailto?: string }) {
  return (
    <Box>
      <Text size="sm" c="dimmed" mb="xs">
        {t('Sending is not set up (no send_email binding named EMAIL). Reply from your mail app instead.')}
      </Text>
      {mailto && (
        <Anchor href={mailto} size="sm">
          {t('Reply in your mail app')} →
        </Anchor>
      )}
    </Box>
  )
}
