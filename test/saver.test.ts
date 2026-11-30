import { describe, expect, it, vi } from 'vitest'
import { createSaver } from '../src/web/saver'

// A `put` whose requests end when told to.
const manual = () => {
  const calls: { value: string; ok: () => void; fail: () => void }[] = []
  const put = (value: string) => new Promise<void>((resolve, reject) => calls.push({ value, ok: () => resolve(), fail: () => reject(new Error('offline')) }))
  return { calls, put }
}
const tick = () => new Promise((resolve) => setTimeout(resolve))

describe('createSaver', () => {
  it('sends one request at a time and ends on the latest version', async () => {
    const { calls, put } = manual()
    const saver = createSaver(put)
    const saves = ['a', 'ab', 'abc'].map((v) => saver.save(v))
    expect(calls.map((c) => c.value)).toEqual(['a'])
    calls[0]!.ok()
    await tick()
    expect(calls.map((c) => c.value)).toEqual(['a', 'abc'])
    calls[1]!.ok()
    expect(await Promise.all(saves)).toEqual(['"abc"', '"abc"', '"abc"'])
  })

  it('skips what is stored already, and still saves what comes after', async () => {
    const put = vi.fn(async (_value: string) => {})
    const saver = createSaver(put, '"a"')
    expect(await saver.save('a')).toBe('"a"')
    expect(put).not.toHaveBeenCalled()
    expect(await saver.save('b')).toBe('"b"')
    expect(put.mock.calls).toEqual([['b']])
  })

  it('can be tried again after a failure', async () => {
    const { calls, put } = manual()
    const saver = createSaver(put)
    const failed = saver.save('a')
    calls[0]!.fail()
    await expect(failed).rejects.toThrow('offline')
    const again = saver.save('a')
    calls[1]!.ok()
    expect(await again).toBe('"a"')
  })

  it('waits for the request under way when stopped, then saves nothing until resumed', async () => {
    const { calls, put } = manual()
    const saver = createSaver(put)
    void saver.save('a')
    void saver.save('ab')
    let stopped = false
    const stop = saver.stop().then(() => (stopped = true))
    await tick()
    expect(stopped).toBe(false)
    calls[0]!.ok()
    await stop
    expect(await saver.save('abc')).toBe('"a"')
    expect(calls.map((c) => c.value)).toEqual(['a'])
    saver.resume()
    const resumed = saver.save('abc')
    calls[1]!.ok()
    expect(await resumed).toBe('"abc"')
  })
})
