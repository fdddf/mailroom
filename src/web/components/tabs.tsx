// What a page can ask of the tab it is shown in (see Shell).
import { createContext, useContext, useEffect } from 'react'

export type TabApi = {
  // A tab holding one item (an email, a broadcast…) rather than a section's list.
  solo: boolean
  // In front, rather than mounted out of sight.
  active: boolean
  // Open the item at `path` in a tab of its own; `background` leaves the current tab in front.
  openSolo: (path: string, background?: boolean) => void
  close: () => void
  // Move a section's tab to another URL of that section, in place of the one it
  // is at, without bringing it to the front.
  replace: (at: string) => void
  setTitle: (title: string) => void
}

export const TabContext = createContext<TabApi | null>(null)
export const useTab = () => useContext(TabContext)

// Name an item's own tab after the item, once it has loaded.
export const useTabTitle = (title: string | null | undefined) => {
  const tab = useTab()
  const solo = tab?.solo
  const setTitle = tab?.setTitle
  useEffect(() => {
    if (solo && title) setTitle?.(title)
    // setTitle changes identity with every tab update; the title is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [solo, title])
}
