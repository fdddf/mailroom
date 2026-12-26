// The dashboard's translations, by area.
import type { Table } from '../../shared/i18n'
import admin from './admin'
import common from './common'
import editor from './editor'
import mail from './mail'
import rest from './rest'
import settings from './settings'

export const messages: Table = { ...common, ...editor, ...mail, ...admin, ...settings, ...rest }
