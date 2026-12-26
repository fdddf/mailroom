import { ActionIcon, Menu, Tooltip } from '@mantine/core'
import { IconCheck, IconLanguage } from '@tabler/icons-react'
import { LOCALES, LOCALE_NAMES } from '../../shared/i18n'
import { locale, setLocale, t } from '../i18n'

export function LanguageMenu() {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <Tooltip label={t('Language')}>
          <ActionIcon variant="default" size="lg" aria-label={t('Language')}>
            <IconLanguage size={18} />
          </ActionIcon>
        </Tooltip>
      </Menu.Target>
      <Menu.Dropdown>
        {LOCALES.map((l) => (
          <Menu.Item key={l} lang={l} onClick={() => setLocale(l)} rightSection={l === locale ? <IconCheck size={14} /> : null}>
            {LOCALE_NAMES[l]}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  )
}
