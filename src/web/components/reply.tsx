// Answering an email under it, saved as a draft as it is written. An email
// can have several drafts of a reply (an assistant's, or one kept apart after
// a conflict): one is open at a time.
import { Box, Button, CloseButton, Group, Select, Stack, Text } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api, call } from '../api'
import { removeDraft, useDraftSaving, type LoadedDraft } from '../drafts'
import { fmt, useAction, useScope, type Session } from '../hooks'
import { DraftConflict, DraftStatus, LoadDraft, MissingFiles } from './drafts'
import { AiAssist, BodyEditor, type BodyFormat } from './editor'
import { Attachments, SignatureSelect, attachmentsFit, toPicks, useSenderSignature, useSignatureInBody, type PickedFile } from './files'
import { FromSelect, initialSender } from './mail'
import { confirm } from './ui'
import classes from '../dashboard.module.css'
import { t } from '../i18n'

type Answered = { id: number; mailbox: string; fromAddr: string; replyTo: string; subject: string; text: string | null }

type Props = {
  mail: Answered
  // The mailboxes it can be sent from: those of the domain the email came to.
  senders: Session['mailboxes']
  // A reply was asked for; a saved draft shows either way.
  replying: boolean
  // That is over: closed, sent or discarded.
  onClose: () => void
  onSent: (archive: boolean) => void
  // The draft to show, when there are several.
  wanted: string | null
}

// What is open: draft `draftId` as loaded, or a new reply (null), in a fresh
// editor for each `key`. `id` is the draft it is saved as, if it is.
type Open = { key: number; draftId: string | null; id: string | null; showing: boolean; wanted: string | null }

export function Replies({ replying, onClose, onSent, wanted, ...props }: Props) {
  const mailId = props.mail.id
  const drafts = useQuery({
    queryKey: ['drafts', 'reply', mailId],
    queryFn: () => call(api.drafts.$get({ query: { replyTo: String(mailId) } })),
    // Looked up each time the email is opened: a reply may just have been
    // started on another device.
    staleTime: 0,
  })
  // Sent or deleted from here, which the list may not know yet.
  const [finished, setFinished] = useState<string[]>([])
  const items = (drafts.data?.items ?? []).filter((d) => !finished.includes(d.id))
  const [open, setOpen] = useState<Open>({ key: 0, draftId: wanted, id: wanted, showing: wanted !== null, wanted })
  const show = (draftId: string | null) => setOpen((o) => ({ ...o, key: o.key + 1, draftId, id: draftId, showing: true }))

  if (wanted !== open.wanted) {
    setOpen({ ...open, wanted, ...(wanted && wanted !== open.id && { key: open.key + 1, draftId: wanted, id: wanted, showing: true }) })
  } else if (!open.showing && !drafts.isPending) {
    // Not before the saved ones are known, or R would start another.
    if (items.length) show(items[0]!.id)
    else if (replying) show(null)
  }

  const finish = (id: string) => {
    setFinished((f) => [...f, id])
    setOpen((o) => ({ ...o, showing: false }))
    onClose()
  }

  // Asked for: bring it into view.
  const box = useRef<HTMLDivElement>(null)
  const asked = replying || (wanted !== null && wanted === open.id)
  useEffect(() => {
    if (open.showing && asked) box.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [open.showing, open.key, asked])

  if (!open.showing) return null
  const editor = {
    ...props,
    onFirstSave: (id: string) => setOpen((o) => ({ ...o, id })),
    onCancel: () => {
      setOpen((o) => ({ ...o, showing: false }))
      onClose()
    },
    onDone: finish,
    onShow: show,
    onSent: (id: string, archive: boolean) => {
      finish(id)
      onSent(archive)
    },
  }
  const { draftId } = open
  return (
    <div ref={box} className={classes.readBody} style={{ borderTop: '1px solid var(--mantine-color-default-border)', paddingTop: 16 }}>
      <Stack gap="xs">
        {items.some((d) => d.id !== open.id) && (
          <Select
            size="xs"
            label={t('Drafts of a reply to this email')}
            placeholder={t('Unsaved reply')}
            data={items.map((d) => ({ value: d.id, label: [fmt(d.updatedAt), d.editedBy ? t('edited by {name}', { name: d.editedBy }) : '', d.snippet.slice(0, 60)].filter(Boolean).join(' · ') }))}
            value={items.some((d) => d.id === open.id) ? open.id : null}
            onChange={(id) => id && id !== open.id && show(id)}
            allowDeselect={false}
          />
        )}
        {draftId ? (
          <LoadDraft key={open.key} id={draftId} onMissing={() => finish(draftId)}>
            {/* A link can name any draft: only replies to this email belong here. */}
            {(draft) => (draft.replyTo === mailId ? <ReplyEditor draft={draft} {...editor} /> : <Text size="sm">{t('This draft is not a reply to this email. Open it from Drafts.')}</Text>)}
          </LoadDraft>
        ) : (
          <ReplyEditor key={open.key} {...editor} />
        )}
      </Stack>
    </div>
  )
}

function ReplyEditor({
  mail,
  senders,
  draft,
  onFirstSave,
  onCancel,
  onDone,
  onShow,
  onSent,
}: Pick<Props, 'mail' | 'senders'> & {
  draft?: LoadedDraft
  onFirstSave: (id: string) => void
  onCancel: () => void
  onDone: (id: string) => void
  onShow: (draftId: string) => void
  onSent: (id: string, archive: boolean) => void
}) {
  const { session } = useScope()
  const [id] = useState(() => draft?.id ?? crypto.randomUUID())
  const [text, setText] = useState(draft?.message ?? '')
  const [format, setFormat] = useState<BodyFormat>(draft?.format ?? 'text')
  const [from, setFrom] = useState(() => initialSender(senders, draft?.from || mail.mailbox))
  const [files, setFiles] = useState<PickedFile[]>(draft?.files ?? [])
  const [signatureId, setSignatureId] = useSenderSignature(senders, from, draft)
  const sigBody = useSignatureInBody(
    signatureId,
    { body: text, format },
    (m) => {
      setFormat(m.format)
      setText(m.body)
    },
    draft && draft.signatureId,
  )
  const fits = attachmentsFit(files, session?.attachLimit ?? Infinity)
  const blank = sigBody.isBlank(text)
  const written = !blank || files.length > 0

  const address = mail.replyTo || mail.fromAddr
  const saving = useDraftSaving(
    id,
    {
      replyTo: mail.id,
      // Where it goes is up to the server, which goes by the email itself:
      // these are for the list of drafts, and for when that email is deleted.
      to: address,
      cc: '',
      subject: (/^re:/i.test(mail.subject) ? mail.subject : `Re: ${mail.subject}`.trim()).slice(0, 2000),
      message: text,
      from,
      format,
      signatureId,
      files: toPicks(files),
    },
    {
      loaded: draft ?? null,
      worthSaving: written,
      onFirstSave: () => onFirstSave(id),
      onClose: () => onDone(id),
      onNewer: () => {
        notifications.show({ message: t('This draft was changed elsewhere. This is the latest version.') })
        onShow(id)
      },
    },
  )

  const send = useAction(
    (archive: boolean) =>
      call(
        api.mail[':id'].reply.$post({
          param: { id: String(mail.id) },
          json: { message: text, format, from: from || undefined, attachments: toPicks(files), archive, draft: saving.seen() },
        }),
      ),
    { invalidate: [['mail', mail.id], ['mail-list'], ['sent-list'], ['stats'], ['drafts']], success: t('Reply sent') },
  )
  const canSend = Boolean(session?.canEmail) && !blank && fits && !saving.conflict
  const submit = async (archive: boolean) => {
    if (canSend && (await saving.sendWith(() => send.mutateAsync(archive)))) onSent(id, archive)
  }

  const remove = useAction(() => removeDraft(id), { invalidate: [['drafts']], success: t('Draft deleted') })
  const discard = async () => {
    if (await confirm('Discard this reply?', 'What you wrote is deleted for good.', { danger: true, label: t('Discard') })) remove.mutate(undefined)
  }

  return (
    <Stack gap="xs">
      <Group justify="space-between" gap="xs">
        <Text fw={600} size="sm">
          {t('Reply to {address}', { address })}
        </Text>
        <Group gap="xs">
          {senders.length > 1 ? (
            <Group gap={6}>
              <Text size="xs" c="dimmed">
                {t('From')}
              </Text>
              <FromSelect mailboxes={senders} value={from} onChange={setFrom} label={null} size="xs" w={260} />
            </Group>
          ) : (
            from && (
              <Text size="xs" c="dimmed">
                {t('From {address}', { address: from })}
              </Text>
            )
          )}
          {/* Once there is something to lose, it is kept or discarded. */}
          {!saving.saved && !written && <CloseButton aria-label={t('Close reply')} onClick={onCancel} />}
        </Group>
      </Group>
      <DraftConflict saving={saving} onCopied={onShow} onReload={() => onShow(id)} onGone={() => onDone(id)} />
      <MissingFiles count={draft?.missingFiles ?? 0} />
      <BodyEditor
        label={t('Message')}
        format={format}
        onFormat={setFormat}
        value={text}
        onChange={setText}
        minRows={5}
        placeholder={t('Quotes their email and threads in their mail app.')}
        onSubmit={() => submit(false)}
        tools={<SignatureSelect value={signatureId} onChange={setSignatureId} />}
      />
      <Attachments value={files} onChange={setFiles} compact />
      <Group gap="xs">
        <Button loading={saving.sending && send.variables !== true} disabled={!canSend || saving.sending} onClick={() => submit(false)}>
          {t('Send reply')}
        </Button>
        <Button variant="default" loading={saving.sending && send.variables === true} disabled={!canSend || saving.sending} onClick={() => submit(true)}>
          {t('Send and archive')}
        </Button>
        <DraftStatus saving={saving} />
        <Group gap="xs" ml="auto">
          {(saving.saved || written) && !saving.conflict && (
            <Button variant="subtle" color="red" onClick={discard} loading={remove.isPending} disabled={saving.sending}>
              {t('Discard')}
            </Button>
          )}
          <Box>
            <AiAssist
              purpose="reply"
              format={format}
              size="sm"
              current={{ body: text }}
              context={`From: ${mail.fromAddr}\nSubject: ${mail.subject}\n\n${mail.text ?? ''}`}
              onApply={(d) => setText(sigBody.place({ body: d.body, format }).body)}
            />
          </Box>
        </Group>
      </Group>
    </Stack>
  )
}
