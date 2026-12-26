import { Alert, Button, Group, Paper, SimpleGrid, Stack, Text, TextInput } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { IconPencilPlus } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { api, call } from '../api'
import { removeDraft, useDraftSaving, type LoadedDraft } from '../drafts'
import { useAction, useScope } from '../hooks'
import { DraftConflict, DraftStatus, LoadDraft, MissingFiles } from '../components/drafts'
import { AiAssist, BodyEditor, TemplatePicker, type BodyFormat } from '../components/editor'
import { Attachments, SignatureSelect, attachmentsFit, toPicks, useSenderSignature, useSignatureInBody, type PickedFile } from '../components/files'
import { FromSelect, initialSender } from '../components/mail'
import { useTab, useTabTitle } from '../components/tabs'
import { PageHeader, confirm } from '../components/ui'
import { t } from '../i18n'

// /compose is a new email, prefilled with ?from=&to=&subject=; /compose/<id>
// is a saved draft. A new email moves to its draft's URL once it is first
// saved, and stays the same editor: `savedAs` is the URL to expect then. Any
// other change of URL is another email, in a fresh editor (a new `key`).
type Open = { key: number; url: string; draftId: string | null; savedAs: string | null }

export function ComposePage() {
  const { id = null } = useParams()
  const [params] = useSearchParams()
  const url = id ?? `?${params}`
  const [open, setOpen] = useState<Open>({ key: 0, url, draftId: id, savedAs: null })
  if (open.url !== url) setOpen(url === open.savedAs ? { ...open, url } : { key: open.key + 1, url, draftId: id, savedAs: null })
  const [sentId, setSentId] = useState<number | null>(null)

  // Used after requests, when the tabs may have changed.
  const tab = useTab()
  const latest = useRef({ tab, url })
  useEffect(() => {
    latest.current = { tab, url }
  })
  const moveTo = (path: string) => latest.current.tab?.replace(path)

  // This email is done with (sent or deleted): start another from the same sender.
  const startOver = (from: string) => {
    if (latest.current.tab?.solo) return latest.current.tab.close()
    const next = `?${new URLSearchParams(from ? { from } : {})}`
    if (next === latest.current.url) setOpen((o) => ({ key: o.key + 1, url: next, draftId: null, savedAs: null }))
    else moveTo(next === '?' ? '/compose' : `/compose${next}`)
  }
  const editor = {
    onFirstSave: (draftId: string) => {
      setOpen((o) => ({ ...o, savedAs: draftId }))
      moveTo(`/compose/${draftId}`)
    },
    onSent: (mailId: number | null, from: string) => {
      setSentId(mailId)
      startOver(from)
    },
    onDone: startOver,
    // Load the draft again, in a fresh editor.
    onReload: (draftId: string) => setOpen((o) => ({ ...o, key: o.key + 1, draftId })),
    // What was written here is now draft `copyId`, and `draftId` is as it was
    // left elsewhere. A tab of its own stays with its draft.
    onCopied: (copyId: string, draftId: string) => {
      const path = `/compose/${copyId}`
      if (!latest.current.tab?.solo) return moveTo(path)
      setOpen((o) => ({ ...o, key: o.key + 1, draftId }))
      latest.current.tab.openSolo(path)
    },
  }

  return (
    <Stack maw={820}>
      <PageHeader title={t('Compose')}>
        {id && (
          <Button component={Link} to="/compose" variant="default" leftSection={<IconPencilPlus size={16} />}>
            {t('New email')}
          </Button>
        )}
      </PageHeader>
      {sentId && (
        <Alert color="teal" withCloseButton onClose={() => setSentId(null)}>
          {t('Email sent.')}{' '}
          <Text component={Link} to={`/sent/${sentId}`} c="brand" size="sm">
            {t('View in Sent →')}
          </Text>
        </Alert>
      )}
      {open.draftId ? <SavedDraft key={open.key} id={open.draftId} {...editor} /> : <Editor key={open.key} {...editor} />}
    </Stack>
  )
}

type EditorProps = {
  onFirstSave: (draftId: string) => void
  onSent: (mailId: number | null, from: string) => void
  onDone: (from: string) => void
  onReload: (draftId: string) => void
  onCopied: (copyId: string, draftId: string) => void
}

function SavedDraft({ id, ...props }: EditorProps & { id: string }) {
  return (
    <LoadDraft id={id}>
      {(draft) =>
        draft.replyTo === null ? (
          <Editor draft={draft} {...props} />
        ) : (
          <Paper withBorder p="lg">
            <Text size="sm">
              {t('This draft is a reply.')}{' '}
              <Text component={Link} to={`/mail/${draft.replyTo}?draft=${id}`} c="brand" size="sm">
                {t('Open it with the email it answers →')}
              </Text>
            </Text>
          </Paper>
        )
      }
    </LoadDraft>
  )
}

// An email to anyone, from any mailbox of the picked domain (of any domain
// when all are shown), saved as a draft as it is written.
function Editor({ draft, onFirstSave, onSent, onDone, onReload, onCopied }: EditorProps & { draft?: LoadedDraft }) {
  const [params] = useSearchParams()
  const { session, mailboxes: inScope } = useScope()
  const [id] = useState(() => draft?.id ?? crypto.randomUUID())
  const [prefill] = useState({ to: params.get('to') ?? '', subject: params.get('subject') ?? '', from: params.get('from') })
  const [form, setForm] = useState({
    to: draft?.to ?? prefill.to,
    cc: draft?.cc ?? '',
    subject: draft?.subject ?? prefill.subject,
    message: draft?.message ?? '',
  })
  const [format, setFormat] = useState<BodyFormat>(draft?.format ?? 'text')
  const [from, setFrom] = useState(draft?.from ?? '')
  const [files, setFiles] = useState<PickedFile[]>(draft?.files ?? [])

  // Once saved, it keeps its sender while another domain is picked.
  const [keepsSender, setKeepsSender] = useState(Boolean(draft))
  const own = keepsSender && !inScope.some((m) => m.address === from) ? session?.mailboxes.find((m) => m.address === from) : undefined
  const mailboxes = own ? [own, ...inScope] : inScope
  // The session arrives after the first render, and the domain can change.
  useEffect(() => {
    if (mailboxes.length && !mailboxes.some((m) => m.address === from)) setFrom(initialSender(mailboxes, prefill.from))
  }, [from, mailboxes, prefill])
  const [signatureId, setSignatureId] = useSenderSignature(mailboxes, from, draft)
  const sigBody = useSignatureInBody(
    signatureId,
    { body: form.message, format },
    (m) => {
      setFormat(m.format)
      setForm((f) => ({ ...f, message: m.body }))
    },
    draft && draft.signatureId,
  )
  const fits = attachmentsFit(files, session?.attachLimit ?? Infinity)
  const set = (key: keyof typeof form) => (value: string | number) => setForm((f) => ({ ...f, [key]: String(value) }))
  useTabTitle(form.subject.trim() || t('(no subject)'))

  const written = form.to !== prefill.to || form.subject !== prefill.subject || Boolean(form.cc) || files.length > 0 || !sigBody.isBlank(form.message)
  const saving = useDraftSaving(
    id,
    { ...form, from, format, signatureId, files: toPicks(files) },
    {
      loaded: draft ?? null,
      worthSaving: written,
      onFirstSave: () => {
        setKeepsSender(true)
        onFirstSave(id)
      },
      onClose: () => onDone(from),
      onNewer: () => {
        notifications.show({ message: t('This draft was changed elsewhere. This is the latest version.') })
        onReload(id)
      },
    },
  )

  const send = useAction(
    () =>
      call(
        api.mail.send.$post({
          json: { from: from || undefined, to: form.to, cc: form.cc, subject: form.subject, message: form.message, format, attachments: toPicks(files), draft: saving.seen() },
        }),
      ),
    { invalidate: [['sent-list'], ['stats'], ['drafts']], success: t('Sent') },
  )
  const { sending } = saving
  const submit = async () => {
    if (!fits) return
    const result = await saving.sendWith(() => send.mutateAsync(undefined))
    if (result) onSent(result.mailId, from)
  }

  const remove = useAction(() => removeDraft(id), { invalidate: [['drafts']], success: t('Draft deleted') })
  const discard = async () => {
    if (await confirm(t('Discard this draft?'), t('What you wrote is deleted for good.'), { danger: true, label: t('Discard') })) remove.mutate(undefined)
  }

  return (
    <>
      <DraftConflict saving={saving} onCopied={(copyId) => onCopied(copyId, id)} onReload={() => onReload(id)} onGone={() => onDone(from)} />
      {session && !session.canEmail && (
        <Alert color="yellow">{t('Sending is not set up: add the send_email binding named EMAIL (wrangler.jsonc).')}</Alert>
      )}
      <MissingFiles count={draft?.missingFiles ?? 0} />
      <Paper withBorder p="lg" component="form" onSubmit={(e) => (e.preventDefault(), submit())}>
        <Stack>
          <FromSelect mailboxes={mailboxes} value={from} onChange={setFrom} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label={t('To')} placeholder={t('Separate addresses with commas')} value={form.to} onChange={(e) => set('to')(e.currentTarget.value)} required />
            <TextInput label={<>Cc <Text span size="sm" c="dimmed" fw={400}>{t('(optional)')}</Text></>} placeholder={t('Separate addresses with commas')} value={form.cc} onChange={(e) => set('cc')(e.currentTarget.value)} />
          </SimpleGrid>
          <TextInput label={t('Subject')} value={form.subject} onChange={(e) => set('subject')(e.currentTarget.value)} maxLength={300} required />
          <BodyEditor
            format={format}
            onFormat={setFormat}
            value={form.message}
            onChange={set('message')}
            onSubmit={submit}
            tools={
              <>
                <TemplatePicker
                  onApply={(t) => {
                    const m = sigBody.place({ body: t.body, format: t.format })
                    setFormat(m.format)
                    setForm((f) => ({ ...f, subject: t.subject || f.subject, message: m.body }))
                  }}
                />
                <SignatureSelect value={signatureId} onChange={setSignatureId} />
                <AiAssist
                  purpose="email"
                  format={format}
                  current={{ subject: form.subject, body: form.message }}
                  onApply={(d) => setForm((f) => ({ ...f, subject: d.subject || f.subject, message: sigBody.place({ body: d.body, format }).body }))}
                />
              </>
            }
          />
          <Attachments value={files} onChange={setFiles} />
          <Group>
            <Button type="submit" loading={sending} disabled={!session?.canEmail || sigBody.isBlank(form.message) || !fits || saving.conflict !== null}>
              {t('Send')}
            </Button>
            <Button variant="default" onClick={saving.saveNow} loading={saving.saving && !sending} disabled={!saving.dirty || sending || saving.conflict !== null}>
              {t('Save draft')}
            </Button>
            <DraftStatus saving={saving} />
            {(saving.saved || written) && !saving.conflict && (
              <Button variant="subtle" color="red" ml="auto" onClick={discard} loading={remove.isPending} disabled={sending}>
                {t('Discard')}
              </Button>
            )}
          </Group>
        </Stack>
      </Paper>
    </>
  )
}
