import { beforeAll, describe, expect, it, vi } from 'vitest'
import { assertTicketViewer, parseResponsePageQuery } from '../server/utils/externalTicket'

beforeAll(() => {
  // `createError` adalah global Nitro.
  vi.stubGlobal('createError', (opts: { statusCode: number; statusMessage: string }) => Object.assign(new Error(opts.statusMessage), opts))
})

/** DB palsu: user per email + participant per ticket. */
const fakeDb = (users: Record<string, number>, participants: number[] = []) => ({
  execute: async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM users')) {
      const id = users[String(params[0])]
      return [id ? [{ id, name: 'x' }] : []]
    }
    if (sql.includes('FROM ticket_participants')) return [participants.map(user_id => ({ user_id }))]
    return [[]]
  },
})

const ticket = { created_by: 1, assigned_to: 2 }
const db = fakeDb({ 'owner@x.id': 1, 'agent@x.id': 2, 'invited@x.id': 3, 'other@x.id': 9 }, [3])

describe('assertTicketViewer', () => {
  it('tidak membatasi bila enforce tidak diisi', async () => {
    await expect(assertTicketViewer(db, 5, 'other@x.id', undefined, ticket)).resolves.toBeUndefined()
  })

  it('meloloskan creator, assignee, dan participant', async () => {
    for (const email of ['owner@x.id', 'agent@x.id', 'invited@x.id']) {
      await expect(assertTicketViewer(db, 5, email, '1', ticket)).resolves.toBeUndefined()
    }
  })

  it('menolak user lain, email tak dikenal, dan email kosong', async () => {
    for (const email of ['other@x.id', 'nobody@x.id', undefined]) {
      await expect(assertTicketViewer(db, 5, email, true, ticket)).rejects.toMatchObject({ statusCode: 403 })
    }
  })
})

describe('parseResponsePageQuery', () => {
  it('memberi default dan membatasi limit', () => {
    expect(parseResponsePageQuery({})).toEqual({ afterId: 0, beforeId: 0, limit: 30 })
    expect(parseResponsePageQuery({ after_id: '12', limit: '5000' })).toEqual({ afterId: 12, beforeId: 0, limit: 100 })
    expect(parseResponsePageQuery({ before_id: '-3', limit: 'abc' })).toEqual({ afterId: 0, beforeId: 0, limit: 30 })
  })
})
