// Small shared pieces: layout, list rows, badges, confirm dialogs.
import { ActionIcon, Badge, Box, Button, Center, Checkbox, Code, CopyButton, Group, Loader, Paper, Select, Stack, Text, Title, Tooltip, UnstyledButton } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { modals } from '@mantine/modals'
import { IconArrowLeft, IconArrowUpRight, IconCheck, IconCopy } from '@tabler/icons-react'
import type { MouseEvent, ReactNode } from 'react'
import { useLayoutEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router'
import { setDomain } from '../domain'
import { fmt, useSession } from '../hooks'
import { useTab } from './tabs'
import classes from '../dashboard.module.css'
import { t } from '../i18n'

// Narrow a mail list to one of our addresses; hidden while there is only one.
export function MailboxFilter({ mailboxes, value, onChange }: { mailboxes: { address: string }[]; value: string; onChange: (address: string) => void }) {
  if (mailboxes.length < 2 && !value) return null
  return (
    <Select
      aria-label={t('Mailbox')}
      w={240}
      data={[{ value: '', label: t('All mailboxes') }, ...mailboxes.map((m) => ({ value: m.address, label: m.address }))]}
      value={value}
      onChange={(v) => onChange(v ?? '')}
      allowDeselect={false}
    />
  )
}

// For pages about one domain's things, while all domains are shown.
export function PickDomain({ what }: { what: string }) {
  const { data: session } = useSession()
  const domains = session?.domains ?? []
  return (
    <Paper withBorder p="lg">
      <Text size="sm" mb="sm">
        {domains.length ? t('{what} belong to a domain. Pick one:', { what }) : t('{what} belong to a domain. Pick one — after adding it under Domains:', { what })}
      </Text>
      <Group gap="xs">
        {domains.map((d) => (
          <Button key={d.id} variant="default" size="xs" onClick={() => setDomain(d.id)}>
            {d.name}
          </Button>
        ))}
        {!domains.length && (
          <Button component={Link} to="/domains" size="xs">
            {t('Add a domain')}
          </Button>
        )}
      </Group>
    </Paper>
  )
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  // An item in a tab of its own has its own heading; the section's would only be noise.
  if (useTab()?.solo) return null
  return (
    <Group justify="space-between" mb="md" wrap="wrap" gap="sm">
      <Title order={2}>{title}</Title>
      {children && <Group gap="xs">{children}</Group>}
    </Group>
  )
}

// List on the left, detail on the right; one at a time on narrow screens.
// In a tab of its own (see Shell) an item is shown without the list.
// `flush`: the list and detail draw their own chrome (toolbars, borders), as in
// the inbox; the detail pane gets no padding and no own-tab button.
export function MasterDetail({ list, detail, backTo, flush = false, empty = t('Select an item on the left.') }: { list: ReactNode; detail: ReactNode | null; backTo: string; flush?: boolean; empty?: string }) {
  const narrow = useMediaQuery('(max-width: 62em)')
  const tab = useTab()
  const { pathname } = useLocation()
  const ownTab = !flush && detail && tab && !tab.solo && (
    <Tooltip label={t('Open in its own tab')}>
      <ActionIcon variant="subtle" color="gray" onClick={() => tab.openSolo(pathname)} aria-label={t('Open in its own tab')} style={{ position: 'absolute', top: 8, right: 8 }}>
        <IconArrowUpRight size={18} />
      </ActionIcon>
    </Tooltip>
  )
  if (tab?.solo) {
    return (
      <Paper withBorder p="lg">
        {detail}
      </Paper>
    )
  }
  if (narrow) {
    return detail ? (
      <Stack gap="sm" pos="relative">
        <Button component={Link} to={backTo} variant="subtle" leftSection={<IconArrowLeft size={16} />} w="fit-content" px={0}>
          {t('Back to list')}
        </Button>
        {ownTab}
        {flush ? <Paper withBorder style={{ overflow: 'hidden' }}>{detail}</Paper> : detail}
      </Stack>
    ) : (
      <>{list}</>
    )
  }
  return (
    <SplitPanes list={list} flush={flush}>
      <Paper withBorder p={flush ? 0 : 'lg'} miw={0} pos="relative" style={{ height: '100%', overflow: 'auto' }}>
        {ownTab}
        {detail ?? (
          <Center h={flush ? '100%' : undefined}>
            <Text c="dimmed" size="sm">
              {empty}
            </Text>
          </Center>
        )}
      </Paper>
    </SplitPanes>
  )
}

// Two columns that each fill the rest of the viewport and scroll on their own,
// so scrolling the detail never moves the list.
function SplitPanes({ list, children, flush }: { list: ReactNode; children: ReactNode; flush?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => {
      if (el.offsetParent === null) return // inside a hidden tab
      const top = el.getBoundingClientRect().top
      el.style.height = `${Math.max(320, window.innerHeight - Math.max(top, 0) - 16)}px`
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    window.addEventListener('resize', fit)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [])
  return (
    <Box ref={ref} style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 380px) 1fr', gap: flush ? 'var(--mantine-spacing-xs)' : 'var(--mantine-spacing-md)', alignItems: 'stretch', minHeight: 0 }}>
      <Box style={{ overflow: flush ? 'hidden' : 'auto', minHeight: 0 }}>{list}</Box>
      {children}
    </Box>
  )
}

export function ListPanel({ children, empty, loading }: { children: ReactNode[]; empty: string; loading?: boolean }) {
  return (
    <Paper withBorder style={{ overflow: 'hidden' }}>
      {loading ? (
        <Center p="xl">
          <Loader size="sm" />
        </Center>
      ) : children.length ? (
        children
      ) : (
        <Text c="dimmed" size="sm" ta="center" p="xl">
          {empty}
        </Text>
      )}
    </Paper>
  )
}

export function ListRow({
  to,
  active,
  unread,
  who,
  date,
  meta,
  snippet,
  dot,
  check,
}: {
  to: string
  active?: boolean
  unread?: boolean
  who: ReactNode
  date?: string
  meta?: ReactNode
  snippet?: string | null
  dot?: string
  check?: { checked: boolean; onChange: (checked: boolean) => void; label: string }
}) {
  const tab = useTab()
  const link = (
    <UnstyledButton
      component={Link}
      to={to}
      className={classes.row}
      data-active={active || undefined}
      data-unread={unread || undefined}
      // ⌘/Ctrl-click opens it in a tab of its own, behind this one.
      onClick={(e: MouseEvent) => {
        if (!(e.metaKey || e.ctrlKey) || !tab) return
        e.preventDefault()
        tab.openSolo(to.split('?')[0]!, true)
      }}
    >
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Group gap={6} wrap="nowrap" miw={0}>
          {dot && <Box w={8} h={8} style={{ borderRadius: 8, flexShrink: 0, background: dot }} />}
          <span className={classes.who}>{who}</span>
        </Group>
        {date && (
          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
            {fmt(date)}
          </Text>
        )}
      </Group>
      {meta && (
        <Text size="xs" c="dimmed" mt={2}>
          {meta}
        </Text>
      )}
      {snippet && (
        <Text size="sm" c="dimmed" mt={4} className={classes.clamp}>
          {snippet}
        </Text>
      )}
    </UnstyledButton>
  )
  if (!check) return link
  return (
    <div className={classes.checkRow}>
      <label className={classes.check}>
        <Checkbox aria-label={check.label} checked={check.checked} onChange={(e) => check.onChange(e.currentTarget.checked)} />
      </label>
      {link}
    </div>
  )
}

// Label and colour.
const EVENTS: Record<string, [string, string]> = {
  queued: [t('Queued'), 'gray'],
  scheduled: [t('Scheduled'), 'blue'],
  sent: [t('Sent'), 'gray'],
  delivered: [t('Delivered'), 'teal'],
  opened: [t('Opened'), 'teal'],
  clicked: [t('Clicked'), 'teal'],
  delivery_delayed: [t('Delayed'), 'yellow'],
  bounced: [t('Bounced'), 'red'],
  complained: [t('Marked as spam'), 'red'],
  failed: [t('Failed'), 'red'],
  suppressed: [t('Suppressed'), 'red'],
  canceled: [t('Canceled'), 'gray'],
}
export function DeliveryBadge({ event }: { event: string | null | undefined }) {
  if (!event) return null
  const [label, color] = EVENTS[event] ?? [event, 'gray']
  return (
    <Badge size="sm" variant="light" color={color}>
      {label}
    </Badge>
  )
}

export const confirm = (title: string, body: ReactNode, { danger = false, label = t('Confirm') } = {}) =>
  new Promise<boolean>((resolve) =>
    modals.openConfirmModal({
      title,
      children: <Text size="sm">{body}</Text>,
      labels: { confirm: label, cancel: t('Cancel') },
      confirmProps: danger ? { color: 'red' } : undefined,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
      onClose: () => resolve(false),
    }),
  )

export function MetaList({ items }: { items: [string, ReactNode][] }) {
  return (
    <Box component="dl" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 16px', margin: 0 }}>
      {items
        .filter(([, v]) => v)
        .map(([k, v]) => [
          <Text key={`${k}-k`} component="dt" size="sm" c="dimmed">
            {k}
          </Text>,
          <Text key={`${k}-v`} component="dd" size="sm" m={0} style={{ overflowWrap: 'anywhere' }}>
            {v}
          </Text>,
        ])}
    </Box>
  )
}

export function Copyable({ value, children }: { value: string; children?: ReactNode }) {
  return (
    <Group gap={4} wrap="nowrap" align="flex-start">
      <Code block style={{ flex: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {children ?? value}
      </Code>
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? t('Copied') : t('Copy')}>
            <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} onClick={copy} aria-label={t('Copy')}>
              {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
            </ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Group>
  )
}
