// What Compose and replies share for writing in a draft; the saving itself is
// in ../drafts.
import { Alert, Button, Group, Skeleton, Stack, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { ApiError, errorText } from '../api'
import { loadDraft, type DraftSaving, type LoadedDraft } from '../drafts'
import { fmt, useAction } from '../hooks'
import { t, tp } from '../i18n'

// Loads a draft for an editor. `onMissing` is called if it is gone; without
// that, it says so.
export function LoadDraft({ id, children, onMissing }: { id: string; children: (draft: LoadedDraft) => ReactNode; onMissing?: () => void }) {
  // Read afresh each time it is opened, even again right away.
  const [opened] = useState(() => crypto.randomUUID())
  const { data, error } = useQuery({
    queryKey: ['draft', id, opened],
    queryFn: () => loadDraft(id),
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  // Only the first answer counts: another must not replace what is being
  // written (picking another domain resets every query).
  const [draft, setDraft] = useState<LoadedDraft | null>(null)
  if (data && !draft) setDraft(data)
  const missing = !draft && error instanceof ApiError && error.status === 404
  useEffect(() => {
    if (missing) onMissing?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing])
  if (draft) return children(draft)
  if (error && !(missing && onMissing)) return <Text c="red">{errorText(error)}</Text>
  return <Skeleton h={240} />
}

// Shown while a draft was changed, sent or deleted elsewhere and what is
// written here is not saved.
export function DraftConflict({ saving, onCopied, onReload, onGone }: { saving: DraftSaving; onCopied: (copyId: string) => void; onReload: () => void; onGone: () => void }) {
  const copy = useAction(saving.keepCopy, { success: t('Saved as a separate draft') })
  if (!saving.conflict) return null
  const gone = saving.conflict === 'gone'
  const letGo = async () => {
    await saving.stop()
    if (gone) onGone()
    else onReload()
  }
  return (
    <Alert color="yellow" title={gone ? t('This draft was sent or deleted elsewhere') : t('This draft was changed elsewhere')}>
      <Stack gap="sm">
        <Text size="sm">
          {gone ? t('What you see here is no longer saved. Check Sent before sending it again.') : t('Your latest changes here are not saved, so that neither version is lost.')}
        </Text>
        <Group gap="xs">
          <Button size="xs" onClick={() => copy.mutate(undefined, { onSuccess: onCopied })} loading={copy.isPending}>
            {t('Keep mine as a separate draft')}
          </Button>
          <Button size="xs" variant="default" onClick={letGo} disabled={copy.isPending}>
            {gone ? t('Discard mine') : t('Discard mine and show the other')}
          </Button>
        </Group>
      </Stack>
    </Alert>
  )
}

export function MissingFiles({ count }: { count: number }) {
  const [shown, setShown] = useState(true)
  if (!count || !shown) return null
  return (
    <Alert color="yellow" withCloseButton onClose={() => setShown(false)}>
      {tp(count, 'A file on this draft is no longer in the library and will not be sent.', '{count} files on this draft are no longer in the library and will not be sent.')}
    </Alert>
  )
}

// Whether it is saved; until there is something to say, how to send it.
export function DraftStatus({ saving }: { saving: DraftSaving }) {
  const failed = saving.dirty && saving.error
  return (
    <Text size="xs" c={failed ? 'red' : 'dimmed'} role="status">
      {failed
        ? t('Draft not saved: {error}', { error: saving.error! })
        : saving.saved && !saving.dirty && !saving.conflict && saving.savedAt
          ? t('Draft saved {date}', { date: fmt(saving.savedAt) })
          : t('⌘/Ctrl + Enter to send')}
    </Text>
  )
}
