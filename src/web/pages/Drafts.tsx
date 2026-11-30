import { ActionIcon, Box, Button, Group, Stack, Text, Tooltip } from '@mantine/core'
import { IconPencil, IconTrash } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { api, call, errorText } from '../api'
import { removeDraft } from '../drafts'
import { useAction, useScope } from '../hooks'
import { ListPanel, ListRow, PageHeader, confirm } from '../components/ui'
import classes from '../dashboard.module.css'

// Emails not sent yet, started in Compose, as a reply, or by an assistant
// through /mcp. Each opens in Compose, a reply with the email it answers. Drafts of broadcasts are under Broadcasts.
export function DraftsPage() {
  const list = useQuery({ queryKey: ['drafts', 'all'], queryFn: () => call(api.drafts.$get({ query: {} })) })
  const { mailboxes } = useScope()
  const remove = useAction(removeDraft, { invalidate: [['drafts']], success: 'Draft deleted' })

  return (
    <Stack maw={820} gap="sm">
      <PageHeader title="Drafts">
        <Button component={Link} to="/compose" leftSection={<IconPencil size={16} />}>
          Compose
        </Button>
      </PageHeader>
      <ListPanel empty="No drafts. What you write in Compose or as a reply is saved here until you send it." loading={list.isPending}>
        {(list.data?.items ?? []).map((d) => {
          const subject = d.subject.trim() || '(no subject)'
          return (
            <Group key={d.id} className={classes.draftRow} gap={0} wrap="nowrap">
              <Box flex={1} miw={0}>
                <ListRow
                  to={d.replyTo ? `/mail/${d.replyTo}?draft=${d.id}` : `/compose/${d.id}`}
                  who={`${d.replyTo ? 'Reply to ' : ''}${d.to.trim() || '(no recipient)'}`}
                  date={d.updatedAt}
                  meta={[subject, mailboxes.length > 1 && d.from ? `from ${d.from}` : '', d.fileCount ? `${d.fileCount} ${d.fileCount === 1 ? 'file' : 'files'}` : '', d.editedBy ? `edited by ${d.editedBy}` : ''].filter(Boolean).join(' · ')}
                  snippet={d.snippet}
                />
              </Box>
              <Tooltip label="Delete">
                <ActionIcon
                  variant="subtle"
                  color="red"
                  mx="xs"
                  aria-label={`Delete draft: ${subject}`}
                  loading={remove.isPending && remove.variables === d.id}
                  onClick={async () => (await confirm('Delete this draft?', `“${subject}” is deleted for good.`, { danger: true, label: 'Delete' })) && remove.mutate(d.id)}
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Tooltip>
            </Group>
          )
        })}
      </ListPanel>
      {list.error && (
        <Text c="red" size="sm">
          {errorText(list.error)}
        </Text>
      )}
    </Stack>
  )
}
