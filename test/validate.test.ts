import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { optionalFields } from '../src/worker/lib/validate'

describe('optionalFields', () => {
  const shape = {
    subject: z.string().trim().min(1).describe('Subject line'),
    format: z.enum(['text', 'html']).default('text').describe('The format'),
    previewText: z.string().max(5).default(''),
    from: z.string().optional(),
  }
  const update = z.object(optionalFields(shape))

  it('leaves out what is not given instead of filling in its default', () => {
    expect(update.parse({})).toEqual({})
    expect(update.parse({ subject: ' New ' })).toEqual({ subject: 'New' })
    expect(update.parse({ previewText: '', format: 'html' })).toEqual({ previewText: '', format: 'html' })
  })

  it('still checks what is given', () => {
    for (const bad of [{ subject: '' }, { format: 'pdf' }, { previewText: 'too long' }]) expect(update.safeParse(bad).success).toBe(false)
  })

  it('keeps descriptions, and offers no default to assistants', () => {
    const { properties, required } = z.toJSONSchema(update, { io: 'input' }) as { properties: Record<string, { description?: string; default?: unknown }>; required?: string[] }
    expect(properties.subject!.description).toBe('Subject line')
    expect(properties.format!.description).toBe('The format')
    expect(properties.format).not.toHaveProperty('default')
    expect(required ?? []).toEqual([])
  })
})
