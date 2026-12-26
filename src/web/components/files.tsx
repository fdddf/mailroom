// The file library (pages/Files.tsx) and what Compose and replies use from
// it: picking files to send attached or as download links, and a signature.
import {
  ActionIcon,
  Box,
  Button,
  Checkbox,
  CloseButton,
  CopyButton,
  Group,
  Modal,
  Paper,
  Progress,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { IconCheck, IconCopy, IconDownload, IconFile, IconPaperclip, IconPencil, IconSearch, IconTrash, IconUpload } from '@tabler/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ApiError, api, call, errorText, uploadFile, type LibraryFile } from '../api'
import { fmt, useAction, useDomainName, useScope } from '../hooks'
import { confirm } from './ui'
import classes from '../dashboard.module.css'
import { t, tp } from '../i18n'

export const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

export const useFiles = () => useQuery({ queryKey: ['files'], queryFn: () => call(api.files.$get()) })
export const useSignatures = () => useQuery({ queryKey: ['signatures'], queryFn: () => call(api.signatures.$get()) })

type Upload = { key: string; name: string; size: number; sent: number; controller: AbortController }

// Uploads in progress, and a way to start more. Resolves to the files that
// made it into the library.
export function useUploads() {
  const client = useQueryClient()
  const [uploads, setUploads] = useState<Upload[]>([])
  const upload = async (files: File[]) => {
    const done: LibraryFile[] = []
    for (const file of files) {
      if (!file.size) {
        notifications.show({ color: 'red', title: file.name, message: errorText(new ApiError('empty_file', 400)) })
        continue
      }
      const item: Upload = { key: crypto.randomUUID(), name: file.name, size: file.size, sent: 0, controller: new AbortController() }
      setUploads((u) => [...u, item])
      try {
        done.push(await uploadFile(file, (sent) => setUploads((u) => u.map((x) => (x.key === item.key ? { ...x, sent } : x))), item.controller.signal))
      } catch (err) {
        if (!(err instanceof ApiError && err.code === 'upload_canceled')) notifications.show({ color: 'red', title: t('Upload failed: {name}', { name: file.name }), message: errorText(err) })
      } finally {
        setUploads((u) => u.filter((x) => x.key !== item.key))
      }
    }
    if (done.length) await client.invalidateQueries({ queryKey: ['files'] })
    return done
  }
  return { upload, uploads }
}

export function UploadProgress({ uploads }: { uploads: Upload[] }) {
  if (!uploads.length) return null
  return (
    <Stack gap={6}>
      {uploads.map((u) => (
        <Group key={u.key} gap="xs" wrap="nowrap">
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Group justify="space-between" gap="xs" wrap="nowrap">
              <Text size="xs" truncate>
                {u.name}
              </Text>
              <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                {formatBytes(u.sent)} / {formatBytes(u.size)}
              </Text>
            </Group>
            <Progress value={(u.sent / u.size) * 100} size="sm" mt={4} animated />
          </Box>
          <CloseButton size="sm" aria-label={t('Cancel {name}', { name: u.name })} onClick={() => u.controller.abort()} />
        </Group>
      ))}
    </Stack>
  )
}

export function UploadFilesButton({ upload, children = t('Upload files'), variant = 'filled', size }: { upload: (files: File[]) => unknown; children?: ReactNode; variant?: 'filled' | 'default' | 'subtle'; size?: 'xs' | 'sm' }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button variant={variant} size={size} leftSection={<IconUpload size={16} />} onClick={() => input.current?.click()}>
        {children}
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          void upload(files)
        }}
      />
    </>
  )
}

// Takes files dropped on it.
export function DropZone({ onFiles, children }: { onFiles: (files: File[]) => unknown; children: ReactNode }) {
  const [over, setOver] = useState(false)
  return (
    <Box
      className={classes.dropzone}
      data-over={over || undefined}
      onDragOver={(e: DragEvent) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        e.preventDefault()
        setOver(false)
        void onFiles(Array.from(e.dataTransfer.files))
      }}
    >
      {children}
    </Box>
  )
}

const matches = (f: LibraryFile, q: string) => !q || f.name.toLowerCase().includes(q.toLowerCase())

// The library, with each file's public link, downloads, and actions.
export function FileTable() {
  const list = useFiles()
  const { domainId } = useScope()
  const domainName = useDomainName()
  const [q, setQ] = useState('')
  const invalidate = { invalidate: [['files']] }
  const rename = useAction(({ id, name }: { id: number; name: string }) => call(api.files[':id'].$patch({ param: { id: String(id) }, json: { name } })), invalidate)
  const remove = useAction((id: number) => call(api.files[':id'].$delete({ param: { id: String(id) } })), { ...invalidate, success: t('File deleted') })
  const items = (list.data?.items ?? []).filter((f) => matches(f, q))

  return (
    <Stack gap="sm">
      <TextInput leftSection={<IconSearch size={16} />} placeholder={t('Search by name')} value={q} onChange={(e) => setQ(e.currentTarget.value)} maw={320} />
      <Paper withBorder style={{ overflowX: 'auto' }}>
        <Table verticalSpacing="sm" horizontalSpacing="md">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('Name')}</Table.Th>
              <Table.Th ta="right">{t('Size')}</Table.Th>
              {!domainId && <Table.Th>{t('Domain')}</Table.Th>}
              <Table.Th>{t('Uploaded')}</Table.Th>
              <Table.Th ta="right">{t('Downloads')}</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items.map((f) => (
              <Table.Tr key={f.id}>
                <Table.Td maw={360}>
                  <Group gap="xs" wrap="nowrap">
                    <IconFile size={16} style={{ flexShrink: 0 }} />
                    <Text size="sm" fw={600} truncate title={f.name}>
                      {f.name}
                    </Text>
                  </Group>
                </Table.Td>
                <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                  {formatBytes(f.size)}
                </Table.Td>
                {!domainId && (
                  <Table.Td>
                    <Text size="sm" c={f.domainId ? undefined : 'dimmed'}>
                      {f.domainId ? domainName(f.domainId) : t('All domains')}
                    </Text>
                  </Table.Td>
                )}
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{fmt(f.createdAt)}</Table.Td>
                <Table.Td ta="right">
                  <Tooltip label={f.lastDownloadAt ? t('Last {date}', { date: fmt(f.lastDownloadAt) }) : t('Not downloaded yet')}>
                    <span>{f.downloads}</span>
                  </Tooltip>
                </Table.Td>
                <Table.Td>
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    <CopyButton value={f.url}>
                      {({ copied, copy }) => (
                        <Tooltip label={copied ? t('Copied') : t('Copy download link')}>
                          <ActionIcon variant="subtle" color={copied ? 'teal' : undefined} onClick={copy} aria-label={t('Copy download link')}>
                            {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                          </ActionIcon>
                        </Tooltip>
                      )}
                    </CopyButton>
                    <Tooltip label={t('Download')}>
                      <ActionIcon variant="subtle" component="a" href={f.url} aria-label={t('Download')}>
                        <IconDownload size={16} />
                      </ActionIcon>
                    </Tooltip>
                    <Tooltip label={t('Rename')}>
                      <ActionIcon
                        variant="subtle"
                        aria-label={t('Rename')}
                        onClick={() => {
                          const name = window.prompt(t('File name, as recipients see it'), f.name)
                          if (name?.trim() && name.trim() !== f.name) rename.mutate({ id: f.id, name: name.trim() })
                        }}
                      >
                        <IconPencil size={16} />
                      </ActionIcon>
                    </Tooltip>
                    <Tooltip label={t('Delete')}>
                      <ActionIcon
                        variant="subtle"
                        color="red"
                        aria-label={t('Delete')}
                        onClick={async () =>
                          (await confirm(t('Delete {name}?', { name: f.name }), t('Download links to it in emails already sent stop working. Copies attached to sent emails are not affected.'), {
                            danger: true,
                            label: t('Delete'),
                          })) && remove.mutate(f.id)
                        }
                      >
                        <IconTrash size={16} />
                      </ActionIcon>
                    </Tooltip>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {list.data && items.length === 0 && (
          <Text c="dimmed" size="sm" ta="center" p="xl">
            {q ? t('No file by that name.') : t('No files yet. Upload some, or drop them here.')}
          </Text>
        )}
        {list.error && (
          <Text c="red" size="sm" p="md">
            {errorText(list.error)}
          </Text>
        )}
      </Paper>
    </Stack>
  )
}

// Choose files from the library (or upload new ones) for an email.
function FilePicker({ opened, onClose, onPick, exclude }: { opened: boolean; onClose: () => void; onPick: (files: LibraryFile[]) => void; exclude: number[] }) {
  const list = useFiles()
  const { upload, uploads } = useUploads()
  const [q, setQ] = useState('')
  const [checked, setChecked] = useState<number[]>([])
  const items = (list.data?.items ?? []).filter((f) => !exclude.includes(f.id) && matches(f, q))
  const close = () => {
    setChecked([])
    onClose()
  }
  const add = (files: LibraryFile[]) => {
    onPick(files)
    close()
  }
  return (
    <Modal opened={opened} onClose={close} title={t('Add files')} size="lg">
      <Stack gap="sm">
        <Group justify="space-between" gap="xs">
          <TextInput leftSection={<IconSearch size={16} />} placeholder={t('Search the library')} value={q} onChange={(e) => setQ(e.currentTarget.value)} style={{ flex: 1 }} />
          {/* New uploads go straight into the email. */}
          <UploadFilesButton variant="default" upload={async (files) => add(await upload(files))}>
            {t('Upload new')}
          </UploadFilesButton>
        </Group>
        <UploadProgress uploads={uploads} />
        <ScrollArea.Autosize mah={360}>
          <Stack gap={0}>
            {items.map((f) => (
              <Checkbox
                key={f.id}
                py={8}
                px={4}
                checked={checked.includes(f.id)}
                onChange={(e) => {
                  const on = e.currentTarget.checked
                  setChecked((c) => (on ? [...c, f.id] : c.filter((id) => id !== f.id)))
                }}
                label={
                  <Group gap="xs" wrap="nowrap">
                    <Text size="sm" truncate maw={320}>
                      {f.name}
                    </Text>
                    <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                      {formatBytes(f.size)} · {fmt(f.createdAt)}
                    </Text>
                  </Group>
                }
              />
            ))}
            {list.data && !items.length && (
              <Text c="dimmed" size="sm" ta="center" p="lg">
                {q ? t('No file by that name.') : t('Nothing else in the library. Upload a file.')}
              </Text>
            )}
          </Stack>
        </ScrollArea.Autosize>
        <Group justify="flex-end">
          <Button disabled={!checked.length} onClick={() => add((list.data?.items ?? []).filter((f) => checked.includes(f.id)))}>
            {checked.length ? tp(checked.length, 'Add {count} file', 'Add {count} files') : t('Add files')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  )
}

// A file chosen for an email, attached or sent as a link.
export type PickedFile = { file: LibraryFile; link: boolean }
export const toPicks = (files: PickedFile[]) => files.map((p) => ({ fileId: p.file.id, link: p.link }))
const attachedBytes = (files: PickedFile[]) => files.reduce((sum, p) => sum + (p.link ? 0 : p.file.size), 0)
// Whether these can be sent as they are.
export const attachmentsFit = (files: PickedFile[], limit: number) => attachedBytes(files) <= limit

// The files on an email being written. A new one is attached while that
// still fits, else sent as a link; each can be switched.
export function Attachments({ value, onChange, compact = false }: { value: PickedFile[]; onChange: (files: PickedFile[]) => void; compact?: boolean }) {
  const { session } = useScope()
  const limit = session?.attachLimit ?? 17 * 1024 * 1024
  const [picking, setPicking] = useState(false)
  const { upload, uploads } = useUploads()
  const attached = attachedBytes(value)

  const add = (files: LibraryFile[]) => {
    let total = attached
    const fresh = files
      .filter((f) => !value.some((p) => p.file.id === f.id))
      .map((file) => {
        const link = total + file.size > limit
        if (!link) total += file.size
        return { file, link }
      })
    if (fresh.length) onChange([...value, ...fresh])
  }
  const uploadAndAdd = async (files: File[]) => add(await upload(files))

  if (!session?.attachments) return null
  return (
    <DropZone onFiles={uploadAndAdd}>
      <Stack gap={6}>
        <Group gap="xs">
          <Button variant="default" size={compact ? 'xs' : 'sm'} leftSection={<IconPaperclip size={16} />} onClick={() => setPicking(true)}>
            {t('Add files')}
          </Button>
          <Text size="xs" c="dimmed">
            {value.length
              ? value.some((p) => p.link)
                ? t('{size} of {limit} attached; the rest go as download links', { size: formatBytes(attached), limit: formatBytes(limit) })
                : t('{size} of {limit} attached', { size: formatBytes(attached), limit: formatBytes(limit) })
              : t('Or drop files here. Up to {limit} in total can be attached; bigger files go as download links.', { limit: formatBytes(limit) })}
          </Text>
        </Group>
        <UploadProgress uploads={uploads} />
        {value.map((p) => (
          <Group key={p.file.id} gap="xs" wrap="nowrap">
            <IconFile size={16} style={{ flexShrink: 0 }} />
            <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }} title={p.file.name}>
              {p.file.name}{' '}
              <Text span size="xs" c="dimmed">
                {formatBytes(p.file.size)}
              </Text>
            </Text>
            <Tooltip
              label={p.link ? t('Anyone with the link can download it') : t('Sent inside the email')}
              disabled={!p.link && p.file.size <= limit}
            >
              <SegmentedControl
                size="xs"
                value={p.link ? 'link' : 'attach'}
                onChange={(v) => onChange(value.map((x) => (x.file.id === p.file.id ? { ...x, link: v === 'link' } : x)))}
                data={[
                  { value: 'attach', label: t('Attach'), disabled: p.file.size > limit },
                  { value: 'link', label: t('Link') },
                ]}
              />
            </Tooltip>
            <CloseButton size="sm" aria-label={t('Remove {name}', { name: p.file.name })} onClick={() => onChange(value.filter((x) => x.file.id !== p.file.id))} />
          </Group>
        ))}
        {attached > limit && (
          <Text size="xs" c="red">
            {t('{size} is too much to attach to one email (at most {limit}). Send some files as links instead.', { size: formatBytes(attached), limit: formatBytes(limit) })}
          </Text>
        )}
        {value.some((p) => p.link) && (
          <Text size="xs" c="dimmed">
            {t('Linked files are listed with their download addresses under the message. Deleting one under Files stops its link from working.')}
          </Text>
        )}
      </Stack>
      <FilePicker opened={picking} onClose={() => setPicking(false)} onPick={add} exclude={value.map((p) => p.file.id)} />
    </DropZone>
  )
}

// Which signature is written into the message; null for none.
export function SignatureSelect({ value, onChange }: { value: number | null; onChange: (id: number | null) => void }) {
  const items = useSignatures().data?.items ?? []
  if (!items.length && value === null) return null
  return (
    <Select
      size="xs"
      w={200}
      aria-label={t('Signature')}
      data={[{ value: '', label: t('No signature') }, ...items.map((s) => ({ value: String(s.id), label: s.name }))]}
      value={value ? String(value) : ''}
      onChange={(v) => onChange(v ? Number(v) : null)}
      allowDeselect={false}
    />
  )
}

const escapeText = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const textAsHtml = (t: string) => escapeText(t).replace(/\r?\n/g, '<br>')

type Sig = { id: number; format: 'text' | 'html'; body: string }
type Written = { body: string; format: 'text' | 'html' }

// Put a signature at the end of a message, taking out the one this put there
// before (if it is still there untouched). A signature in the other format
// turns the message into HTML.
function swapSignature(msg: Written, previous: string | null, sig: Sig | null): Written & { block: string | null } {
  let body = msg.body
  if (previous && body.endsWith(previous)) body = body.slice(0, -previous.length)
  if (!sig || !sig.body.trim()) return { body, format: msg.format, block: null }
  if (msg.format === 'text' && sig.format === 'text') {
    const block = `\n\n${sig.body.trim()}`
    return { body: body.trimEnd() + block, format: 'text', block }
  }
  // HTML message, or an HTML signature: the whole thing is HTML.
  const html = msg.format === 'html' ? body : body.trim() ? `<div>${textAsHtml(body.trimEnd())}</div>` : ''
  const block = `<br>\n${sig.format === 'html' ? sig.body.trim() : textAsHtml(sig.body.trim())}`
  return { body: html + block, format: 'html', block }
}

// A signature works as in a mail app: choosing one writes it into the message
// (where it can be edited), choosing another swaps it, none takes it out.
// `place` gives a fresh message (empty, or a template) with the signature in.
// `restored` is the signature a saved draft came with (null for none; left out
// for a new message): its text is in the message already, edited perhaps.
export function useSignatureInBody(signatureId: number | null, msg: Written, apply: (msg: Written) => void, restored?: number | null) {
  const list = useSignatures()
  const sig = signatureId ? (list.data?.items.find((s) => s.id === signatureId) ?? null) : null
  // One that is not listed (deleted, or of a domain other than the picked
  // one) leaves the message as it is.
  const ready = !signatureId || !!sig
  const latest = useRef(msg)
  latest.current = msg
  const block = useRef<string | null>(null)
  const key = sig ? `${sig.id}:${sig.format}:${sig.body}` : ''
  // What the message has: the list being loaded again must not put it in twice.
  const placed = useRef<string | null>(null)
  useEffect(() => {
    if (!ready || placed.current === key) return
    const first = placed.current === null
    placed.current = key
    if (first && restored !== undefined && restored === signatureId) {
      // Find it at the end of the message, to be able to swap it.
      const own = swapSignature({ body: '', format: latest.current.format }, null, sig).block
      block.current = own && latest.current.body.endsWith(own) ? own : null
      return
    }
    const out = swapSignature(latest.current, block.current, sig)
    block.current = out.block
    if (out.body !== latest.current.body || out.format !== latest.current.format) apply({ body: out.body, format: out.format })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready])
  return {
    place(next: Written): Written {
      const out = swapSignature(next, null, sig)
      block.current = out.block
      return { body: out.body, format: out.format }
    },
    // Nothing written besides the signature.
    isBlank: (body: string) => !body.trim() || (!!block.current && body.trim() === block.current.trim()),
  }
}

// The signature a mailbox starts with.
export const mailboxSignature = (mailboxes: { address: string; signatureId: number | null }[], address: string) =>
  mailboxes.find((m) => m.address === address)?.signatureId ?? null

// The signature picked: it follows the sender, but a saved draft keeps the
// one it was saved with until its sender changes.
export function useSenderSignature(mailboxes: Parameters<typeof mailboxSignature>[0], from: string, draft?: { from: string; signatureId: number | null }) {
  const fromSignature = mailboxSignature(mailboxes, from)
  const [signatureId, setSignatureId] = useState<number | null>(draft ? draft.signatureId : fromSignature)
  const keptFor = useRef(draft?.from)
  useEffect(() => {
    if (from === keptFor.current) return
    keptFor.current = undefined
    setSignatureId(fromSignature)
  }, [from, fromSignature])
  return [signatureId, setSignatureId] as const
}
