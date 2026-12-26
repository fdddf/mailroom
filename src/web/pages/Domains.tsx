import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Code,
  Group,
  Loader,
  Paper,
  Skeleton,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core'
import { modals } from '@mantine/modals'
import { IconCircleCheck, IconCircleDashed, IconCircleX, IconPlus, IconRefresh, IconTrash } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router'
import { api, call, errorText } from '../api'
import { setDomain } from '../domain'
import { fmt, useAction, useSession } from '../hooks'
import { useTab, useTabTitle } from '../components/tabs'
import { Copyable, ListPanel, ListRow, MasterDetail, PageHeader, confirm } from '../components/ui'
import { t, tp } from '../i18n'

// The Worker's name in wrangler.jsonc, for the Email Routing command.
const WORKER = 'mailroom'
const QUEUE = 'mailroom-events'
const SENDING_EVENTS = ['delivered', 'deferred', 'bounced', 'failed', 'rejected', 'complained'].map((e) => `message.${e}`).join(',')

const SCOPES = { send: t('Send email'), drafts: t('Drafts (MCP)'), contacts: t('Manage contacts'), broadcasts: t('Broadcasts (MCP)') } as const
const EVENTS = { 'mail.received': t('Mail received'), 'mail.status': t('Delivery status') } as const

// Our domains: add one, then everything needed to bring it online and to let
// other systems use it.
export function DomainsPage() {
  const { id } = useParams()
  const list = useQuery({ queryKey: ['domains'], queryFn: () => call(api.domains.$get()) })

  const listView = (
    <Stack gap="sm">
      <ListPanel empty={t('No domains yet')} loading={list.isPending}>
        {(list.data?.items ?? []).map((d) => (
          <ListRow
            key={d.id}
            to={`/domains/${d.id}`}
            active={String(d.id) === id}
            who={d.name}
            meta={[d.brand, tp(d.mailboxes, '{count} mailbox', '{count} mailboxes'), t('{count} subscribed', { count: d.contacts })].filter(Boolean).join(' · ')}
          />
        ))}
      </ListPanel>
      {list.error && <Text c="red" size="sm">{errorText(list.error)}</Text>}
      <AddDomain />
    </Stack>
  )

  return (
    <>
      <PageHeader title={t('Domains')} />
      <MasterDetail list={listView} backTo="/domains" detail={id ? <DomainDetail key={id} id={id} /> : null} />
    </>
  )
}

function AddDomain() {
  const navigate = useNavigate()
  const [form, setForm] = useState({ name: '', brand: '', mailbox: 'hello' })
  const add = useAction(() => call(api.domains.$post({ json: form })), { invalidate: [['domains']], success: (d) => t('Added {name}', { name: d.name }) })
  return (
    <Paper
      withBorder
      p="md"
      component="form"
      onSubmit={async (e) => {
        e.preventDefault()
        const row = await add.mutateAsync().catch(() => null)
        if (!row) return
        setForm({ name: '', brand: '', mailbox: 'hello' })
        navigate(`/domains/${row.id}`)
      }}
    >
      <Stack gap="xs">
        <Text fw={600} size="sm">
          {t('Add a domain')}
        </Text>
        <TextInput label={t('Domain')} placeholder="example.com" value={form.name} onChange={(e) => setForm({ ...form, name: e.currentTarget.value })} required />
        <TextInput label={t('Brand')} description={t('How its mail signs off, e.g. on the unsubscribe page')} placeholder={t('Example Studio')} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.currentTarget.value })} maxLength={100} />
        <TextInput
          label={t('First mailbox')}
          description={t('Its default sender; empty for none yet')}
          value={form.mailbox}
          onChange={(e) => setForm({ ...form, mailbox: e.currentTarget.value })}
          rightSection={<Text size="xs" c="dimmed" pr="xs">{`@${form.name || 'domain'}`}</Text>}
          rightSectionWidth={Math.min(220, 24 + 7 * (form.name || 'domain').length)}
        />
        <Button type="submit" loading={add.isPending} leftSection={<IconPlus size={16} />}>
          {t('Add domain')}
        </Button>
      </Stack>
    </Paper>
  )
}

function Section({ title, description, children, action }: { title: string; description?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <Stack gap="xs">
      <Group justify="space-between" gap="xs">
        <Title order={4}>{title}</Title>
        {action}
      </Group>
      {description && (
        <Text size="sm" c="dimmed">
          {description}
        </Text>
      )}
      {children}
    </Stack>
  )
}

function DomainDetail({ id }: { id: string }) {
  const param = { id }
  const { data: d, isPending, error } = useQuery({ queryKey: ['domain', id], queryFn: () => call(api.domains[':id'].$get({ param })) })
  useTabTitle(d?.name)
  if (isPending) return <Skeleton h={300} />
  if (error) return <Text c="red">{errorText(error)}</Text>
  return (
    <Stack gap="xl">
      {/* Room on the right for the pane’s own-tab button. */}
      <Group justify="space-between" align="flex-start" pr="xl">
        <div>
          <Title order={3}>{d.name}</Title>
          <Text size="sm" c="dimmed">
            {t('Added {name}', { name: fmt(d.createdAt) })}
          </Text>
        </div>
        <Button variant="light" onClick={() => setDomain(d.id)}>
          {t('Work in this domain')}
        </Button>
      </Group>
      <Setup id={id} name={d.name} />
      <Settings key={`${d.id}-${d.brand}-${d.footer}-${d.about}-${d.catchAll}`} id={id} initial={d} />
      <ApiKeys id={id} name={d.name} />
      <ConnectedApps id={id} name={d.name} />
      <Webhooks id={id} />
      <DeleteDomain id={id} name={d.name} />
    </Stack>
  )
}

const CHECKS = {
  receiving: { label: t('Mail is routed to Cloudflare (MX)'), fix: t('Enable Email Routing') },
  spf: { label: t('SPF allows Cloudflare'), fix: t('Enable Email Routing') },
  sending: { label: t('Onboarded to Email Sending (bounce domain)'), fix: t('Enable Email Sending') },
  dmarc: { label: t('DMARC policy'), fix: t('Optional, but mail providers trust it: add a TXT record at _dmarc') },
} as const

// What the DNS check found: its own words are translated, records stay as they are.
const checkDetail = (detail: string) => {
  const missing = /^No records at (.+)$/.exec(detail)
  return missing ? t('No records at {host}', { host: missing[1]! }) : t(detail)
}

function Setup({ id, name }: { id: string; name: string }) {
  const { data: session } = useSession()
  const checks = useQuery({ queryKey: ['domain-checks', id], queryFn: () => call(api.domains[':id'].checks.$get({ param: { id } })), staleTime: 60_000 })
  const [to, setTo] = useState('')
  const test = useAction(() => call(api.domains[':id'].test.$post({ param: { id }, json: { to } })), { success: t('Test email sent to {address} — check its inbox and spam folder', { address: to }) })
  const base = session?.publicUrl ?? ''

  return (
    <Section
      title={t('Setup')}
      description={t('Run these once per domain, with Wrangler logged in to the Cloudflare account that has the domain. The checks read public DNS, so changes can take a few minutes to show.')}
      action={
        <Button variant="subtle" size="xs" leftSection={<IconRefresh size={14} />} loading={checks.isFetching} onClick={() => checks.refetch()}>
          {t('Check again')}
        </Button>
      }
    >
      <Paper withBorder p="sm">
        {checks.isPending ? (
          <Loader size="sm" />
        ) : (
          <Stack gap={6}>
            {(checks.data?.checks ?? []).map((c) => (
              <Group key={c.id} gap="xs" wrap="nowrap" align="flex-start">
                {c.ok === null ? (
                  <IconCircleDashed size={18} color="var(--mantine-color-gray-6)" />
                ) : c.ok ? (
                  <IconCircleCheck size={18} color="var(--mantine-color-teal-6)" />
                ) : (
                  <IconCircleX size={18} color={c.id === 'dmarc' ? 'var(--mantine-color-yellow-6)' : 'var(--mantine-color-red-6)'} />
                )}
                <div style={{ minWidth: 0 }}>
                  <Text size="sm">{CHECKS[c.id].label}</Text>
                  <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                    {checkDetail(c.detail)}
                    {c.ok === false && ` — ${CHECKS[c.id].fix}`}
                  </Text>
                </div>
              </Group>
            ))}
          </Stack>
        )}
      </Paper>

      <Text size="sm" fw={600} mt="xs">
        {t('1. Sending: onboard the domain to Email Sending (adds its SPF, DKIM and bounce records)')}
      </Text>
      <Copyable value={`npx wrangler email sending enable ${name}`} />
      <Text size="sm" fw={600}>
        {t('2. Receiving: turn on Email Routing and send every address to Mailroom')}
      </Text>
      <Copyable value={`npx wrangler email routing enable ${name}\nnpx wrangler email routing rules update ${name} catch-all --action-type worker --action-value ${WORKER} --enabled true`} />
      <Text size="xs" c="dimmed">
        {t('Rules for single addresses (e.g. forwarding one to a personal inbox) take precedence over the catch-all. Whether mail to an address without a mailbox is kept is decided under Settings below.')}
      </Text>
      <Text size="sm" fw={600}>
        {t('3. Delivery status: subscribe the event queue to the domain (needs its zone id, shown in the dashboard’s domain overview)')}
      </Text>
      <Copyable
        value={`npx wrangler queues subscription create ${QUEUE} --source email.sending --zone-id <ZONE_ID> --domain ${name} --events ${SENDING_EVENTS} --name ${name.replace(/\./g, '-')}-delivery`}
      />
      <Text size="sm" fw={600}>
        {t('4. Send a test email')}
      </Text>
      <Group
        component="form"
        gap="xs"
        align="flex-end"
        onSubmit={(e) => {
          e.preventDefault()
          test.mutate()
        }}
      >
        <TextInput placeholder="you@gmail.com" type="email" required value={to} onChange={(e) => setTo(e.currentTarget.value)} style={{ flex: 1 }} aria-label={t('Test recipient')} />
        <Button type="submit" variant="default" loading={test.isPending} disabled={!session?.canEmail}>
          {t('Send test')}
        </Button>
      </Group>
      {base && (
        <Text size="xs" c="dimmed">
          {t('Unsubscribe links and images in this domain’s email point to {url}.', { url: base })}
        </Text>
      )}
    </Section>
  )
}

type DomainRow = { brand: string; catchAll: boolean; footer: string; about: string; name: string }

function Settings({ id, initial }: { id: string; initial: DomainRow }) {
  const [form, setForm] = useState({ brand: initial.brand, catchAll: initial.catchAll, footer: initial.footer, about: initial.about })
  const save = useAction(() => call(api.domains[':id'].$patch({ param: { id }, json: form })), { invalidate: [['domain', id], ['domains'], ['session']], success: t('Saved') })
  const changed = JSON.stringify(form) !== JSON.stringify({ brand: initial.brand, catchAll: initial.catchAll, footer: initial.footer, about: initial.about })
  return (
    <Section title={t('Settings')}>
      <TextInput label={t('Brand')} description={t('Shown on the unsubscribe page and in the default broadcast footer')} placeholder={initial.name} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.currentTarget.value })} maxLength={100} />
      <Switch
        label={t('Keep mail for addresses without a mailbox (catch-all)')}
        description={t('Off: mail to any address that is not a mailbox is refused')}
        checked={form.catchAll}
        onChange={(e) => setForm({ ...form, catchAll: e.currentTarget.checked })}
      />
      <TextInput
        label={t('Broadcast footer')}
        description={t('The line before the unsubscribe link in every broadcast')}
        placeholder={`You are receiving this because you subscribed to ${form.brand || initial.name} updates.`}
        value={form.footer}
        onChange={(e) => setForm({ ...form, footer: e.currentTarget.value })}
        maxLength={300}
      />
      <Textarea
        label={t('About, for the writing assistant')}
        description={t('Who writes this domain\'s email and for whom; it is given to the AI with every draft')}
        placeholder={t('An independent studio making apps for … Our customers are …')}
        autosize
        minRows={2}
        maxRows={8}
        value={form.about}
        onChange={(e) => setForm({ ...form, about: e.currentTarget.value })}
        maxLength={2000}
      />
      <Button w="fit-content" onClick={() => save.mutate()} loading={save.isPending} disabled={!changed}>
        {t('Save settings')}
      </Button>
    </Section>
  )
}

function ApiKeys({ id, name }: { id: string; name: string }) {
  const { data: session } = useSession()
  const keys = useQuery({ queryKey: ['domain-keys', id], queryFn: () => call(api.domains[':id'].keys.$get({ param: { id } })) })
  const [form, setForm] = useState({ name: '', scopes: ['send', 'contacts'] as (keyof typeof SCOPES)[] })
  const invalidate = { invalidate: [['domain-keys', id], ['domains']] }
  const create = useAction(() => call(api.domains[':id'].keys.$post({ param: { id }, json: form })), invalidate)
  const revoke = useAction((keyId: number) => call(api.domains[':id'].keys[':keyId'].$delete({ param: { id, keyId: String(keyId) } })), { ...invalidate, success: t('Key revoked') })
  const base = session?.publicUrl ?? 'https://mailroom.example.com'

  const reveal = useAction((keyId: number) => call(api.domains[':id'].keys[':keyId'].reveal.$get({ param: { id, keyId: String(keyId) } })))

  const showKey = (key: string, title = t('Your new API key')) =>
    modals.open({
      title,
      size: 'lg',
      children: (
        <Stack>
          <Alert color="yellow">{t('Keep it on your servers only, never in an app or a web page. Anyone with it can use this domain as far as its permissions go; if it leaks, revoke it.')}</Alert>
          <Copyable value={key} />
          <Text size="sm">{t('Try it:')}</Text>
          <Copyable value={`curl ${base}/v1/domain -H "Authorization: Bearer ${key}"`} />
          <Text size="sm">{t('Or add it to Claude Code:')}</Text>
          <Copyable value={`claude mcp add --transport http mailroom-${name} ${base}/mcp/${name} --header "Authorization: Bearer ${key}"`} />
        </Stack>
      ),
    })

  return (
    <Section
      title={t('API keys')}
      description={
        <>
          {t('For your own servers and apps, to send email from {domain} and manage its contacts through the API ({api}, see docs/api.md), or for an AI assistant through MCP ({mcp}, see docs/mcp.md). A key works for this domain only.', { domain: name, api: `${base}/v1`, mcp: `${base}/mcp/${name}` })}
        </>
      }
    >
      {(keys.data?.items.length ?? 0) > 0 && (
        <Paper withBorder style={{ overflowX: 'auto' }}>
          <Table verticalSpacing="xs">
            <Table.Tbody>
              {keys.data!.items.map((k) => (
                <Table.Tr key={k.id}>
                  <Table.Td>
                    <Group gap={6}>
                      <Text size="sm" fw={600}>
                        {k.name}
                      </Text>
                      <Code>{k.prefix}…</Code>
                      {k.scopes.map((s) => (
                        <Badge key={s} size="xs" variant="light">
                          {s}
                        </Badge>
                      ))}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {k.lastUsedAt ? t('Last used {date}', { date: fmt(k.lastUsedAt) }) : t('Never used')}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                    {k.viewable ? (
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        loading={reveal.isPending && reveal.variables === k.id}
                        onClick={async () => {
                          const r = await reveal.mutateAsync(k.id).catch(() => null)
                          if (r) showKey(r.key, t('API key “{name}”', { name: k.name }))
                        }}
                      >
                        {t('Show')}
                      </Button>
                    ) : (
                      <Tooltip label={t('Made before keys were kept, so it cannot be shown again. Make a new key if you need it.')} multiline w={240}>
                        <Text span size="xs" c="dimmed" mr="xs">
                          {t('Not viewable')}
                        </Text>
                      </Tooltip>
                    )}
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      color="red"
                      onClick={async () => (await confirm(t('Revoke “{name}”?', { name: k.name }), t('Anything using it stops working at once.'), { danger: true, label: t('Revoke') })) && revoke.mutate(k.id)}
                    >
                      {t('Revoke')}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
      <Group
        component="form"
        gap="xs"
        align="flex-end"
        onSubmit={async (e) => {
          e.preventDefault()
          const row = await create.mutateAsync().catch(() => null)
          if (!row) return
          setForm({ ...form, name: '' })
          showKey(row.key)
        }}
      >
        <TextInput label={t('New key')} placeholder={t('e.g. website, billing server')} value={form.name} onChange={(e) => setForm({ ...form, name: e.currentTarget.value })} maxLength={60} required style={{ flex: '1 1 200px' }} />
        <Checkbox.Group value={form.scopes} onChange={(v) => setForm({ ...form, scopes: v as (keyof typeof SCOPES)[] })}>
          <Group gap="sm" pb={8}>
            {Object.entries(SCOPES).map(([value, label]) => (
              <Checkbox key={value} value={value} label={label} />
            ))}
          </Group>
        </Checkbox.Group>
        <Button type="submit" variant="default" loading={create.isPending} disabled={!form.scopes.length}>
          {t('Create key')}
        </Button>
      </Group>
    </Section>
  )
}

// Apps that signed in with OAuth to use the MCP server for this domain.
function ConnectedApps({ id, name }: { id: string; name: string }) {
  const { data: session } = useSession()
  const apps = useQuery({ queryKey: ['domain-apps', id], queryFn: () => call(api.domains[':id'].apps.$get({ param: { id } })) })
  const revoke = useAction((grantId: number) => call(api.domains[':id'].apps[':grantId'].$delete({ param: { id, grantId: String(grantId) } })), {
    invalidate: [['domain-apps', id]],
    success: t('App disconnected'),
  })
  const base = session?.publicUrl ?? 'https://mailroom.example.com'
  const host = (clientId: string) => (clientId.startsWith('https://') ? new URL(clientId).host : '')

  return (
    <Section
      title={t('Connected apps')}
      description={
        <>
          {t('AI assistants that signed in to the MCP server for this domain, such as ChatGPT or Claude. Add this domain’s own address as a connector in the app; it asks for the dashboard password and what it may do. Each domain has its own address, so each can be added. See docs/mcp.md.')}
        </>
      }
    >
      <Copyable value={`${base}/mcp/${name}`} />
      {apps.data?.items.length ? (
        <Paper withBorder style={{ overflowX: 'auto' }}>
          <Table verticalSpacing="xs">
            <Table.Tbody>
              {apps.data.items.map((a) => (
                <Table.Tr key={a.id}>
                  <Table.Td>
                    <Group gap={6}>
                      <Text size="sm" fw={600}>
                        {a.name || t('Unnamed app')}
                      </Text>
                      {host(a.clientId) && <Code>{host(a.clientId)}</Code>}
                      {a.scopes.map((s) => (
                        <Badge key={s} size="xs" variant="light">
                          {s}
                        </Badge>
                      ))}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {t('Connected {date}', { date: fmt(a.createdAt) })} · {a.lastUsedAt ? t('last used {date}', { date: fmt(a.lastUsedAt) }) : t('not used yet')}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right">
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      color="red"
                      onClick={async () =>
                        (await confirm(t('Disconnect “{name}”?', { name: a.name || t('this app') }), t('It is signed out at once, and has to be approved again to come back.'), { danger: true, label: t('Disconnect') })) &&
                        revoke.mutate(a.id)
                      }
                    >
                      {t('Disconnect')}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      ) : (
        <Text size="sm" c="dimmed">
          {apps.isLoading ? t('Loading…') : t('No app is connected.')}
        </Text>
      )}
    </Section>
  )
}

function Webhooks({ id }: { id: string }) {
  const hooks = useQuery({ queryKey: ['domain-webhooks', id], queryFn: () => call(api.domains[':id'].webhooks.$get({ param: { id } })) })
  const [form, setForm] = useState({ url: '', events: ['mail.received'] as (keyof typeof EVENTS)[] })
  const invalidate = { invalidate: [['domain-webhooks', id], ['domains']] }
  const hookParam = (hookId: number) => ({ id, hookId: String(hookId) })
  const create = useAction(() => call(api.domains[':id'].webhooks.$post({ param: { id }, json: form })), { ...invalidate, success: t('Webhook added') })
  const patch = useAction(({ hookId, enabled }: { hookId: number; enabled: boolean }) => call(api.domains[':id'].webhooks[':hookId'].$patch({ param: hookParam(hookId), json: { enabled } })), invalidate)
  const remove = useAction((hookId: number) => call(api.domains[':id'].webhooks[':hookId'].$delete({ param: hookParam(hookId) })), { ...invalidate, success: t('Webhook deleted') })
  const test = useAction((hookId: number) => call(api.domains[':id'].webhooks[':hookId'].test.$post({ param: hookParam(hookId), json: {} })), {
    ...invalidate,
    success: (r) => (r.ok ? t('Delivered (HTTP {status})', { status: r.status! }) : t('Not delivered: {reason}', { reason: r.status ? `HTTP ${r.status}` : String(r.error) })),
  })

  return (
    <Section
      title={t('Webhooks')}
      description={t('Your URL gets a signed POST when mail arrives or a sent email\'s delivery status changes, so another system can act on it (docs/api.md#webhooks).')}
    >
      {(hooks.data?.items ?? []).map((h) => (
        <Paper key={h.id} withBorder p="sm">
          <Stack gap={6}>
            <Group justify="space-between" wrap="nowrap" gap="xs">
              <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                {h.url}
              </Text>
              <Switch size="sm" checked={h.enabled} onChange={(e) => patch.mutate({ hookId: h.id, enabled: e.currentTarget.checked })} aria-label={t('Enabled')} />
            </Group>
            <Group gap={4}>
              {h.events.map((e) => (
                <Badge key={e} size="xs" variant="light">
                  {e}
                </Badge>
              ))}
              <Text size="xs" c="dimmed" ml="xs">
                {h.lastAt ? `${t('Last delivery {date}: {status}', { date: fmt(h.lastAt), status: h.lastStatus ? `HTTP ${h.lastStatus}` : t('failed') })}${h.lastError ? ` — ${h.lastError.slice(0, 120)}` : ''}` : t('Nothing delivered yet')}
              </Text>
            </Group>
            <Text size="xs" c="dimmed">
              {t('Signing secret')}
            </Text>
            <Copyable value={h.secret} />
            <Group gap="xs">
              <Button size="compact-sm" variant="default" loading={test.isPending && test.variables === h.id} onClick={() => test.mutate(h.id)}>
                {t('Send a test event')}
              </Button>
              <ActionIcon
                ml="auto"
                variant="subtle"
                color="red"
                aria-label={t('Delete webhook')}
                onClick={async () => (await confirm(t('Delete this webhook?'), h.url, { danger: true, label: t('Delete') })) && remove.mutate(h.id)}
              >
                <IconTrash size={16} />
              </ActionIcon>
            </Group>
          </Stack>
        </Paper>
      ))}
      <Group
        component="form"
        gap="xs"
        align="flex-end"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await create.mutateAsync().catch(() => null)) setForm({ ...form, url: '' })
        }}
      >
        <TextInput label={t('New webhook')} placeholder="https://example.com/hooks/mail" type="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.currentTarget.value })} required style={{ flex: '1 1 260px' }} />
        <Checkbox.Group value={form.events} onChange={(v) => setForm({ ...form, events: v as (keyof typeof EVENTS)[] })}>
          <Group gap="sm" pb={8}>
            {Object.entries(EVENTS).map(([value, label]) => (
              <Checkbox key={value} value={value} label={label} />
            ))}
          </Group>
        </Checkbox.Group>
        <Button type="submit" variant="default" loading={create.isPending} disabled={!form.events.length}>
          {t('Add webhook')}
        </Button>
      </Group>
    </Section>
  )
}

function DeleteDomain({ id, name }: { id: string; name: string }) {
  const navigate = useNavigate()
  const tab = useTab()
  const remove = useAction(() => call(api.domains[':id'].$delete({ param: { id } })), { invalidate: [['domains'], ['session']], success: t('Deleted {name}', { name }) })
  return (
    <Section title={t('Delete domain')} description={t('Removes the domain and everything of it here: mailboxes, all its mail and attachments, contacts, broadcasts, templates, API keys and webhooks. Its DNS and Cloudflare settings are left alone.')}>
      <Button
        w="fit-content"
        color="red"
        variant="light"
        loading={remove.isPending}
        onClick={async () => {
          const typed = window.prompt(t('This cannot be undone. Type {name} to delete it.', { name }))
          if (typed?.trim().toLowerCase() !== name) return
          await remove.mutateAsync()
          setDomain(null)
          if (tab?.solo) tab.close()
          else navigate('/domains')
        }}
      >
        {t('Delete {name}', { name })}
      </Button>
    </Section>
  )
}
