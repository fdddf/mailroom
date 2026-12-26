import { Badge, Button, Group, Paper, Progress, Select, SimpleGrid, Skeleton, Stack, Table, Text, TextInput, Title } from '@mantine/core'
import { IconPlus } from '@tabler/icons-react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, call, errorText } from '../api'
import { fmtFull, useAction, useDomainName, useScope } from '../hooks'
import { AiAssist, BodyEditor, TemplatePicker, type BodyFormat } from '../components/editor'
import { FromSelect, HtmlFrame, initialSender } from '../components/mail'
import { ListPanel, ListRow, MasterDetail, MetaList, PageHeader, confirm } from '../components/ui'
import { t, tp } from '../i18n'

const STATUS = {
  draft: { label: t('Draft'), color: 'gray' },
  queued: { label: t('Queued'), color: 'blue' },
  sending: { label: t('Sending'), color: 'yellow' },
  sent: { label: t('Sent'), color: 'teal' },
  canceled: { label: t('Stopped'), color: 'red' },
} as const

// What became of each recipient's email (lib/broadcast.ts RECIPIENT_STATES).
const STATES = {
  delivered: { label: t('Delivered'), color: 'teal' },
  sent: { label: t('Sent, not yet reported'), color: 'gray' },
  delivery_delayed: { label: t('Delayed'), color: 'yellow' },
  bounced: { label: t('Bounced'), color: 'red' },
  complained: { label: t('Marked as spam'), color: 'red' },
  failed: { label: t('Failed'), color: 'red' },
  suppressed: { label: t('Suppressed'), color: 'orange' },
  pending: { label: t('Not sent yet'), color: 'blue' },
} as const
type State = keyof typeof STATES

// Who made it: the dashboard, or an app or key through MCP ('mcp:<name>').
const sourceLabel = (source: string) => (source.startsWith('mcp:') ? `MCP · ${source.slice(4)}` : source === 'dashboard' ? '' : source)

// Refresh while something is on its way out.
const LIVE = new Set(['queued', 'sending'])
const loadBroadcast = (id: string) => call(api.broadcasts[':id'].$get({ param: { id } }))
type BroadcastDetailData = Awaited<ReturnType<typeof loadBroadcast>>

const useSegments = () => useQuery({ queryKey: ['segments'], queryFn: () => call(api.segments.$get()) })

// "Customers (12)", with its domain when all domains are shown.
const useSegmentLabel = () => {
  const { domainId } = useScope()
  const domainName = useDomainName()
  return (s: { name: string; domain_id: number; subscribers?: number }) =>
    `${s.name}${s.subscribers === undefined ? '' : ` (${s.subscribers})`}${domainId ? '' : ` · ${domainName(s.domain_id)}`}`
}

export function BroadcastsPage() {
  const { id } = useParams()
  const list = useQuery({
    queryKey: ['broadcasts'],
    queryFn: () => call(api.broadcasts.$get()),
    refetchInterval: (q) => (q.state.data?.data.some((b) => LIVE.has(b.status)) ? 15_000 : false),
  })
  const segments = useSegments()
  const segmentName = (sid: string | null) => segments.data?.data.find((s) => s.id === sid)?.name ?? t('(deleted segment)')

  const listView = (
    <Stack gap="sm">
      <ListPanel empty={t('No broadcasts yet')} loading={list.isPending}>
        {(list.data?.data ?? []).map((b) => (
          <ListRow
            key={b.id}
            to={`/broadcasts/${b.id}`}
            active={b.id === id}
            who={b.name || t('(untitled)')}
            date={b.sent_at || b.scheduled_at || b.created_at}
            meta={
              <Group gap={6} component="span">
                <Badge size="xs" variant="light" color={STATUS[b.status].color}>
                  {STATUS[b.status].label}
                </Badge>
                {segmentName(b.segment_id)}
                {b.total > 0 && ` · ${b.sent}/${b.total}`}
                {sourceLabel(b.source) && ` · ${sourceLabel(b.source)}`}
              </Group>
            }
          />
        ))}
      </ListPanel>
      {list.error && <Text c="red" size="sm">{errorText(list.error)}</Text>}
      <Text size="xs" c="dimmed">
        {t('A broadcast goes to everyone subscribed in one segment of your contacts. Each email gets an unsubscribe link, and people who use it are skipped from then on.')}
      </Text>
    </Stack>
  )

  return (
    <>
      <PageHeader title={t('Broadcasts')}>
        <Button component={Link} to="/broadcasts/new" leftSection={<IconPlus size={16} />}>
          {t('New broadcast')}
        </Button>
      </PageHeader>
      <MasterDetail
        list={listView}
        backTo="/broadcasts"
        detail={id === 'new' ? <Editor key="new" id={null} /> : id ? <BroadcastDetail key={id} id={id} segmentName={segmentName} /> : null}
      />
    </>
  )
}

function BroadcastDetail({ id, segmentName }: { id: string; segmentName: (id: string | null) => string }) {
  const { data, isPending, error } = useQuery({
    queryKey: ['broadcast', id],
    queryFn: () => loadBroadcast(id),
    refetchInterval: (q) => (q.state.data && LIVE.has(q.state.data.status) ? 15_000 : false),
  })
  if (isPending) return <Skeleton h={240} />
  if (error) return <Text c="red">{errorText(error)}</Text>
  return data.status === 'draft' ? <Editor id={id} initial={data} /> : <Viewer id={id} b={data} segment={segmentName(data.segment_id)} />
}

type Draft = { name: string; segmentId: string; subject: string; previewText: string; message: string; format: BodyFormat }

function Editor({ id, initial }: { id: string | null; initial?: { from?: string | null; format?: BodyFormat; name: string; segment_id: string | null; subject?: string | null; preview_text?: string | null; message: string } }) {
  const navigate = useNavigate()
  const { session, domainId } = useScope()
  const segments = useSegments()
  const segmentLabel = useSegmentLabel()
  const [draft, setDraft] = useState<Draft>({
    name: initial?.name ?? '',
    segmentId: initial?.segment_id ?? '',
    subject: initial?.subject ?? '',
    previewText: initial?.preview_text ?? '',
    message: initial?.message ?? '',
    format: initial?.format ?? 'text',
  })
  const [testTo, setTestTo] = useState('')
  const [when, setWhen] = useState('')
  // It goes out from a mailbox of its segment's domain.
  const sendingDomain = segments.data?.data.find((s) => s.id === draft.segmentId)?.domain_id ?? domainId
  const mailboxes = (session?.mailboxes ?? []).filter((m) => !sendingDomain || m.domainId === sendingDomain)
  const [from, setFrom] = useState('')
  useEffect(() => {
    if (mailboxes.length && !mailboxes.some((m) => m.address === from)) setFrom(initialSender(mailboxes, initial?.from?.match(/<([^>]+)>/)?.[1] ?? initial?.from))
  }, [from, mailboxes, initial])
  const payload = { ...draft, segmentId: Number(draft.segmentId), from: from || undefined }
  const set = (key: Exclude<keyof Draft, 'format'>) => (value: string | null) => setDraft((d) => ({ ...d, [key]: value ?? '' }))

  const invalidate = [['broadcasts'], ['broadcast', id]]
  const save = useAction(
    async () => (id ? call(api.broadcasts[':id'].$patch({ param: { id }, json: payload })) : call(api.broadcasts.$post({ json: payload }))),
    { invalidate },
  )
  const test = useAction(
    () =>
      call(
        api.broadcasts.test.$post({
          json: {
            subject: draft.subject,
            message: draft.message,
            format: draft.format,
            previewText: draft.previewText,
            from: from || undefined,
            segmentId: draft.segmentId ? Number(draft.segmentId) : undefined,
            to: testTo || undefined,
          },
        }),
      ),
    {
    success: t('Test email sent — check your inbox'),
  })
  const send = useAction(
    ({ bid, at }: { bid: string; at: string | undefined }) =>
      call(api.broadcasts[':id'].send.$post({ param: { id: bid }, json: { scheduledAt: at } })),
    { invalidate: [['broadcasts'], ['broadcast']], success: (r) => tp(r.recipients, 'Queued for {count} subscriber; sending starts within a minute', 'Queued for {count} subscribers; sending starts within a minute') },
  )
  const remove = useAction(() => call(api.broadcasts[':id'].$delete({ param: { id: id! } })), { invalidate: [['broadcasts']], success: t('Draft deleted') })

  const saveDraft = async () => {
    const result = await save.mutateAsync()
    if (!id) navigate(`/broadcasts/${result.id}`, { replace: true })
    return result.id
  }

  const sendNow = async () => {
    const segment = segments.data?.data.find((s) => s.id === draft.segmentId)
    if (!segment) return void (await confirm(t('Choose a segment'), t('A broadcast needs a segment to send to.')))
    const target = `“${segment.name}” (${t('{count} subscribed', { count: segment.subscribers! })})`
    const at = when ? new Date(when) : null
    const ok = await confirm(
      at ? t('Schedule broadcast') : t('Send broadcast'),
      at
        ? t('Send “{subject}” to {target} on {date}?', { subject: draft.subject, target, date: fmtFull(at.toISOString()) })
        : t('Send “{subject}” to {target} now?', { subject: draft.subject, target }),
      { label: at ? t('Schedule') : t('Send now') },
    )
    if (!ok) return
    const bid = await saveDraft()
    await send.mutateAsync({ bid, at: at?.toISOString() })
  }

  return (
    <Stack>
      <Title order={3}>{id ? t('Edit draft') : t('New broadcast')}</Title>
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <Select
          label={t('Segment')}
          placeholder={segments.data?.data.length ? t('Choose a segment…') : t('No segments yet — create one under Contacts')}
          data={(segments.data?.data ?? []).map((s) => ({ value: s.id, label: segmentLabel(s) }))}
          value={draft.segmentId || null}
          onChange={set('segmentId')}
        />
        <TextInput label={t('Name')} description={t('Only you see this; defaults to the subject')} value={draft.name} onChange={(e) => set('name')(e.currentTarget.value)} />
      </SimpleGrid>
      <TextInput label={t('Subject')} value={draft.subject} onChange={(e) => set('subject')(e.currentTarget.value)} maxLength={300} />
      <TextInput label={t('Preview text')} description={t('The line inboxes show after the subject (optional)')} value={draft.previewText} onChange={(e) => set('previewText')(e.currentTarget.value)} maxLength={200} />
      <BodyEditor
        description={t('{fields} are filled in for each subscriber.', { fields: '{{first_name}}, {{last_name}}, {{email}}' })}
        format={draft.format}
        onFormat={(format) => setDraft((d) => ({ ...d, format }))}
        value={draft.message}
        onChange={set('message')}
        tools={
          <>
            <TemplatePicker onApply={(t) => setDraft((d) => ({ ...d, format: t.format, subject: t.subject || d.subject, message: t.body }))} />
            <AiAssist
              purpose="broadcast"
              format={draft.format}
              current={{ subject: draft.subject, body: draft.message }}
              onApply={(r) => setDraft((d) => ({ ...d, subject: r.subject || d.subject, message: r.body }))}
            />
          </>
        }
      />
      <FromSelect mailboxes={mailboxes} value={from} onChange={setFrom} />
      <Text size="xs" c="dimmed">
        {t('Each subscriber gets their own email with an unsubscribe link at the end. Large lists go out in batches of 100 a minute, within your daily sending quota.')}
      </Text>
      <Group gap="xs">
        <Button variant="default" onClick={() => saveDraft()} loading={save.isPending && !send.isPending}>
          {t('Save draft')}
        </Button>
        {id && (
          <Button
            variant="subtle"
            color="red"
            ml="auto"
            onClick={async () => {
              if (!(await confirm(t('Delete this draft?'), t('This cannot be undone.'), { danger: true, label: t('Delete') }))) return
              await remove.mutateAsync()
              navigate('/broadcasts')
            }}
          >
            {t('Delete')}
          </Button>
        )}
      </Group>

      <Paper withBorder p="md">
        <Text fw={600} mb="xs">
          {t('Send a test')}
        </Text>
        <Group align="flex-end" gap="xs">
          <TextInput style={{ flex: 1 }} label={t('Test recipient')} placeholder={t('Defaults to the sender address')} value={testTo} onChange={(e) => setTestTo(e.currentTarget.value)} />
          <Button variant="default" onClick={() => test.mutate()} loading={test.isPending} disabled={!draft.subject || !draft.message}>
            {t('Send test email')}
          </Button>
        </Group>
      </Paper>

      <Paper withBorder p="md">
        <Text fw={600} mb="xs">
          {t('Send to segment')}
        </Text>
        <Group align="flex-end" gap="xs">
          <TextInput style={{ flex: 1 }} type="datetime-local" label={t('Schedule')} description={t('Leave empty to send now')} value={when} onChange={(e) => setWhen(e.currentTarget.value)} />
          <Button onClick={sendNow} loading={send.isPending} disabled={!draft.segmentId || !draft.subject || !draft.message}>
            {t('Send broadcast')}
          </Button>
        </Group>
      </Paper>
    </Stack>
  )
}

function Viewer({ id, b, segment }: { id: string; b: BroadcastDetailData; segment: string }) {
  const navigate = useNavigate()
  const cancel = useAction(() => call(api.broadcasts[':id'].cancel.$post({ param: { id }, json: {} })), {
    invalidate: [['broadcasts'], ['broadcast', id]],
    success: (r) => (r.status === 'draft' ? t('Back to draft') : t('Stopped')),
  })
  const remove = useAction(() => call(api.broadcasts[':id'].$delete({ param: { id } })), { invalidate: [['broadcasts']], success: t('Deleted') })
  const sending = b.status === 'sending'
  return (
    <Stack>
      <Group gap="sm">
        <Title order={3}>{b.name || t('(untitled)')}</Title>
        <Badge variant="light" color={STATUS[b.status].color}>
          {STATUS[b.status].label}
        </Badge>
      </Group>
      {b.total > 0 && (
        <Stack gap={4}>
          <Progress.Root size="lg">
            <Progress.Section value={(b.sent / b.total) * 100} color="teal" />
            <Progress.Section value={(b.failed / b.total) * 100} color="red" />
          </Progress.Root>
          <Text size="sm" c="dimmed">
            {t('{sent} of {total} sent', { sent: b.sent, total: b.total })}
            {b.failed ? `, ${t('{count} failed', { count: b.failed })}` : ''}
            {sending && ` — ${t('the rest follow in batches; if the daily quota runs out it continues tomorrow')}`}
          </Text>
        </Stack>
      )}
      <MetaList
        items={[
          [t('From'), b.from],
          [t('Segment'), segment],
          [t('Subject'), b.subject ?? ''],
          [t('Preview text'), b.preview_text ?? ''],
          [t('Made by'), sourceLabel(b.source) || t('Dashboard')],
          [t('Created'), fmtFull(b.created_at)],
          [t('Scheduled for'), b.scheduled_at ? fmtFull(b.scheduled_at) : ''],
          [b.status === 'canceled' ? t('Stopped') : t('Finished'), b.sent_at ? fmtFull(b.sent_at) : ''],
        ]}
      />
      {b.total > 0 && <Recipients id={id} counts={b.delivery} live={LIVE.has(b.status)} />}
      <HtmlFrame html={b.html} remoteImages />
      <Group>
        {b.status === 'queued' && (
          <Button
            color="red"
            variant="light"
            loading={cancel.isPending}
            onClick={async () => (await confirm(t('Take this back?'), t('It becomes a draft again that you can edit and send later.'), { danger: true, label: t('Back to draft') })) && cancel.mutate()}
          >
            {t('Cancel send')}
          </Button>
        )}
        {sending && (
          <Button
            color="red"
            variant="light"
            loading={cancel.isPending}
            onClick={async () =>
              (await confirm(t('Stop sending?'), t('{count} subscribers have not received it yet and will not. This cannot be resumed.', { count: b.total - b.sent - b.failed }), { danger: true, label: t('Stop') })) && cancel.mutate()
            }
          >
            {t('Stop sending')}
          </Button>
        )}
        {(b.status === 'sent' || b.status === 'canceled') && (
          <Button
            variant="subtle"
            color="red"
            ml="auto"
            onClick={async () => {
              if (!(await confirm(t('Delete this broadcast?'), t('Only the record here is removed.'), { danger: true, label: t('Delete') }))) return
              await remove.mutateAsync()
              navigate('/broadcasts')
            }}
          >
            {t('Delete')}
          </Button>
        )}
      </Group>
    </Stack>
  )
}

// What became of each email: counts by state, and the recipients in one of
// them. Delivery events arrive over minutes to days after sending.
function Recipients({ id, counts, live }: { id: string; counts: Record<State, number>; live: boolean }) {
  const [state, setState] = useState<State | ''>('')
  const list = useInfiniteQuery({
    queryKey: ['broadcast-recipients', id, state],
    queryFn: ({ pageParam }) =>
      call(api.broadcasts[':id'].recipients.$get({ param: { id }, query: { ...(state && { state }), ...(pageParam && { after: String(pageParam) }) } })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next ?? undefined,
    refetchInterval: live ? 15_000 : false,
  })
  const rows = list.data?.pages.flatMap((p) => p.recipients) ?? []
  const shown = (Object.keys(STATES) as State[]).filter((s) => counts[s] > 0)
  return (
    <Stack gap="xs">
      <Group gap={6}>
        {shown.map((s) => (
          <Badge
            key={s}
            variant={state === s ? 'filled' : 'light'}
            color={STATES[s].color}
            style={{ cursor: 'pointer', textTransform: 'none' }}
            onClick={() => setState(state === s ? '' : s)}
          >
            {STATES[s].label}: {counts[s]}
          </Badge>
        ))}
      </Group>
      {counts.sent > 0 && counts.delivered + counts.delivery_delayed + counts.bounced + counts.complained + counts.suppressed === 0 && (
        <Text size="xs" c="dimmed">
          {t('No delivery reports yet; they usually follow within minutes. If none ever come, subscribe the domain’s sending events to the mailroom-events queue (docs/domains.md, step 3).')}
        </Text>
      )}
      <Paper withBorder style={{ overflow: 'auto', maxHeight: 360 }}>
        <Table verticalSpacing={4} fz="sm" stickyHeader>
          <Table.Tbody>
            {rows.map((r) => (
              <Table.Tr key={r.id}>
                <Table.Td style={{ overflowWrap: 'anywhere' }}>{r.email}</Table.Td>
                <Table.Td>
                  <Badge size="xs" variant="light" color={STATES[r.state].color} style={{ textTransform: 'none' }}>
                    {STATES[r.state].label}
                  </Badge>
                </Table.Td>
                <Table.Td c="dimmed" fz="xs" style={{ overflowWrap: 'anywhere' }}>
                  {r.error || (r.deliveryAt ? fmtFull(r.deliveryAt) : '')}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {list.isPending && <Skeleton h={60} m="xs" />}
      </Paper>
      {list.hasNextPage && (
        <Button variant="subtle" size="compact-sm" w="fit-content" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
          {t('Show more')}
        </Button>
      )}
    </Stack>
  )
}
