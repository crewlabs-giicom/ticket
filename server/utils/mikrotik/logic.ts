// Logika murni modul Jaringan MikroTik (tanpa I/O) supaya bisa di-unit-test.
// Semua input berupa baris mentah RouterOS API (nilai selalu string).

export type InterfaceRole = 'WAN' | 'LAN' | 'LAINNYA'
export type RosRow = Record<string, string | undefined>

export interface InterfaceView {
  id: string; name: string; comment: string; type: string; role: InterfaceRole
  running: boolean; disabled: boolean; addresses: string[]
  rxBps: number | null; txBps: number | null
  rxBytes: number | null; txBytes: number | null
  linkDowns: number | null; lastLinkUp: string | null
  rxErrors: number | null; txErrors: number | null
  rxDrops: number | null; txDrops: number | null
}

export interface ClientView {
  ip: string; mac: string; hostname: string; interface: string
  online: boolean
  sources: Array<'arp' | 'dhcp'>
  dhcpStatus: string | null; dhcpStatic: boolean | null; dhcpServer: string | null
  lastSeen: string | null; comment: string
  jalur: string
  jalurList: string | null
  jalurConflict: string[]
  /** true: mark routing ada tapi route-nya tidak aktif, klien jatuh ke tabel main. */
  jalurFallback: boolean
}

export interface SubnetView {
  cidr: string; interface: string; interfaceComment: string; routerAddress: string
  clients: ClientView[]; online: number; total: number
}

export const JALUR_UTAMA = 'YESNET (utama)'

// ---------- IPv4 ----------

export function ipToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim())
  if (!m) return null
  let n = 0
  for (let i = 1; i <= 4; i++) {
    const o = Number(m[i])
    if (o > 255) return null
    n = n * 256 + o
  }
  return n
}

export function intToIp(n: number): string {
  return [n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255].join('.')
}

export function isIPv4(ip: string | undefined): ip is string {
  return !!ip && ipToInt(ip) !== null
}

function prefixMask(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
}

export interface Cidr { network: number; prefix: number; cidr: string; first: number; last: number }

/** "10.10.4.7/24" -> network 10.10.4.0/24. Network dihitung ulang dari prefix. */
export function parseCidr(input: string | undefined): Cidr | null {
  if (!input) return null
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(input.trim())
  if (!m) return null
  const ip = ipToInt(m[1])
  const prefix = Number(m[2])
  if (ip === null || prefix > 32) return null
  const mask = prefixMask(prefix)
  const network = (ip & mask) >>> 0
  const last = (network | (~mask >>> 0)) >>> 0
  return { network, prefix, cidr: `${intToIp(network)}/${prefix}`, first: network, last }
}

export interface IpRange { first: number; last: number }

/** Entri address-list: IP tunggal, CIDR, atau range "a-b". Domain/invalid -> null. */
export function parseAddressEntry(address: string | undefined): IpRange | null {
  if (!address) return null
  const a = address.trim()
  if (a.includes('/')) {
    const c = parseCidr(a)
    return c ? { first: c.first, last: c.last } : null
  }
  if (a.includes('-')) {
    const [s, e] = a.split('-')
    const first = ipToInt(s ?? ''), last = ipToInt(e ?? '')
    if (first === null || last === null || first > last) return null
    return { first, last }
  }
  const ip = ipToInt(a)
  return ip === null ? null : { first: ip, last: ip }
}

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })
}

// ---------- Peran interface ----------

export function interfaceRole(
  iface: RosRow,
  wanMembers: Set<string>,
  hasActiveIp: boolean,
): InterfaceRole {
  const comment = (iface.comment || '').trim()
  if (wanMembers.has(iface.name || '') || /^wan/i.test(comment)) return 'WAN'
  if (/^lan/i.test(comment) || hasActiveIp) return 'LAN'
  return 'LAINNYA'
}

/** Anggota interface list "WAN" (list-nya mungkin belum ada di router). */
export function wanMemberSet(members: RosRow[]): Set<string> {
  const s = new Set<string>()
  for (const m of members) if (m.list === 'WAN' && m.interface && m.disabled !== 'true') s.add(m.interface)
  return s
}

// ---------- Deteksi WAN down ----------

export interface WanState { name: string; comment: string; up: boolean }

/**
 * Tentukan WAN yang baru down / baru pulih dari hasil satu poll.
 * - down: berstatus tidak running selama `threshold` poll berturut-turut dan belum punya event terbuka
 *   (default 1 = langsung lapor; naikkan bila perlu debounce untuk link yang sering flapping).
 * - pulih: punya event terbuka dan kini running, atau interface-nya hilang/di-disable dari daftar WAN.
 * Fungsi murni: `streaks` (hitungan down berturut-turut per interface) dikembalikan untuk dipakai poll berikutnya.
 */
export function nextWanTransitions(
  prevStreaks: Map<string, number>,
  current: WanState[],
  openEvents: Set<string>,
  threshold = 1,
) {
  const streaks = new Map<string, number>()
  const wentDown: WanState[] = []
  const recovered: string[] = []
  const seen = new Set<string>()

  for (const w of current) {
    seen.add(w.name)
    if (w.up) {
      streaks.set(w.name, 0)
      if (openEvents.has(w.name)) recovered.push(w.name)
      continue
    }
    const n = (prevStreaks.get(w.name) || 0) + 1
    streaks.set(w.name, n)
    if (n >= threshold && !openEvents.has(w.name)) wentDown.push(w)
  }
  for (const name of openEvents) if (!seen.has(name)) recovered.push(name)

  return { streaks, wentDown, recovered }
}

// ---------- Kecepatan per IP klien ----------

export interface ClientRate { rxBps: number; txBps: number }

/**
 * Jumlahkan rate koneksi (connection tracking) per IP klien.
 * Sisi originator = klien: `orig-rate` = upload klien (txBps), `repl-rate` = download klien (rxBps).
 */
export function aggregateClientRates(conns: RosRow[]): Map<string, ClientRate> {
  const out = new Map<string, ClientRate>()
  for (const c of conns) {
    const ip = (c['src-address'] || '').split(':')[0]
    if (!isIPv4(ip)) continue
    const cur = out.get(ip) || { rxBps: 0, txBps: 0 }
    cur.txBps += Number(c['orig-rate']) || 0
    cur.rxBps += Number(c['repl-rate']) || 0
    out.set(ip, cur)
  }
  return out
}

export function activeAddressesByInterface(addresses: RosRow[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const a of addresses) {
    if (a.disabled === 'true' || !a.interface || !a.address) continue
    const list = map.get(a.interface) || []
    list.push(a.address)
    map.set(a.interface, list)
  }
  return map
}

// ---------- Subnet LAN ----------

export interface SubnetDef { cidr: Cidr; interface: string; routerAddress: string }

export function buildSubnetDefs(addresses: RosRow[], roleByInterface: Map<string, InterfaceRole>): SubnetDef[] {
  const seen = new Set<string>()
  const out: SubnetDef[] = []
  for (const a of addresses) {
    if (a.disabled === 'true' || !a.interface || !a.address) continue
    if (roleByInterface.get(a.interface) === 'WAN') continue
    const cidr = parseCidr(a.address)
    if (!cidr || seen.has(cidr.cidr)) continue
    seen.add(cidr.cidr)
    out.push({ cidr, interface: a.interface, routerAddress: a.address.split('/')[0] })
  }
  return out.sort((x, y) => x.cidr.network - y.cidr.network || x.cidr.prefix - y.cidr.prefix)
}

/** Semua IP milik router (bagian IP dari setiap address, termasuk WAN). */
export function routerIpSet(addresses: RosRow[]): Set<string> {
  const s = new Set<string>()
  for (const a of addresses) if (a.address) s.add(a.address.split('/')[0])
  return s
}

/** Subnet paling spesifik (prefix terbesar) yang memuat IP. */
export function findSubnet(ip: string, subnets: SubnetDef[]): SubnetDef | null {
  const n = ipToInt(ip)
  if (n === null) return null
  let best: SubnetDef | null = null
  for (const s of subnets) {
    if (n >= s.cidr.first && n <= s.cidr.last && (!best || s.cidr.prefix > best.cidr.prefix)) best = s
  }
  return best
}

// ---------- Jalur internet ----------
// Dibaca dari konfigurasi router (read-only), meniru logika router:
//   mangle prerouting mark-routing (urutan rule) -> src-address-list -> new-routing-mark
//   -> route default aktif dengan routing-mark itu -> gateway -> interface WAN -> label.
// Catatan: kondisi mangle lain (dst-address-type, in-interface, dst, dll) tidak dievaluasi; rule dianggap
// cocok bila IP klien ada di src-address-list-nya.

/** address-list: nama list -> daftar range IP (entri disabled / domain / invalid diabaikan). */
export type ListRanges = Map<string, IpRange[]>

export function buildListRanges(addressList: RosRow[]): ListRanges {
  const out: ListRanges = new Map()
  for (const e of addressList) {
    if (e.disabled === 'true' || !e.list) continue
    const range = parseAddressEntry(e.address)
    if (!range) continue
    const arr = out.get(e.list)
    if (arr) arr.push(range)
    else out.set(e.list, [range])
  }
  return out
}

export interface MarkRule {
  /** src-address-list pada rule mangle. */
  list: string
  mark: string
  /** passthrough=yes: rule berikutnya masih dievaluasi (dan bisa menimpa mark). */
  passthrough: boolean
  /** Label WAN (dari comment interface / nama interface); null bila tidak ada route untuk mark ini. */
  wan: string | null
  /** true bila ada route default aktif untuk mark ini dan interface WAN-nya running. */
  active: boolean
}

/** "WAN Hifi Indosat" -> "HIFI INDOSAT"; tanpa comment dipakai nama interface. */
export function wanLabel(iface: RosRow | undefined, fallbackName: string): string {
  const c = (iface?.comment || '').replace(/^\s*wan(\s+to)?\s*[:\-]?\s*/i, '').trim()
  return (c || iface?.name || fallbackName).toUpperCase()
}

function routeInterface(r: RosRow, addresses: RosRow[], ifaceNames: Set<string>): string | null {
  const imm = r['immediate-gw'] || ''
  if (imm.includes('%')) return imm.split('%').pop()!
  const gw = r.gateway || ''
  if (ifaceNames.has(gw)) return gw
  const g = ipToInt(gw.split('%')[0])
  if (g === null) return null
  let best: { name: string; prefix: number } | null = null
  for (const a of addresses) {
    if (a.disabled === 'true' || !a.interface || !a.address) continue
    const c = parseCidr(a.address)
    if (c && g >= c.first && g <= c.last && (!best || c.prefix > best.prefix)) best = { name: a.interface, prefix: c.prefix }
  }
  return best?.name ?? null
}

/** Rule mark-routing aktif, urutan asli router dipertahankan. */
export function buildMarkRules(mangle: RosRow[], routes: RosRow[], addresses: RosRow[], interfaces: RosRow[]): MarkRule[] {
  const ifaceByName = new Map(interfaces.map(i => [i.name || '', i]))
  const ifaceNames = new Set(ifaceByName.keys())
  const tableOf = (r: RosRow) => r['routing-table'] || r['routing-mark'] || 'main'
  const out: MarkRule[] = []

  for (const m of mangle) {
    if (m.disabled === 'true' || m.chain !== 'prerouting' || m.action !== 'mark-routing') continue
    const list = m['src-address-list'] || ''
    const mark = m['new-routing-mark'] || ''
    if (!list || list.startsWith('!') || !mark) continue

    const defaults = routes
      .filter(r => r['dst-address'] === '0.0.0.0/0' && r.disabled !== 'true' && tableOf(r) === mark)
      .map(r => ({ r, iface: routeInterface(r, addresses, ifaceNames) }))
      .sort((a, b) => (Number(a.r.distance) || 1) - (Number(b.r.distance) || 1))
    const usable = defaults.find(d => d.r.active !== 'false' && d.r.inactive !== 'true'
      && !(d.iface && ifaceByName.get(d.iface)?.running === 'false'))
    const shown = usable ?? defaults[0]
    out.push({
      list, mark, passthrough: m.passthrough !== 'false',
      wan: shown ? (shown.iface ? wanLabel(ifaceByName.get(shown.iface), shown.iface) : (shown.r.gateway || mark)) : null,
      active: !!usable,
    })
  }
  return out
}

export function resolveJalur(ip: string, lists: ListRanges, rules: MarkRule[]): Pick<ClientView, 'jalur' | 'jalurList' | 'jalurConflict' | 'jalurFallback'> {
  const n = ipToInt(ip)
  const normal = { jalur: JALUR_UTAMA, jalurList: null, jalurConflict: [] as string[], jalurFallback: false }
  if (n === null) return normal

  // Evaluasi berurutan seperti router: rule passthrough=no menghentikan; passthrough=yes boleh ditimpa rule berikutnya.
  const matched: MarkRule[] = []
  for (const r of rules) {
    if (!lists.get(r.list)?.some(x => n >= x.first && n <= x.last)) continue
    matched.push(r)
    if (!r.passthrough) break
  }
  if (!matched.length) return normal

  const win = matched[matched.length - 1]
  const names = [...new Set(matched.map(r => r.wan ?? r.mark))]
  const conflict = names.length > 1 ? names : []
  const label = win.wan ?? win.mark
  if (!win.active) return { jalur: `${JALUR_UTAMA} · fallback (${label} down)`, jalurList: win.list, jalurConflict: conflict, jalurFallback: true }
  return { jalur: label, jalurList: win.list, jalurConflict: conflict, jalurFallback: false }
}

// ---------- Klien (ARP + DHCP) ----------

export interface ClientInputs {
  arp: RosRow[]
  leases: RosRow[]
  addressList: RosRow[]
  markRules: MarkRule[]
  subnets: SubnetDef[]
  routerIps: Set<string>
  roleByInterface: Map<string, InterfaceRole>
}

export function buildClients(inp: ClientInputs): ClientView[] {
  const lists = buildListRanges(inp.addressList)
  const byIp = new Map<string, ClientView>()

  for (const a of inp.arp) {
    if (a.invalid === 'true' || !a['mac-address'] || !isIPv4(a.address)) continue
    if (inp.roleByInterface.get(a.interface || '') === 'WAN') continue
    if (inp.routerIps.has(a.address)) continue
    byIp.set(a.address, {
      ip: a.address, mac: a['mac-address']!, hostname: '', interface: a.interface || '',
      online: a.complete === undefined ? true : a.complete === 'true',
      sources: ['arp'], dhcpStatus: null, dhcpStatic: null, dhcpServer: null,
      lastSeen: null, comment: a.comment || '',
      jalur: '', jalurList: null, jalurConflict: [], jalurFallback: false,
    })
  }

  for (const l of inp.leases) {
    if (l.disabled === 'true') continue
    const ip = l['active-address'] || l.address
    if (!isIPv4(ip) || inp.routerIps.has(ip)) continue
    let c = byIp.get(ip)
    if (!c) {
      c = {
        ip, mac: l['active-mac-address'] || l['mac-address'] || '', hostname: '', interface: '',
        online: false, sources: [], dhcpStatus: null, dhcpStatic: null, dhcpServer: null,
        lastSeen: null, comment: '', jalur: '', jalurList: null, jalurConflict: [], jalurFallback: false,
      }
      byIp.set(ip, c)
    }
    c.sources.push('dhcp')
    if (!c.mac) c.mac = l['active-mac-address'] || l['mac-address'] || ''
    c.hostname = l['host-name'] || c.hostname
    c.dhcpStatus = l.status || null
    c.dhcpStatic = l.dynamic !== 'true'
    c.dhcpServer = l.server || null
    c.lastSeen = l['last-seen'] || null
    if (l.comment) c.comment = l.comment
  }

  const out: ClientView[] = []
  for (const c of byIp.values()) {
    if (!c.interface) c.interface = findSubnet(c.ip, inp.subnets)?.interface || ''
    Object.assign(c, resolveJalur(c.ip, lists, inp.markRules))
    out.push(c)
  }
  return out
}

export function groupClients(clients: ClientView[], subnets: SubnetDef[], commentByInterface: Map<string, string>) {
  const views = new Map<string, SubnetView>()
  for (const s of subnets) {
    views.set(s.cidr.cidr, {
      cidr: s.cidr.cidr, interface: s.interface,
      interfaceComment: commentByInterface.get(s.interface) || '',
      routerAddress: s.routerAddress, clients: [], online: 0, total: 0,
    })
  }
  const unassigned: ClientView[] = []
  for (const c of clients) {
    const s = findSubnet(c.ip, subnets)
    if (!s) { unassigned.push(c); continue }
    const v = views.get(s.cidr.cidr)!
    v.clients.push(c)
    v.total++
    if (c.online) v.online++
  }
  const byIp = (a: ClientView, b: ClientView) => (ipToInt(a.ip) ?? 0) - (ipToInt(b.ip) ?? 0)
  for (const v of views.values()) v.clients.sort(byIp)
  unassigned.sort(byIp)
  return { subnets: [...views.values()], unassigned }
}

export function summarize(clients: ClientView[]) {
  const perJalur: Record<string, number> = {}
  let online = 0
  for (const c of clients) {
    if (c.online) online++
    perJalur[c.jalur] = (perJalur[c.jalur] || 0) + 1
  }
  return { total: clients.length, online, perJalur }
}

// ---------- Setting ping per WAN (dibaca dari router) ----------

export interface WanPingSetup {
  name: string
  /** IP WAN yang dipakai sebagai sumber ping. */
  srcAddress: string
  gateway: string | null
  /** Routing table/mark khusus WAN ini; null = tabel main. */
  routingTable: string | null
}

/**
 * Tentukan cara mem-ping lewat satu WAN dari konfigurasi router:
 * - IP sumber = IP aktif pertama di interface WAN.
 * - Tabel routing = route default (0.0.0.0/0) non-main yang keluar lewat WAN ini, atau rule routing
 *   dengan src-address = IP WAN. Tanpa itu, hanya WAN yang route default `main`-nya terbaik (distance terkecil)
 *   yang bisa diukur; WAN lain dikembalikan null karena ping-nya akan keluar lewat ISP yang salah.
 */
export function resolveWanPing(name: string, addresses: RosRow[], routes: RosRow[], rules: RosRow[]): WanPingSetup | null {
  const addrs = (activeAddressesByInterface(addresses).get(name) || []).map(a => ({ ip: a.split('/')[0], cidr: parseCidr(a) })).filter(a => isIPv4(a.ip))
  if (!addrs.length) return null

  const viaThisWan = (r: RosRow) => {
    const gw = r.gateway || ''
    if (gw === name || (r['immediate-gw'] || '').endsWith(`%${name}`)) return true
    const n = ipToInt(gw.split('%')[0])
    return n !== null && addrs.some(a => a.cidr && n >= a.cidr.first && n <= a.cidr.last)
  }
  const tableOf = (r: RosRow) => r['routing-table'] || r['routing-mark'] || 'main'
  const defaults = routes.filter(r => r['dst-address'] === '0.0.0.0/0' && r.disabled !== 'true' && viaThisWan(r))
  const gateway = defaults.map(r => (r.gateway || '').split('%')[0]).find(g => isIPv4(g)) || null
  // beberapa IP di satu interface: pakai yang satu subnet dengan gateway (kalau tidak ada, IP pertama)
  const gwN = gateway ? ipToInt(gateway) : null
  const src = (gwN !== null ? addrs.find(a => a.cidr && gwN >= a.cidr.first && gwN <= a.cidr.last) : undefined)?.ip || addrs[0].ip

  const custom = defaults.find(r => tableOf(r) !== 'main')
  if (custom) return { name, srcAddress: src, gateway, routingTable: tableOf(custom) }

  const rule = rules.find(r => r.disabled !== 'true' && r.table && r.table !== 'main' && (r['src-address'] || '').split('/')[0] === src)
  if (rule) return { name, srcAddress: src, gateway, routingTable: rule.table! }

  // route default main lewat WAN ini: hanya valid kalau ini yang terbaik (distance terkecil) di tabel main
  const mainDefaults = routes.filter(r => r['dst-address'] === '0.0.0.0/0' && r.disabled !== 'true' && tableOf(r) === 'main')
  const best = Math.min(...mainDefaults.map(r => Number(r.distance) || 1))
  const mine = defaults.find(r => tableOf(r) === 'main' && (Number(r.distance) || 1) === best)
  if (mine) return { name, srcAddress: src, gateway, routingTable: null }
  return null
}

// ---------- Interface view ----------

export function buildInterfaceViews(
  interfaces: RosRow[],
  addresses: RosRow[],
  wanMembers: Set<string>,
  traffic: Map<string, { rx: number; tx: number }>,
): InterfaceView[] {
  const addrMap = activeAddressesByInterface(addresses)
  const num = (v: string | undefined) => (v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v))
  const views = interfaces.map((i): InterfaceView => {
    const name = i.name || ''
    const addrs = addrMap.get(name) || []
    const running = i.running === 'true'
    const disabled = i.disabled === 'true'
    const t = traffic.get(name)
    return {
      id: i['.id'] || name, name, comment: i.comment || '', type: i.type || '',
      role: interfaceRole(i, wanMembers, addrs.length > 0),
      running, disabled, addresses: addrs,
      rxBps: running && !disabled ? (t?.rx ?? null) : null,
      txBps: running && !disabled ? (t?.tx ?? null) : null,
      rxBytes: num(i['rx-byte']), txBytes: num(i['tx-byte']),
      linkDowns: num(i['link-downs']), lastLinkUp: i['last-link-up-time'] || null,
      rxErrors: num(i['rx-error']), txErrors: num(i['tx-error']),
      rxDrops: num(i['rx-drop']), txDrops: num(i['tx-drop']),
    }
  })
  const order: Record<InterfaceRole, number> = { WAN: 0, LAN: 1, LAINNYA: 2 }
  return views.sort((a, b) => order[a.role] - order[b.role] || naturalCompare(a.name, b.name))
}
