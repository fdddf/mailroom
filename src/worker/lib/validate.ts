import { zValidator } from '@hono/zod-validator'
import type { ValidationTargets } from 'hono'
import { z } from 'zod'

// zValidator that answers with { error: <code> }, where the code is the
// failing rule's message. Schemas use error codes as messages
// (e.g. `.min(1, 'invalid_subject')`), which the dashboard maps to text.
export const validate = <T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) return c.json({ error: result.error.issues[0]?.message ?? 'invalid_request' }, 400)
  })

type WithoutDefault<T> = T extends z.ZodDefault<infer Inner> ? Inner : T

// The fields of an update, where leaving one out leaves it as it is: all
// optional, without their defaults. `.partial()` and `.optional()` alone keep
// those, and Zod fills them in, which would reset whatever was left out.
export const optionalFields = <S extends z.ZodRawShape>(shape: S) =>
  Object.fromEntries(
    Object.entries(shape).map(([key, field]) => {
      const bare = (field instanceof z.ZodDefault ? field.unwrap() : field) as z.ZodType
      // A description is on the outermost type, so it goes back on.
      const description = (field as z.ZodType).description
      return [key, description ? bare.optional().describe(description) : bare.optional()]
    }),
  ) as unknown as { [K in keyof S]: z.ZodOptional<WithoutDefault<S[K]>> }

// POST routes without a body still take `{}`: the admin guard only accepts
// JSON writes, and this lets the typed client send it.
export const emptyBody = () => validate('json', z.object({}))
