import { Alert, Stack, Text } from '@mantine/core'
import { DropZone, FileTable, UploadFilesButton, UploadProgress, useUploads } from '../components/files'
import { useScope } from '../hooks'
import { PageHeader } from '../components/ui'
import { t } from '../i18n'

// Files to send: attached to an email while small enough, otherwise as a
// download link, at any size.
export function FilesPage() {
  const { session, domain } = useScope()
  const { upload, uploads } = useUploads()
  return (
    <Stack>
      <PageHeader title={t('Files')}>{session?.attachments && <UploadFilesButton upload={upload} />}</PageHeader>
      {session && !session.attachments && <Alert color="yellow">{t('Storage is not set up: add the R2 binding named BUCKET (wrangler.jsonc).')}</Alert>}
      <Text size="sm" c="dimmed">
        {t('Files of any size, to add to emails in Compose and replies. Up to {limit} in total goes attached; bigger files go as a download link, which anyone who has it can use and which stops working when the file is deleted here.', {
          limit: session ? `${Math.round(session.attachLimit / 1024 / 1024)} MB` : t('a limit'),
        })}{' '}
        {domain ? t('New uploads belong to {domain}.', { domain: domain.name }) : t('New uploads are offered for every domain.')}
      </Text>
      <UploadProgress uploads={uploads} />
      <DropZone onFiles={upload}>
        <FileTable />
      </DropZone>
    </Stack>
  )
}
