import { getTicketAudience } from './ticketAudience'
import { resolveRegisteredSystemByApiKey, resolveUserByEmail } from './externalAuth'

/**
 * Helper bersama endpoint /api/external/tickets/*: validasi API key, kepemilikan
 * project, dan (opsional) pembatasan akses per user.
 */

export async function requireExternalSystem(event: any, db: any) {
  const apiKey = getHeader(event, 'x-api-key')
  if (!apiKey) throw createError({ statusCode: 401, statusMessage: 'X-API-Key header wajib diisi' })

  const system = await resolveRegisteredSystemByApiKey(db, apiKey)
  if (!system) throw createError({ statusCode: 401, statusMessage: 'API key tidak valid' })
  if (!system.is_active) throw createError({ statusCode: 403, statusMessage: 'Sistem tidak aktif' })
  if (!system.project_is_active) throw createError({ statusCode: 403, statusMessage: 'Project tidak aktif' })

  return system
}

export function isTruthyFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true'
}

/**
 * Dipakai sistem eksternal yang melayani pelapor (mis. Dementer): bila `enforce`
 * diisi, hanya creator, assignee, atau participant ticket yang boleh lewat.
 * Tanpa `enforce` perilaku lama (cukup API key project) tetap berlaku.
 */
export async function assertTicketViewer(
  db: any,
  ticketId: number,
  email: unknown,
  enforce: unknown,
  ticket?: { created_by?: number | null; assigned_to?: number | null },
): Promise<void> {
  if (!isTruthyFlag(enforce)) return

  const viewer = email ? await resolveUserByEmail(db, String(email)) : null
  const audience = viewer ? await getTicketAudience(db, ticketId, ticket) : []

  if (!viewer || !audience.includes(Number(viewer.id))) {
    throw createError({ statusCode: 403, statusMessage: 'Anda tidak punya akses ke ticket ini' })
  }
}

export interface ResponsePageQuery {
  afterId: number
  beforeId: number
  limit: number
}

export function parseResponsePageQuery(query: Record<string, unknown>): ResponsePageQuery {
  const positive = (value: unknown) => {
    const n = Math.floor(Number(value))
    return Number.isFinite(n) && n > 0 ? n : 0
  }

  return {
    afterId: positive(query.after_id),
    beforeId: positive(query.before_id),
    limit: Math.min(positive(query.limit) || 30, 100),
  }
}
