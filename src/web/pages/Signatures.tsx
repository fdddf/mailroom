import { Badge, Button, Group, Skeleton, Stack, Switch, Text, TextInput, Title } from '@mantine/core'
import { IconPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, call, errorText } from '../api'
import { useAction, useDomainName, useScope } from '../hooks'
import { BodyEditor, type BodyFormat } from '../components/editor'
import { useSignatures } from '../components/files'
import { useTab, useTabTitle } from '../components/tabs'
import { ListPanel, ListRow, MasterDetail, PageHeader, confirm } from '../components/ui'
import { t } from '../i18n'

// Signatures, written into the message in Compose and replies. A mailbox
// can start with one (see Mailboxes).
export function SignaturesPage() {
  const { id } = useParams()
  const list = useSignatures()
  const domainName = useDomainName()

  const listView = (
    <Stack gap="sm">
      <ListPanel empty={t('No signatures yet')} loading={list.isPending}>
        {(list.data?.items ?? []).map((s) => (
          <ListRow
            key={s.id}
            to={`/signatures/${s.id}`}
            active={String(s.id) === id}
            who={s.name}
            date={s.updatedAt}
            meta={
              <Group gap={6} component="span">
                <Badge size="xs" variant="light" color={s.format === 'html' ? 'brand' : 'gray'}>
                  {s.format === 'html' ? 'HTML' : t('Text')}
                </Badge>
                {s.domainId ? domainName(s.domainId) : t('all domains')}
              </Group>
            }
          />
        ))}
      </ListPanel>
      {list.error && <Text c="red" size="sm">{errorText(list.error)}</Text>}
      <Text size="xs" c="dimmed">
        {t('Pick one each time you write, or give a mailbox one to start with under Mailboxes.')}
      </Text>
    </Stack>
  )

  return (
    <>
      <PageHeader title={t('Signatures')}>
        <Button component={Link} to="/signatures/new" leftSection={<IconPlus size={16} />}>
          {t('New signature')}
        </Button>
      </PageHeader>
      <MasterDetail list={listView} backTo="/signatures" detail={id === 'new' ? <Editor key="new" id={null} /> : id ? <Loaded key={id} id={id} /> : null} />
    </>
  )
}

function Loaded({ id }: { id: string }) {
  const { data, isPending, error } = useQuery({ queryKey: ['signature', id], queryFn: () => call(api.signatures[':id'].$get({ param: { id } })) })
  useTabTitle(data?.name)
  if (isPending) return <Skeleton h={240} />
  if (error) return <Text c="red">{errorText(error)}</Text>
  return <Editor id={id} initial={data} />
}

function Editor({ id, initial }: { id: string | null; initial?: { name: string; format: BodyFormat; body: string; domainId: number | null } }) {
  const navigate = useNavigate()
  const tab = useTab()
  const { domain } = useScope()
  const domainName = useDomainName()
  const wasShared = initial ? initial.domainId === null : !domain
  const [form, setForm] = useState({ name: initial?.name ?? '', format: initial?.format ?? ('text' as BodyFormat), body: initial?.body ?? '', shared: wasShared })
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }))

  const { shared, ...fields } = form
  const save = useAction(
    () =>
      id
        ? call(api.signatures[':id'].$patch({ param: { id }, json: { ...fields, ...(shared !== wasShared && { shared }) } }))
        : call(api.signatures.$post({ json: form })),
    { invalidate: [['signatures'], ['signature', id]], success: t('Signature saved') },
  )
  const remove = useAction(() => call(api.signatures[':id'].$delete({ param: { id: id! } })), { invalidate: [['signatures'], ['mailboxes']], success: t('Signature deleted') })

  const submit = async () => {
    const result = await save.mutateAsync().catch(() => null)
    if (result && !id) navigate(`/signatures/${result.id}`, { replace: true })
  }

  return (
    <Stack>
      <Title order={3}>{id ? t('Edit signature') : t('New signature')}</Title>
      <TextInput label={t('Name')} description={t('Only you see this')} value={form.name} onChange={(e) => set('name', e.currentTarget.value)} maxLength={100} required />
      <Switch
        label={t('Shared by all domains')}
        description={
          form.shared
            ? t('Offered when writing for any domain')
            : t('Only offered for {domain}', { domain: initial?.domainId && wasShared === form.shared ? domainName(initial.domainId) : (domain?.name ?? t('the picked domain')) })
        }
        checked={form.shared}
        disabled={!domain && !(initial && !wasShared)}
        onChange={(e) => set('shared', e.currentTarget.checked)}
      />
      <BodyEditor
        label={t('Signature')}
        description={t('Written into the end of the message when picked, where it can still be edited. An HTML signature makes the email HTML; a logo from the image library is embedded in the email, so it shows even where remote images are blocked.')}
        format={form.format}
        onFormat={(f) => set('format', f)}
        value={form.body}
        onChange={(v) => set('body', v)}
        minRows={6}
        onSubmit={submit}
      />
      <Group gap="xs">
        <Button onClick={submit} loading={save.isPending} disabled={!form.name.trim()}>
          {t('Save signature')}
        </Button>
        {id && (
          <Button
            variant="subtle"
            color="red"
            ml="auto"
            onClick={async () => {
              if (!(await confirm(t('Delete this signature?'), t('Mailboxes that start with it will start with none. Emails already sent keep it.'), { danger: true, label: t('Delete') }))) return
              await remove.mutateAsync()
              if (tab?.solo) tab.close()
              else navigate('/signatures')
            }}
          >
            {t('Delete')}
          </Button>
        )}
      </Group>
    </Stack>
  )
}
