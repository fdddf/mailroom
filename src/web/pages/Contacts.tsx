import { ActionIcon, Badge, Button, Collapse, Group, Menu, Paper, Select, Stack, Table, Text, TextInput, Textarea, Title, Tooltip } from '@mantine/core'
import { IconDots, IconMail, IconTrash } from '@tabler/icons-react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { api, call, errorText } from '../api'
import { fmt, useAction, useScope } from '../hooks'
import { PageHeader, PickDomain, confirm } from '../components/ui'
import { SignupForms } from './SignupForms'
import { t } from '../i18n'

// The picked domain's contacts and segments.
export function ContactsPage() {
  const { domain } = useScope()
  return (
    <Stack>
      <PageHeader title={domain ? `${t('Contacts')} · ${domain.name}` : t('Contacts')} />
      {domain ? (
        <>
          <Segments />
          <SignupForms />
          <Contacts />
        </>
      ) : (
        <PickDomain what={t('Contacts and segments')} />
      )}
    </Stack>
  )
}

const useSegments = () => useQuery({ queryKey: ['segments'], queryFn: () => call(api.segments.$get()) })

function Segments() {
  const segments = useSegments()
  const [name, setName] = useState('')
  const create = useAction((n: string) => call(api.segments.$post({ json: { name: n } })), { invalidate: [['segments']], success: (r) => t('Created segment “{name}”', { name: r.name }) })
  const remove = useAction((id: string) => call(api.segments[':id'].$delete({ param: { id } })), { invalidate: [['segments'], ['contacts']], success: t('Segment deleted') })

  return (
    <Paper withBorder p="lg">
      <Title order={4}>{t('Segments')}</Title>
      <Text size="sm" c="dimmed" mb="sm">
        {t('Broadcasts go to a segment. A contact can be in several.')}
      </Text>
      <Table verticalSpacing="xs">
        <Table.Tbody>
          {(segments.data?.data ?? []).map((s) => (
            <Table.Tr key={s.id}>
              <Table.Td>{s.name}</Table.Td>
              <Table.Td c="dimmed">{t('{count} subscribed', { count: s.subscribers })}</Table.Td>
              <Table.Td c="dimmed" visibleFrom="sm">
                {fmt(s.created_at)}
              </Table.Td>
              <Table.Td ta="right">
                <Button
                  size="compact-sm"
                  variant="subtle"
                  color="red"
                  onClick={async () => (await confirm(t('Delete segment “{name}”?', { name: s.name }), t('The contacts in it are kept.'), { danger: true, label: t('Delete') })) && remove.mutate(s.id)}
                >
                  {t('Delete')}
                </Button>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {segments.data?.data.length === 0 && (
        <Text size="sm" c="dimmed">
          {t('No segments yet.')}
        </Text>
      )}
      {segments.error && <Text c="red" size="sm">{errorText(segments.error)}</Text>}
      <Group
        component="form"
        mt="md"
        align="flex-end"
        onSubmit={async (e) => {
          e.preventDefault()
          await create.mutateAsync(name).then(() => setName('')).catch(() => {})
        }}
      >
        <TextInput label={t('New segment')} value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={100} style={{ flex: 1 }} required />
        <Button type="submit" variant="default" loading={create.isPending}>
          {t('Create segment')}
        </Button>
      </Group>
    </Paper>
  )
}

function Contacts() {
  const segments = useSegments()
  const segmentOptions = (segments.data?.data ?? []).map((s) => ({ value: s.id, label: s.name }))
  const [filter, setFilter] = useState<string | null>(null)
  const [form, setForm] = useState({ email: '', firstName: '', lastName: '', segmentId: null as string | null })

  const list = useInfiniteQuery({
    queryKey: ['contacts', filter],
    queryFn: ({ pageParam }) => call(api.contacts.$get({ query: { segment: filter ?? undefined, after: pageParam || undefined } })),
    initialPageParam: '',
    getNextPageParam: (last) => (last.has_more ? last.data.at(-1)?.id : undefined),
  })
  const contacts = list.data?.pages.flatMap((p) => p.data) ?? []

  const invalidate = [['contacts'], ['segments']]
  const add = useAction(
    () => call(api.contacts.$post({ json: { email: form.email, firstName: form.firstName, lastName: form.lastName, segmentId: form.segmentId ? Number(form.segmentId) : undefined } })),
    { invalidate, success: t('Added {name}', { name: form.email }) },
  )
  const [importing, setImporting] = useState(false)
  const [bulk, setBulk] = useState('')
  const importAll = useAction(() => call(api.contacts.import.$post({ json: { text: bulk, segmentId: form.segmentId ? Number(form.segmentId) : undefined } })), {
    invalidate,
    success: (r) =>
      [t('Added {name}', { name: r.added }), r.existing ? t('{count} already there', { count: r.existing }) : '', r.invalid ? t('{count} not valid addresses', { count: r.invalid }) : ''].filter(Boolean).join(', '),
  })
  const patch = useAction(({ id, unsubscribed }: { id: string; unsubscribed: boolean }) => call(api.contacts[':id'].$patch({ param: { id }, json: { unsubscribed } })), { invalidate })
  const remove = useAction((id: string) => call(api.contacts[':id'].$delete({ param: { id } })), { invalidate, success: t('Contact deleted') })
  const joinSegment = useAction(
    ({ id, segmentId }: { id: string; segmentId: string }) => call(api.contacts[':id'].segments.$post({ param: { id }, json: { segmentId: Number(segmentId) } })),
    { invalidate, success: t('Added to segment') },
  )
  const leaveSegment = useAction(
    ({ id, segmentId }: { id: string; segmentId: string }) => call(api.contacts[':id'].segments[':segmentId'].$delete({ param: { id, segmentId } })),
    { invalidate, success: t('Removed from segment') },
  )

  return (
    <Paper withBorder p="lg">
      <Title order={4}>{t('Contacts')}</Title>
      <Text size="sm" c="dimmed" mb="sm">
        {t('Only add people who asked to hear from you. Unsubscribes are handled by the link in each email.')}
      </Text>
      <Group
        component="form"
        align="flex-end"
        gap="xs"
        onSubmit={async (e) => {
          e.preventDefault()
          await add.mutateAsync().then(() => setForm({ email: '', firstName: '', lastName: '', segmentId: form.segmentId })).catch(() => {})
        }}
      >
        <TextInput label={t('Email')} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.currentTarget.value })} style={{ flex: '2 1 200px' }} />
        <TextInput label={t('First name')} value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.currentTarget.value })} style={{ flex: '1 1 100px' }} />
        <TextInput label={t('Last name')} value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.currentTarget.value })} style={{ flex: '1 1 100px' }} />
        <Select label={t('Segment')} placeholder={t('(none)')} clearable data={segmentOptions} value={form.segmentId} onChange={(v) => setForm({ ...form, segmentId: v })} style={{ flex: '1 1 160px' }} />
        <Button type="submit" loading={add.isPending}>
          {t('Add')}
        </Button>
        <Button variant="default" onClick={() => setImporting((v) => !v)}>
          {t('Import…')}
        </Button>
      </Group>
      <Collapse expanded={importing}>
        <Stack gap="xs" mt="sm">
          <Textarea
            label={t('Import many')}
            description={t('One per line: email, or email, first name, last name (a CSV export works). They join the segment chosen above. People already here are left as they are, including anyone who unsubscribed.')}
            placeholder={'ada@example.com, Ada, Lovelace\ngrace@example.com'}
            autosize
            minRows={5}
            maxRows={14}
            value={bulk}
            onChange={(e) => setBulk(e.currentTarget.value)}
          />
          <Group>
            <Button variant="default" loading={importAll.isPending} disabled={!bulk.trim()} onClick={() => importAll.mutateAsync().then(() => setBulk('')).catch(() => {})}>
              {t('Import contacts')}
            </Button>
          </Group>
        </Stack>
      </Collapse>

      <Group mt="lg" mb="xs">
        <Select placeholder={t('All contacts')} clearable data={segmentOptions} value={filter} onChange={setFilter} w={260} aria-label={t('Filter by segment')} />
      </Group>

      <Table.ScrollContainer minWidth={560}>
        <Table verticalSpacing="xs" highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('Email')}</Table.Th>
              <Table.Th>{t('Name')}</Table.Th>
              <Table.Th>{t('Status')}</Table.Th>
              <Table.Th>{t('Added')}</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {contacts.map((c) => (
              <Table.Tr key={c.id}>
                <Table.Td>{c.email}</Table.Td>
                <Table.Td>{[c.first_name, c.last_name].filter(Boolean).join(' ')}</Table.Td>
                <Table.Td>
                  <Tooltip label={t('Confirmed by email {date}', { date: fmt(c.confirmed_at ?? '') })} disabled={!c.confirmed_at}>
                    <Badge variant="light" color={c.unsubscribed ? 'red' : 'teal'}>
                      {c.unsubscribed ? t('Unsubscribed') : t('Subscribed')}
                    </Badge>
                  </Tooltip>
                </Table.Td>
                <Table.Td c="dimmed">{fmt(c.created_at)}</Table.Td>
                <Table.Td>
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    <Tooltip label={t('Write email')}>
                      <ActionIcon variant="subtle" component={Link} to={`/compose?to=${encodeURIComponent(c.email)}`} aria-label={t('Write email')}>
                        <IconMail size={16} />
                      </ActionIcon>
                    </Tooltip>
                    <Menu position="bottom-end" withinPortal>
                      <Menu.Target>
                        <ActionIcon variant="subtle" aria-label={t('More actions')}>
                          <IconDots size={16} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        {segmentOptions.filter((s) => s.value !== filter).length > 0 && <Menu.Label>{t('Add to segment')}</Menu.Label>}
                        {segmentOptions
                          .filter((s) => s.value !== filter)
                          .map((s) => (
                            <Menu.Item key={s.value} onClick={() => joinSegment.mutate({ id: c.id, segmentId: s.value })}>
                              {s.label}
                            </Menu.Item>
                          ))}
                        {filter && <Menu.Item onClick={() => leaveSegment.mutate({ id: c.id, segmentId: filter })}>{t('Remove from this segment')}</Menu.Item>}
                        <Menu.Divider />
                        <Menu.Item
                          onClick={async () => {
                            if (c.unsubscribed && !(await confirm(t('Resubscribe?'), t('{email} unsubscribed before. Only resubscribe them if they asked.', { email: c.email })))) return
                            patch.mutate({ id: c.id, unsubscribed: !c.unsubscribed })
                          }}
                        >
                          {c.unsubscribed ? t('Resubscribe') : t('Unsubscribe')}
                        </Menu.Item>
                        <Menu.Item
                          color="red"
                          leftSection={<IconTrash size={14} />}
                          onClick={async () => (await confirm(t('Delete contact {email}?', { email: c.email }), t('This cannot be undone.'), { danger: true, label: t('Delete') })) && remove.mutate(c.id)}
                        >
                          {t('Delete')}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {!list.isPending && contacts.length === 0 && (
        <Text size="sm" c="dimmed" ta="center" p="md">
          {t('No contacts.')}
        </Text>
      )}
      {list.hasNextPage && (
        <Button variant="default" mt="sm" onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage}>
          {t('Load more')}
        </Button>
      )}
      {list.error && <Text c="red" size="sm">{errorText(list.error)}</Text>}
    </Paper>
  )
}
