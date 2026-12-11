import { getDb } from '../../../../database/index'
import { resolveUserByEmail } from '../../../../utils/externalAuth'
import { assertTicketViewer, parseResponsePageQuery, requireExternalSystem } from '../../../../utils/externalTicket'

/**
 * Pesan Diskusi per halaman untuk sistem eksternal. `after_id` = hanya yang baru
 * (delta), `before_id` = pesan yang lebih lama; tanpa keduanya = `limit` terakhir.
 * Catatan internal tidak pernah ikut.
 */
export default defineEventHandler(async (event) => {
  const db = getDb()
  const system = await requireExternalSystem(event, db)

  const ticketId = Number(getRouterParam(event, 'id'))
  const query = getQuery(event)

  const [ticketRows] = await db.execute(`
    SELECT t.id, t.project_id, t.created_by, t.assigned_to, t.updated_at, t.status_id,
      s.name as status_name, s.color as status_color, s.is_resolved as status_is_resolved,
      u2.name as assigned_to_name
    FROM tickets t
    LEFT JOIN ticket_statuses s ON s.id = t.status_id
    LEFT JOIN users u2 ON u2.id = t.assigned_to
    WHERE t.id = ?
  `, [ticketId])
  const ticket = (ticketRows as any[])[0]
  if (!ticket) throw createError({ statusCode: 404, statusMessage: 'Ticket tidak ditemukan' })
  if (ticket.project_id !== system.project_id) throw createError({ statusCode: 403, statusMessage: 'Ticket bukan milik project ini' })

  await assertTicketViewer(db, ticketId, query.viewer_email, query.enforce_viewer, ticket)

  const { afterId, beforeId, limit } = parseResponsePageQuery(query as Record<string, unknown>)

  let where = 'r.ticket_id = ? AND r.is_internal = 0'
  const params: any[] = [ticketId]
  if (afterId) { where += ' AND r.id > ?'; params.push(afterId) }
  else if (beforeId) { where += ' AND r.id < ?'; params.push(beforeId) }

  // Delta dibaca maju; halaman awal / lama dibaca mundur lalu dibalik.
  const direction = afterId ? 'ASC' : 'DESC'
  const [rows] = await db.query(`
    SELECT r.id, r.message, r.created_at, u.name as user_name, u.email as user_email, u.role as user_role
    FROM ticket_responses r
    LEFT JOIN users u ON u.id = r.user_id
    WHERE ${where}
    ORDER BY r.id ${direction}
    LIMIT ?
  `, [...params, limit + 1])

  let responses = rows as any[]
  const hasMore = responses.length > limit
  if (hasMore) responses = responses.slice(0, limit)
  if (!afterId) responses.reverse()

  let attachments: any[] = []
  if (responses.length) {
    const ids = responses.map(r => r.id)
    const [attRows] = await db.execute(
      `SELECT * FROM ticket_attachments WHERE response_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC`,
      ids
    )
    attachments = attRows as any[]
  }

  let hasUnread = false
  const viewer = query.viewer_email ? await resolveUserByEmail(db, String(query.viewer_email)) : null
  if (viewer) {
    const [unreadRows] = await db.execute(`
      SELECT 1 FROM ticket_responses r
      WHERE r.ticket_id = ? AND r.is_internal = 0 AND r.user_id != ?
        AND r.id > COALESCE((SELECT last_read_response_id FROM ticket_response_reads trr WHERE trr.ticket_id = ? AND trr.user_id = ?), 0)
      LIMIT 1
    `, [ticketId, viewer.id, ticketId, viewer.id])
    hasUnread = (unreadRows as any[]).length > 0
  }

  return {
    success: true,
    data: {
      ticket: {
        id: ticket.id,
        status_id: ticket.status_id,
        status_name: ticket.status_name,
        status_color: ticket.status_color,
        status_is_resolved: ticket.status_is_resolved,
        assigned_to_name: ticket.assigned_to_name,
        updated_at: ticket.updated_at,
        has_unread_response: hasUnread,
      },
      responses: responses.map(r => ({ ...r, attachments: attachments.filter(a => a.response_id === r.id) })),
      has_more: hasMore,
    },
  }
})
