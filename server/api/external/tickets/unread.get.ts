import { getDb } from '../../../database/index'
import { resolveUserByEmail } from '../../../utils/externalAuth'
import { requireExternalSystem } from '../../../utils/externalTicket'

/** Ticket milik `mine_email` yang punya balasan belum dibaca (untuk badge widget). */
export default defineEventHandler(async (event) => {
  const db = getDb()
  const system = await requireExternalSystem(event, db)

  const email = getQuery(event).mine_email
  if (!email) throw createError({ statusCode: 400, statusMessage: 'Field tidak lengkap (mine_email wajib)' })

  const user = await resolveUserByEmail(db, String(email))
  if (!user) return { success: true, data: { total: 0, tickets: [] } }

  const [rows] = await db.execute(`
    SELECT t.id, t.ticket_number, t.title, COUNT(r.id) as unread_count
    FROM tickets t
    JOIN ticket_responses r ON r.ticket_id = t.id AND r.is_internal = 0 AND r.user_id != ?
    LEFT JOIN ticket_response_reads trr ON trr.ticket_id = t.id AND trr.user_id = ?
    WHERE t.project_id = ?
      AND (t.created_by = ? OR EXISTS (SELECT 1 FROM ticket_participants tp WHERE tp.ticket_id = t.id AND tp.user_id = ?))
      AND r.id > COALESCE(trr.last_read_response_id, 0)
    GROUP BY t.id, t.ticket_number, t.title
    ORDER BY MAX(r.id) DESC
    LIMIT 50
  `, [user.id, user.id, system.project_id, user.id, user.id])

  const tickets = (rows as any[]).map(r => ({ ...r, unread_count: Number(r.unread_count) }))

  return { success: true, data: { total: tickets.length, tickets } }
})
