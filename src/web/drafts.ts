// Keeping what is written, in Compose or as a reply, as a draft on the server. A draft can
// also be changed, sent or deleted elsewhere (another window, or an assistant
// through /mcp) while it is open here. Nothing here overwrites that: a draft
// with nothing unsaved shows the new version, and otherwise it is a conflict,
// for whoever is writing to settle.
import { useWindowEvent } from '@mantine/hooks'
import { notifications } from '@mantine/notifications'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ApiError, api, call, errorText } from './api'
import { useTab } from './components/tabs'
import { queryClient } from './hooks'
import { t } from './i18n'
import { createSaver } from './saver'

export type DraftInput = Omit<NonNullable<Parameters<(typeof api.drafts)[':id']['$put']>[0]>['json'], 'version' | 'editor'>
export type LoadedDraft = Awaited<ReturnType<typeof loadDraft>>

// Last saves of editors that were closed: a draft is read after them, so
// reopening it at once does not bring back an older version.
let closing: Promise<unknown> = Promise.resolve()
export async function loadDraft(id: string) {
  await closing
  return call(api.drafts[':id'].$get({ param: { id } }))
}

const refreshList = () => void queryClient.invalidateQueries({ queryKey: ['drafts'] })

// Save as a draft of its own; resolves to its id.
async function saveCopy(value: DraftInput) {
  const id = crypto.randomUUID()
  await call(api.drafts[':id'].$put({ param: { id }, json: { ...value, version: null, editor: crypto.randomUUID() } }))
  refreshList()
  return id
}

// Changed elsewhere, or sent or deleted there.
export type Conflict = 'changed' | 'gone'
const conflictOf = (err: unknown): Conflict | null => {
  const code = err instanceof ApiError ? err.code : ''
  return code === 'draft_changed' ? 'changed' : code === 'draft_gone' ? 'gone' : null
}

// The drafts open in an editor. A draft is open in one at most: each has its
// own URL, and a URL is in one tab.
type Editing = { stop: () => Promise<void>; resume: () => void; close: () => void }
const editing = new Map<string, Editing>()

// Delete a draft, saved yet or not, and close its editor. The editor stops
// saving first: a save arriving later would bring the draft back.
export async function removeDraft(id: string) {
  await editing.get(id)?.stop()
  try {
    await call(api.drafts[':id'].$delete({ param: { id } }))
  } catch (err) {
    editing.get(id)?.resume()
    throw err
  }
  // Looked up again: the editor may have rendered, or gone, in the meantime.
  editing.get(id)?.close()
}

const SAVE_AFTER = 1000
const RETRY_AFTER = 10_000
const CHECK_EVERY = 15_000

// Saves `value` as draft `id` shortly after each change, when the editor
// closes, and on `saveNow`. A new email (`loaded` null) is not saved until it
// is `worthSaving`; `onFirstSave` is called once it has been. `onClose` is
// called when the draft was deleted here, `onNewer` when there is a newer
// version and nothing unsaved.
export function useDraftSaving(
  id: string,
  value: DraftInput,
  {
    loaded,
    worthSaving,
    ...handlers
  }: { loaded: { version: number; updatedAt: string } | null; worthSaving: boolean; onFirstSave: () => void; onClose: () => void; onNewer: () => void },
) {
  const json = JSON.stringify(value)
  const [stored, setStored] = useState(loaded ? json : null)
  const [savedAt, setSavedAt] = useState(loaded?.updatedAt ?? null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ text: string } | null>(null)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  // This editor, and the version of the draft it knows.
  const [editor] = useState(() => crypto.randomUUID())
  const version = useRef(loaded?.version ?? null)
  const [saver] = useState(() =>
    createSaver(async (v: DraftInput) => {
      const saved = await call(api.drafts[':id'].$put({ param: { id }, json: { ...v, version: version.current, editor } }))
      version.current = saved.version
      setSavedAt(saved.updatedAt)
      refreshList()
    }, stored),
  )
  const dirty = json !== stored && (worthSaving || stored !== null)

  const latest = useRef({ value, dirty, stored, conflict, ...handlers })
  useEffect(() => {
    latest.current = { value, dirty, stored, conflict, ...handlers }
  })
  const mounted = useRef(false)
  // Nothing more is to be saved: it is being sent or deleted, or was settled.
  const stopped = useRef(false)
  const [sending, setSending] = useState(false)
  const busy = useRef(false)

  const saveNow = async () => {
    setSaving(true)
    try {
      const now = await saver.save(latest.current.value)
      setError(null)
      if (now !== null && latest.current.stored === null && mounted.current) {
        latest.current.stored = now
        latest.current.onFirstSave()
      }
      setStored(now)
    } catch (err) {
      const found = conflictOf(err)
      if (found) setConflict(found)
      else setError({ text: errorText(err) })
    } finally {
      setSaving(false)
    }
  }

  // A failure is a new `error`, which starts the wait for the next try.
  useEffect(() => {
    if (!dirty || conflict) return
    const timer = setTimeout(saveNow, error ? RETRY_AFTER : SAVE_AFTER)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [json, dirty, error, conflict])

  // Look for changes made elsewhere while this is in front, and when it comes
  // back there.
  const active = useTab()?.active ?? true
  const { data: remote } = useQuery({
    queryKey: ['draft-version', id, editor],
    queryFn: () => call(api.drafts[':id'].version.$get({ param: { id } })),
    enabled: active && stored !== null && !conflict,
    refetchInterval: CHECK_EVERY,
    staleTime: 0,
    gcTime: 0,
  })
  useEffect(() => {
    if (!remote || stopped.current || latest.current.conflict) return
    if (remote.version === null) setConflict('gone')
    // An answer can be older than our last save, or know one of ours first.
    else if (remote.editor !== editor && remote.version > (version.current ?? 0)) {
      if (latest.current.dirty) setConflict('changed')
      else latest.current.onNewer()
    }
  }, [remote, editor])

  const stop = () => {
    stopped.current = true
    return saver.stop()
  }
  const resume = () => {
    stopped.current = false
    saver.resume()
    if (latest.current.dirty && !latest.current.conflict) void saveNow()
  }
  useEffect(() => {
    const entry: Editing = { stop, resume, close: () => latest.current.onClose() }
    editing.set(id, entry)
    return () => {
      if (editing.get(id) === entry) editing.delete(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const { value: last, dirty: unsaved, conflict: unsettled } = latest.current
      if (!unsaved || stopped.current) return
      // Left unsettled, or found out only now: neither version is lost.
      const keepBoth = async () => {
        await saveCopy(last)
        notifications.show({ color: 'yellow', message: t('That draft was changed, sent or deleted elsewhere, so what you wrote was saved as a separate draft.') })
      }
      const done = (unsettled ? keepBoth() : saver.save(last).catch((err: unknown) => (conflictOf(err) ? keepBoth() : Promise.reject(err)))).catch((err: unknown) => {
        notifications.show({ color: 'red', title: t('The draft could not be saved'), message: errorText(err) })
      })
      closing = Promise.all([closing, done])
    }
  }, [saver])
  useWindowEvent('beforeunload', (e) => {
    if (latest.current.dirty) e.preventDefault()
  })

  return {
    saved: stored !== null,
    dirty,
    saving,
    savedAt,
    error: error?.text ?? null,
    conflict,
    saveNow,
    stop,
    // What sending needs, to send it only if it is still this version.
    seen: () => ({ id, version: version.current, editor }),
    sending,
    // Send it with `send` (which toasts its own error), once at a time.
    // Resolves to its result, or null if it was not sent: then it is open to
    // writing and saving again.
    async sendWith<R>(send: () => Promise<R>): Promise<R | null> {
      if (busy.current || latest.current.conflict) return null
      busy.current = true
      setSending(true)
      // A save arriving after it was sent would bring the draft back.
      await stop()
      try {
        return await send()
      } catch (err) {
        const found = conflictOf(err)
        if (found) {
          latest.current.conflict = found
          setConflict(found)
        }
        resume()
        busy.current = false
        setSending(false)
        return null
      }
    },
    // Settle a conflict by keeping what is written here as another draft;
    // resolves to its id. (Or let go of it, with `stop`.)
    async keepCopy() {
      const copy = await saveCopy(latest.current.value)
      await stop()
      return copy
    },
  }
}
export type DraftSaving = ReturnType<typeof useDraftSaving>
