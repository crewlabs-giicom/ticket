# External API — Integrasi Ticket per Project

Dokumentasi ini untuk sistem/aplikasi lain yang ingin berintegrasi dengan ticketing ini: membuat ticket, menambahkan komentar/diskusi, menutup ticket, dan menerima notifikasi realtime lewat webhook.

Versi in-app dari dokumentasi ini tersedia di halaman `/api-docs` (menu sidebar "Dokumentasi API").

## Autentikasi

Setiap sistem eksternal yang mau berintegrasi harus **didaftarkan** terlebih dahulu di project yang ingin diaksesnya. Satu sistem terdaftar hanya bisa mengakses **satu project** — API key yang didapat hanya berlaku untuk project tempat sistem itu didaftarkan.

Semua endpoint eksternal diautentikasi lewat header:

```
X-API-Key: <api_key_sistem>
```

### Mendaftarkan sistem & mendapatkan API key

1. Login sebagai admin.
2. Buka halaman project → tab **Integrasi API** → **Daftarkan Sistem** (memanggil `POST /api/projects/{id}/registered-systems`) — isi nama sistem, deskripsi opsional, dan webhook URL jika perlu menerima notifikasi (lihat bagian Webhook di bawah).
3. `api_key` (dan `webhook_secret` jika webhook URL diisi) hanya ditampilkan **sekali** saat pendaftaran — simpan dengan aman. Regenerate lewat tombol **Regenerate Key** akan langsung menggantikan key lama (key lama langsung tidak berlaku).

Jika key tidak valid → `401 Unauthorized`. Jika sistem dinonaktifkan → `403 Forbidden` ("Sistem tidak aktif"). Jika project sedang nonaktif → `403 Forbidden` ("Project tidak aktif").

Semua request POST harus menyertakan header `Content-Type: application/json` — kecuali endpoint upload file yang memakai `multipart/form-data`.

## 0. Upload File (untuk attachment)

```
POST /api/external/upload
```

`attachments` di Create Ticket dan Comment hanya menerima **metadata** file, bukan file binary-nya. Untuk melampirkan file sungguhan, upload dulu file-nya lewat endpoint ini (multipart form-data, field `file`), lalu sertakan metadata hasilnya di array `attachments` saat memanggil Create Ticket atau Comment.

- Tipe file diizinkan: gambar (jpeg/png/gif/webp/svg), pdf, dokumen Office, zip, txt/csv.
- Maksimal ukuran: 10MB.
- Gambar otomatis di-resize maksimal 1920px dan dikonversi ke JPEG kualitas 80.

```bash
curl -X POST https://ticketing.example.com/api/external/upload \
  -H "X-API-Key: <api_key>" \
  -F "file=@screenshot.png"
```

### Contoh response (200)

```json
{
  "success": true,
  "data": {
    "filename": "ticket/4_it_infrastructure/20260813/1755085000-ab12cd.jpg",
    "original_name": "screenshot.png",
    "mime_type": "image/jpeg",
    "size": 84213
  }
}
```

Field `data` ini yang lalu dimasukkan apa adanya sebagai salah satu elemen array `attachments`:

```json
{ "title": "...", "created_by_email": "...", "attachments": [ { "filename": "ticket/4_it_infrastructure/20260813/1755085000-ab12cd.jpg", "original_name": "screenshot.png", "mime_type": "image/jpeg", "size": 84213 } ] }
```

### Error

| Status | Penyebab |
|---|---|
| 400 | Tidak ada file dikirim, tipe file tidak diizinkan, atau ukuran > 10MB |
| 401 | API key kosong/invalid |
| 403 | Project nonaktif |

## 1. Create Ticket

```
POST /api/external/tickets
```

Field request **sama persis** dengan endpoint internal (`POST /api/tickets`) yang dipakai sistem ticketing sendiri — ini menjamin ticket yang dibuat lewat API terlihat identik dengan ticket yang dibuat lewat UI. Satu-satunya perbedaan: `project_id` tidak dikirim di body (ditentukan dari project tempat sistem terdaftar), dan pengganti sesi login adalah `created_by_email`.

| Field | Wajib | Tipe | Keterangan |
|---|---|---|---|
| `title` | ya | string | Judul ticket |
| `created_by_email` | ya | string | Email user yang sudah terdaftar & aktif di sistem, jadi pembuat ticket |
| `description` | tidak | string | Deskripsi ticket |
| `priority_id` | tidak | number | Default: priority dengan `order_index` terkecil |
| `status_id` | tidak | number | Default: status dengan `order_index` terkecil |
| `assigned_to` | tidak | number | User id yang ditugaskan |
| `due_date` | tidak | string (`YYYY-MM-DD HH:mm:ss`) | Default: dihitung dari SLA priority |
| `task_id` | tidak | number | Relasi ke task terkait |
| `subsystem` | tidak | string | |
| `system_menu_id` | tidak | number | |
| `participants` | tidak | number[] | User id yang diundang ke ticket |
| `attachments` | tidak | array | `{ filename, original_name, mime_type, size }[]` — hasil dari `POST /api/external/upload` |

### Contoh request

```bash
curl -X POST https://ticketing.example.com/api/external/tickets \
  -H "X-API-Key: <api_key>" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Pembayaran gagal diproses",
    "description": "User melaporkan error saat checkout",
    "created_by_email": "integrasi@partner.com"
  }'
```

### Contoh response (200)

```json
{
  "success": true,
  "data": {
    "id": 123,
    "ticket_number": "TKT-0123",
    "title": "Pembayaran gagal diproses",
    "project_id": 4,
    "priority_id": 2,
    "status_id": 1,
    "created_by": 7,
    "assigned_to": null,
    "due_date": "2026-08-14 10:00:00",
    "resolved_at": null,
    "created_at": "2026-08-13 10:00:00"
  }
}
```

### Error

| Status | Penyebab |
|---|---|
| 400 | `title`/`created_by_email` kosong, atau `created_by_email` tidak ditemukan/tidak aktif |
| 401 | Header `X-API-Key` kosong atau tidak valid |
| 403 | Project nonaktif |

## 2. Comment / Discuss

```
POST /api/external/tickets/{id}/comments
```

| Field | Wajib | Tipe | Keterangan |
|---|---|---|---|
| `message` | ya | string | Isi komentar |
| `author_email` | ya | string | Email user pengirim, harus sudah terdaftar & aktif |
| `is_internal` | tidak | boolean | Default `false` (komentar customer-facing, memicu notifikasi ke creator/assignee/participants) |
| `attachments` | tidak | array | `{ filename, original_name, mime_type, size }[]` — hasil dari `POST /api/external/upload` |

```bash
curl -X POST https://ticketing.example.com/api/external/tickets/123/comments \
  -H "X-API-Key: <api_key>" \
  -H "Content-Type: application/json" \
  -d '{"message":"Update: sudah kami cek di sisi kami","author_email":"integrasi@partner.com"}'
```

### Error

| Status | Penyebab |
|---|---|
| 400 | `message`/`author_email` kosong, atau `author_email` tidak ditemukan |
| 401 | API key kosong/invalid |
| 403 | Ticket bukan milik project tempat sistem ini terdaftar, atau sistem/project nonaktif |
| 404 | Ticket tidak ditemukan |

## 3. Action Closed

```
POST /api/external/tickets/{id}/close
```

"Closed" bukan status khusus — sistem ini memakai status apa pun yang ditandai `is_resolved = 1`. Jika `status_id` tidak dikirim, endpoint otomatis memakai status resolved pertama.

| Field | Wajib | Tipe | Keterangan |
|---|---|---|---|
| `status_id` | tidak | number | Harus status dengan `is_resolved = 1`, kalau tidak dikirim dipilih otomatis |
| `closed_by_email` | tidak | string | Email user yang tercatat menutup ticket (untuk activity log) |
| `resolution_type` | tidak | string | `fixed` atau `mismatch_requirement` |

```bash
curl -X POST https://ticketing.example.com/api/external/tickets/123/close \
  -H "X-API-Key: <api_key>" \
  -H "Content-Type: application/json" \
  -d '{"closed_by_email":"integrasi@partner.com","resolution_type":"fixed"}'
```

### Error

| Status | Penyebab |
|---|---|
| 400 | `status_id` dikirim tapi bukan status `is_resolved=1`, `resolution_type` bukan salah satu nilai yang valid, `closed_by_email` tidak ditemukan, atau tidak ada status resolved tersedia sama sekali |
| 401 | API key kosong/invalid |
| 403 | Ticket bukan milik project tempat sistem ini terdaftar, atau sistem/project nonaktif |
| 404 | Ticket tidak ditemukan |

## 4. List Ticket

```
GET /api/external/tickets
```

Mengembalikan daftar ticket milik project tempat sistem ini terdaftar (otomatis di-scope by project, tidak perlu kirim `project_id`).

| Query param | Wajib | Tipe | Keterangan |
|---|---|---|---|
| `status_id` / `status_ids` | tidak | number / comma-separated | Filter status |
| `priority_id` / `priority_ids` | tidak | number / comma-separated | Filter priority |
| `search` | tidak | string | Cari di `title` atau `ticket_number` |
| `date_from` / `date_to` | tidak | string (`YYYY-MM-DD`) | Filter rentang `created_at` |
| `created_by_email` | tidak | string | Filter ticket yang dibuat email tsb |
| `mine_email` | tidak | string | Filter ticket yang dibuat **atau** yang user (email) ini jadi participant-nya — `(created_by = email) OR (email ada di ticket_participants)` |
| `extended` | tidak | `1` | Kalau `1`, cuma tampilkan ticket yang due date-nya pernah diperpanjang |
| `viewer_email` | tidak | string | Kalau diisi (dan email-nya terdaftar & aktif), setiap ticket dapat field `has_unread_response` — `true` kalau ada komentar customer-facing baru yang belum ditandai dibaca oleh user ini (lihat [6. Mark Ticket as Read](#6-mark-ticket-as-read)). Kalau kosong/tidak ketemu, selalu `false`. |
| `sort_by` | tidak | string | `created_at` (default), `due_date`, `ticket_number`, `priority_id`, `status_id` |
| `sort_dir` | tidak | string | `asc`/`desc` (default `desc`) |
| `page` | tidak | number | Default `1` |
| `limit` | tidak | number | Default `50`, maksimal `200` |

```bash
curl -X GET "https://ticketing.example.com/api/external/tickets?status_id=1&page=1&limit=20" \
  -H "X-API-Key: <api_key>"
```

### Contoh response (200)

```json
{
  "success": true,
  "data": [
    {
      "id": 123,
      "ticket_number": "TKT-0123",
      "title": "Pembayaran gagal diproses",
      "status_id": 1,
      "status_name": "Open",
      "priority_id": 2,
      "priority_name": "High",
      "created_by_name": "Budi",
      "created_by_email": "integrasi@partner.com",
      "response_count": 2,
      "attachment_count": 0,
      "system_menu_name": "Master COA",
      "has_unread_response": false,
      "created_at": "2026-08-13 10:00:00"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 50,
  "totalPages": 1
}
```

### Error

| Status | Penyebab |
|---|---|
| 401 | API key kosong/invalid |
| 403 | Sistem atau project nonaktif |

## 5. Detail Ticket

```
GET /api/external/tickets/{id}
```

Mengembalikan detail 1 ticket beserta komentar (`responses`, hanya yang customer-facing / `is_internal = 0`) dan `attachments`. Menolak akses (`403`) kalau ticket bukan milik project tempat sistem ini terdaftar.

| Query param | Wajib | Tipe | Keterangan |
|---|---|---|---|
| `viewer_email` | tidak | string | Sama seperti di List Ticket — isi `has_unread_response` untuk user ini. |

```bash
curl -X GET "https://ticketing.example.com/api/external/tickets/123?viewer_email=integrasi@partner.com" \
  -H "X-API-Key: <api_key>"
```

### Contoh response (200)

```json
{
  "success": true,
  "data": {
    "id": 123,
    "ticket_number": "TKT-0123",
    "title": "Pembayaran gagal diproses",
    "status_id": 1,
    "status_name": "Open",
    "system_menu_name": "Master COA",
    "has_unread_response": true,
    "responses": [
      { "id": 1, "message": "Update: sudah kami cek", "is_internal": 0, "user_name": "Support", "created_at": "2026-08-13 11:00:00", "attachments": [] }
    ],
    "attachments": []
  }
}
```

### Error

| Status | Penyebab |
|---|---|
| 401 | API key kosong/invalid |
| 403 | Ticket bukan milik project tempat sistem ini terdaftar, atau sistem/project nonaktif |
| 404 | Ticket tidak ditemukan |

## 6. Mark Ticket as Read

```
POST /api/external/tickets/{id}/read
```

Menandai semua komentar customer-facing pada ticket ini sebagai sudah dibaca oleh `viewer_email`, sehingga `has_unread_response` untuk user tsb kembali `false` sampai ada komentar baru. Berguna dipanggil begitu sistem eksternal menampilkan halaman detail ticket ke usernya.

| Field | Wajib | Tipe | Keterangan |
|---|---|---|---|
| `viewer_email` | ya | string | Email user yang sudah terdaftar & aktif |

```bash
curl -X POST https://ticketing.example.com/api/external/tickets/123/read \
  -H "X-API-Key: <api_key>" \
  -H "Content-Type: application/json" \
  -d '{"viewer_email":"integrasi@partner.com"}'
```

### Error

| Status | Penyebab |
|---|---|
| 400 | `viewer_email` kosong, atau tidak ditemukan/tidak aktif |
| 401 | API key kosong/invalid |
| 403 | Ticket bukan milik project tempat sistem ini terdaftar, atau sistem/project nonaktif |
| 404 | Ticket tidak ditemukan |

## 7. Get Metadata (Status & Priority)

```
GET /api/external/meta
```

Mengembalikan daftar status dan priority yang aktif di sistem ticketing (master data global, tidak di-scope per project) — dipakai untuk mengisi dropdown filter di sistem eksternal tanpa hardcode ID.

```bash
curl -X GET https://ticketing.example.com/api/external/meta \
  -H "X-API-Key: <api_key>"
```

### Contoh response (200)

```json
{
  "success": true,
  "data": {
    "statuses": [
      { "id": 1, "name": "Open", "color": "#6366f1", "order_index": 1, "is_resolved": 0 }
    ],
    "priorities": [
      { "id": 1, "name": "Low", "color": "#22c55e", "order_index": 1 }
    ]
  }
}
```

### Error

| Status | Penyebab |
|---|---|
| 401 | API key kosong/invalid |
| 403 | Sistem atau project nonaktif |

## 8. Get System Menus

```
GET /api/external/system-menus
```

Mengembalikan daftar menu (`system_menus`) yang berlaku untuk project tempat sistem ini terdaftar — gabungan menu yang di-scope khusus project itu (`project_id` sesuai) dan menu global (`project_id` kosong). Dipakai untuk mengisi dropdown "Menu" saat membuat ticket (`system_menu_id`, lihat [1. Create Ticket](#1-create-ticket)).

```bash
curl -X GET https://ticketing.example.com/api/external/system-menus \
  -H "X-API-Key: <api_key>"
```

### Contoh response (200)

```json
{
  "success": true,
  "data": [
    { "id": 5, "module": "coa", "type": "master", "name": "Master COA", "order_index": 1 },
    { "id": 8, "module": "complain", "type": "transaction", "name": "Complain", "order_index": 2 }
  ]
}
```

### Error

| Status | Penyebab |
|---|---|
| 401 | API key kosong/invalid |
| 403 | Sistem atau project nonaktif |

## 9. Create User (Auto-provision)

```
POST /api/external/users
```

Membuat user baru di ticketing (`role=customer`) untuk keperluan auto-provisioning — dipakai saat sistem eksternal ingin membuat ticket atas nama email yang belum terdaftar sebagai user ticketing, tapi sudah diverifikasi valid di sisi sistem eksternal (mis. lewat HRIS). **Idempotent**: kalau email sudah ada, endpoint ini mengembalikan user yang sudah ada (bukan error 409).

User yang dibuat lewat endpoint ini diberi password acak (hash) — tidak dimaksudkan untuk login manual ke ticketing, cuma jadi pemilik/participant ticket.

| Field | Wajib | Tipe | Keterangan |
|---|---|---|---|
| `name` | ya | string | Nama user |
| `email` | ya | string | Email user (dipakai sebagai unique key) |

```bash
curl -X POST https://ticketing.example.com/api/external/users \
  -H "X-API-Key: <api_key>" \
  -H "Content-Type: application/json" \
  -d '{"name":"Budi Santoso","email":"budi@partner.com"}'
```

### Contoh response (200)

```json
{
  "success": true,
  "data": { "id": 55, "name": "Budi Santoso", "email": "budi@partner.com", "role": "customer" }
}
```

### Error

| Status | Penyebab |
|---|---|
| 400 | `name`/`email` kosong |
| 401 | API key kosong/invalid |
| 403 | Sistem atau project nonaktif |

## Webhook

Webhook URL & secret diatur **per sistem terdaftar** (bukan per project), diisi saat mendaftarkan sistem atau lewat tombol **Edit** di tab Integrasi API project. Saat sebuah event ticket terjadi di suatu project, ticketing mengirim POST ke webhook URL **semua sistem aktif** yang terdaftar pada project itu dan subscribe event tersebut — bukan cuma sistem yang memicu aksinya. Jadi kalau ada 2 sistem terdaftar untuk project yang sama, keduanya bisa menerima notifikasi yang sama.

`webhook_secret` **hanya tampil sekali**: saat sistem pertama kali didaftarkan dengan webhook URL terisi, saat webhook URL diisi belakangan lewat Edit (padahal sebelumnya kosong), atau lewat tombol **Regenerate Secret**.

### Event yang tersedia

- `ticket.created`
- `ticket.commented`
- `ticket.closed`
- `ticket.status_changed`

### Format payload

```json
{
  "event": "ticket.created",
  "data": { "...": "isi bergantung event, umumnya row ticket" },
  "timestamp": "2026-08-13T10:00:00.000Z"
}
```

### Verifikasi signature

Setiap request webhook menyertakan header `X-Webhook-Signature`, yaitu HMAC-SHA256 dari body JSON (persis seperti dikirim) menggunakan `webhook_secret` milik sistem terdaftar tersebut.

```js
const crypto = require('crypto')

function isValidSignature(rawBody, signatureHeader, secret) {
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader))
}
```

> Gunakan raw request body (belum di-parse) saat menghitung HMAC agar hasilnya cocok.

### Catatan

- Tidak ada retry otomatis. Jika endpoint penerima gagal merespons, pengiriman dianggap gagal dan dicatat di tabel `webhook_deliveries` (untuk audit internal, tidak diekspos lewat API).
- Pastikan endpoint penerima merespons cepat (di bawah beberapa detik) karena tidak ada mekanisme antrian di sisi pengirim.

## Integrasi untuk sistem pelapor (mis. Dementer)

### Membatasi akses per user: `enforce_viewer`

Secara bawaan API key boleh membaca semua ticket di project-nya. Sistem yang meneruskan permintaan end-user **wajib** mengirim `enforce_viewer=1`: hanya creator, assignee, atau participant yang lolos, selain itu `403`.

| Endpoint | Identitas user | Letak `enforce_viewer` |
|---|---|---|
| `GET /api/external/tickets/{id}` | `viewer_email` | query |
| `GET /api/external/tickets/{id}/responses` | `viewer_email` | query |
| `POST /api/external/tickets/{id}/comments` | `author_email` | body (catatan internal diabaikan) |
| `POST /api/external/tickets/{id}/close` | `closed_by_email` | body |
| `POST /api/external/tickets/{id}/read` | `viewer_email` | body |

### Pesan per halaman

`GET /api/external/tickets/{id}/responses?after_id=&before_id=&limit=` — `after_id` hanya pesan baru, `before_id` pesan lebih lama, tanpa keduanya = pesan terakhir (`limit` bawaan 30, maks 100). Balasan: `{ ticket, responses, has_more }`. Catatan internal tidak pernah ikut.

### Balasan belum dibaca

`GET /api/external/tickets/unread?mine_email=` → `{ total, tickets: [{ id, ticket_number, title, unread_count }] }`.

### Tambahan pada daftar ticket

Filter `is_resolved=0|1`, urutan `sort_by=updated_at`, dan field `last_response_message`, `last_response_at`.

Webhook `ticket.commented` kini membawa `response_id`.
