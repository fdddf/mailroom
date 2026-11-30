// Saves one thing that keeps changing: one request at a time, so an older
// version can never land on a newer one, and always ending on the latest.
// `stored` is what is there already, as JSON.
export function createSaver<T>(put: (value: T) => Promise<unknown>, stored: string | null = null) {
  let next: { value: T } | null = null
  let running: Promise<void> | null = null
  let stopped = false
  const run = async () => {
    while (next && !stopped) {
      const { value } = next
      next = null
      const json = JSON.stringify(value)
      if (json === stored) continue
      await put(value)
      stored = json
    }
  }
  return {
    // Resolves to what is stored by then, as JSON; rejects when a request
    // fails (save again to retry).
    async save(value: T) {
      if (!stopped) {
        next = { value }
        running ??= run().finally(() => (running = null))
        await running
      }
      return stored
    },
    // Save nothing more until `resume`, and wait for what is under way.
    async stop() {
      stopped = true
      next = null
      await running?.catch(() => {})
    },
    resume() {
      stopped = false
    },
  }
}
