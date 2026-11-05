import mysql from 'mysql2/promise'

let pool: mysql.Pool | null = null

export function getDb(): mysql.Pool {
  if (pool) return pool
  pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'ticketing',
    waitForConnections: true,
    connectionLimit: 10,
    timezone: '+07:00',
    dateStrings: true,
  })
  // Set session timezone on every new connection so NOW() returns WIB time
  pool.on('connection', (conn) => {
    conn.query("SET time_zone = '+07:00'")
  })
  initDb()
  return pool
}

async function initDb() {
  const db = pool!
  try {
    await migrate(db)
    await seed(db)
  } catch (err) {
    console.error('[DB] initDb failed:', err)
  }
}

/**
 * Ensures a real, enforced foreign key with the given ON DELETE rule exists on (table.column).
 * Needed because some earlier migrations used the column-level `REFERENCES` shorthand, which
 * MySQL parses but never actually enforces — leaving orphaned rows behind on delete instead of
 * cascading/nulling them. Safe to re-run: no-ops once the constraint is already correct.
 */
async function ensureCascadeFk(db: mysql.Pool, table: string, column: string, refTable: string, rule: 'CASCADE' | 'SET NULL') {
  const dbName = process.env.DB_NAME || 'ticketing'
  const [rows] = await db.execute(
    `SELECT rc.CONSTRAINT_NAME, rc.DELETE_RULE
     FROM information_schema.REFERENTIAL_CONSTRAINTS rc
     JOIN information_schema.KEY_COLUMN_USAGE kcu
       ON kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME AND kcu.TABLE_SCHEMA = rc.CONSTRAINT_SCHEMA
     WHERE rc.CONSTRAINT_SCHEMA = ? AND rc.TABLE_NAME = ? AND kcu.COLUMN_NAME = ? AND kcu.REFERENCED_TABLE_NAME = ?`,
    [dbName, table, column, refTable]
  ) as any[]
  const existing = (rows as any[])[0]
  if (existing && existing.DELETE_RULE === rule) return

  if (existing) {
    await db.execute(`ALTER TABLE ${table} DROP FOREIGN KEY ${existing.CONSTRAINT_NAME}`).catch(() => {})
  }
  const constraintName = `fk_${table}_${column}_cascade`
  await db.execute(
    `ALTER TABLE ${table} ADD CONSTRAINT ${constraintName} FOREIGN KEY (${column}) REFERENCES ${refTable}(id) ON DELETE ${rule}`
  ).catch(() => {})
}

async function migrate(db: mysql.Pool) {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      role ENUM('admin','staff','customer') NOT NULL DEFAULT 'staff',
      avatar VARCHAR(255),
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS projects (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      status ENUM('active','on_hold','completed') NOT NULL DEFAULT 'active',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `)
  // Add status column to existing databases that pre-date this migration
  await db.execute(`ALTER TABLE projects ADD COLUMN status ENUM('active','on_hold','completed') NOT NULL DEFAULT 'active'`).catch(() => {})
  await db.execute(`ALTER TABLE projects ADD COLUMN sort_order INT NOT NULL DEFAULT 0`).catch(() => {})

  await db.execute(`
    CREATE TABLE IF NOT EXISTS priorities (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      color VARCHAR(20) NOT NULL DEFAULT '#6366f1',
      order_index INT NOT NULL DEFAULT 0,
      sla_hours INT NOT NULL DEFAULT 24,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_statuses (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      color VARCHAR(20) NOT NULL DEFAULT '#6366f1',
      order_index INT NOT NULL DEFAULT 0,
      is_resolved TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS tickets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ticket_number VARCHAR(20) UNIQUE NOT NULL,
      title VARCHAR(500) NOT NULL,
      description TEXT,
      project_id INT NOT NULL,
      priority_id INT NOT NULL,
      status_id INT NOT NULL,
      created_by INT NOT NULL,
      assigned_to INT,
      due_date DATETIME,
      sla_breached TINYINT(1) NOT NULL DEFAULT 0,
      resolved_at DATETIME,
      closed_at DATETIME,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (priority_id) REFERENCES priorities(id),
      FOREIGN KEY (status_id) REFERENCES ticket_statuses(id),
      FOREIGN KEY (created_by) REFERENCES users(id),
      FOREIGN KEY (assigned_to) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_responses (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ticket_id INT NOT NULL,
      user_id INT NOT NULL,
      message TEXT NOT NULL,
      is_internal TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_attachments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ticket_id INT,
      response_id INT,
      filename VARCHAR(255) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(100),
      size INT,
      uploaded_by INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (response_id) REFERENCES ticket_responses(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS task_attachments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      task_id INT NOT NULL,
      task_comment_id INT NULL,
      filename VARCHAR(255) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(100),
      size INT,
      uploaded_by INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (task_comment_id) REFERENCES task_comments(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      type VARCHAR(50) NOT NULL DEFAULT 'info',
      ticket_id INT,
      task_id INT,
      is_read TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (ticket_id) REFERENCES tickets(id),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS menus (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      path VARCHAR(255) NOT NULL,
      icon VARCHAR(100) NOT NULL DEFAULT 'i-heroicons-home',
      order_index INT NOT NULL DEFAULT 0,
      role VARCHAR(50) NOT NULL DEFAULT 'all',
      is_active TINYINT(1) NOT NULL DEFAULT 1
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS system_menus (
      id INT AUTO_INCREMENT PRIMARY KEY,
      module VARCHAR(100) NOT NULL,
      type ENUM('master','transaction','report') NULL,
      name VARCHAR(200) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      order_index INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await db.execute(`ALTER TABLE system_menus ADD COLUMN project_id INT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE system_menus ADD CONSTRAINT fk_sysmenu_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL`).catch(() => {})

  await db.execute(`
    CREATE TABLE IF NOT EXISTS project_members (
      project_id INT NOT NULL,
      user_id INT NOT NULL,
      project_role ENUM('admin','member') NOT NULL DEFAULT 'member',
      PRIMARY KEY (project_id, user_id),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `)
  await db.execute(`ALTER TABLE project_members ADD COLUMN IF NOT EXISTS project_role ENUM('admin','member') NOT NULL DEFAULT 'member'`).catch(() => {})

  await db.execute(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INT AUTO_INCREMENT PRIMARY KEY,
      project_id INT NOT NULL,
      title VARCHAR(500) NOT NULL,
      description TEXT,
      status ENUM('backlog','todo','in_progress','review','done') NOT NULL DEFAULT 'backlog',
      position INT NOT NULL DEFAULT 0,
      assigned_to INT,
      created_by INT NOT NULL,
      due_date DATETIME,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_to) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_links (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ticket_id INT NOT NULL,
      referenced_ticket_id INT NOT NULL,
      relation_type ENUM('recurring','duplicate') NOT NULL DEFAULT 'recurring',
      note TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (referenced_ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ticket_id INT NOT NULL,
      sender_id INT NOT NULL,
      message TEXT NOT NULL,
      read_at DATETIME,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_message_attachments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      message_id INT NOT NULL,
      filename VARCHAR(255) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(100),
      size INT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (message_id) REFERENCES ticket_messages(id) ON DELETE CASCADE
    )
  `)

  // Allow message to be empty (when only attachments sent)
  try { await db.execute(`ALTER TABLE ticket_messages MODIFY COLUMN message TEXT NULL`) } catch {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_chat_transcripts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ticket_id INT NOT NULL UNIQUE,
      transcript JSON NOT NULL,
      message_count INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
    )
  `)

  // Add system_menu_id to tickets and tasks if not present
  try { await db.execute(`ALTER TABLE tickets ADD COLUMN system_menu_id INT NULL REFERENCES system_menus(id)`) } catch {}
  try { await db.execute(`ALTER TABLE tasks ADD COLUMN system_menu_id INT NULL REFERENCES system_menus(id)`) } catch {}

  // Task time tracking
  await db.execute(`
    CREATE TABLE IF NOT EXISTS task_timelogs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      task_id INT NOT NULL,
      user_id INT NOT NULL,
      started_at DATETIME NOT NULL,
      stopped_at DATETIME,
      duration_seconds INT,
      note VARCHAR(500),
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_tl_task (task_id)
    )
  `)

  // Ticket time tracking
  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_timelogs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ticket_id INT NOT NULL,
      user_id INT NOT NULL,
      started_at DATETIME NOT NULL,
      stopped_at DATETIME,
      duration_seconds INT,
      note VARCHAR(500),
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_ttl_ticket (ticket_id)
    )
  `)

  // Close zombie ticket timelogs (> 12 hours open)
  try {
    await db.execute(
      `UPDATE ticket_timelogs SET stopped_at = NOW(), duration_seconds = TIMESTAMPDIFF(SECOND, started_at, NOW()) WHERE stopped_at IS NULL AND started_at < DATE_SUB(NOW(), INTERVAL 12 HOUR)`
    )
  } catch {}

  // Add completed_at to tasks (for lifecycle SLA)
  try { await db.execute(`ALTER TABLE tasks ADD COLUMN completed_at DATETIME NULL`) } catch {}
  // Add is_archived for auto-archive feature
  try { await db.execute(`ALTER TABLE tasks ADD COLUMN is_archived TINYINT(1) NOT NULL DEFAULT 0`) } catch {}

  // Close zombie timelogs (> 12 hours open = likely abandoned)
  try {
    await db.execute(
      `UPDATE task_timelogs SET stopped_at = NOW(), duration_seconds = TIMESTAMPDIFF(SECOND, started_at, NOW()) WHERE stopped_at IS NULL AND started_at < DATE_SUB(NOW(), INTERVAL 12 HOUR)`
    )
  } catch {}

  // Add task_id and subsystem to tickets if not present
  try {
    await db.execute(`ALTER TABLE tickets ADD COLUMN task_id INT REFERENCES tasks(id)`)
  } catch {}
  try {
    await db.execute(`ALTER TABLE tickets ADD COLUMN subsystem VARCHAR(100)`)
  } catch {}
  // Add task_id to notifications if not present
  try {
    await db.execute(`ALTER TABLE notifications ADD COLUMN task_id INT, ADD CONSTRAINT fk_notif_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE`)
  } catch {}

  await db.execute(`
    CREATE TABLE IF NOT EXISTS task_checklist_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      task_id INT NOT NULL,
      title VARCHAR(500) NOT NULL,
      is_checked TINYINT(1) NOT NULL DEFAULT 0,
      order_index INT NOT NULL DEFAULT 0,
      created_by INT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS task_comments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      task_id INT NOT NULL,
      user_id INT NOT NULL,
      message TEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS activity_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      entity_type ENUM('ticket','task') NOT NULL,
      entity_id INT NOT NULL,
      action VARCHAR(100) NOT NULL,
      from_value VARCHAR(500),
      to_value VARCHAR(500),
      label VARCHAR(500) NOT NULL,
      user_id INT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_entity (entity_type, entity_id)
    )
  `)
  await db.execute(`ALTER TABLE activity_logs MODIFY COLUMN entity_type ENUM('ticket','task','request','prd','qc_form') NOT NULL`).catch(() => {})

  await db.execute(`
    CREATE TABLE IF NOT EXISTS user_pinned_tabs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      ticket_id INT NOT NULL,
      ticket_number VARCHAR(50) NOT NULL DEFAULT '',
      title VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_user_ticket (user_id, ticket_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS user_pinned_pages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      path VARCHAR(200) NOT NULL,
      label VARCHAR(200) NOT NULL DEFAULT '',
      icon VARCHAR(50) NOT NULL DEFAULT 'grid',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_user_page (user_id, path),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_participants (
      ticket_id INT NOT NULL,
      user_id INT NOT NULL,
      invited_by INT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (ticket_id, user_id),
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS task_participants (
      task_id INT NOT NULL,
      user_id INT NOT NULL,
      invited_by INT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (task_id, user_id),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS wishlists (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      user_id    INT NOT NULL,
      title      VARCHAR(255) NOT NULL DEFAULT 'Catatan',
      color      VARCHAR(20)  NOT NULL DEFAULT '#fef08a',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_wl_user (user_id)
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS wishlist_items (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      wishlist_id INT NOT NULL,
      content     TEXT NOT NULL,
      is_checked  TINYINT(1) NOT NULL DEFAULT 0,
      order_index INT NOT NULL DEFAULT 0,
      created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (wishlist_id) REFERENCES wishlists(id) ON DELETE CASCADE,
      INDEX idx_wli_wishlist (wishlist_id)
    )
  `)
  // Add pin columns to wishlists (safe to run multiple times)
  await db.execute(`ALTER TABLE wishlists ADD COLUMN IF NOT EXISTS is_pinned TINYINT(1) NOT NULL DEFAULT 0`).catch(() => {})
  await db.execute(`ALTER TABLE wishlists ADD COLUMN IF NOT EXISTS pin_x INT DEFAULT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE wishlists ADD COLUMN IF NOT EXISTS pin_y INT DEFAULT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE wishlists ADD COLUMN IF NOT EXISTS is_minimized TINYINT(1) NOT NULL DEFAULT 0`).catch(() => {})

  // === PRD / Request workflow ===

  await db.execute(`
    CREATE TABLE IF NOT EXISTS prds (
      id INT AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(500) NOT NULL,
      project_id INT NOT NULL,
      status ENUM('draft','in_review','approved','in_progress','done') NOT NULL DEFAULT 'draft',
      current_version_id INT NULL,
      created_by INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS prd_versions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      prd_id INT NOT NULL,
      version_number INT NOT NULL DEFAULT 1,
      background TEXT,
      goals TEXT,
      scope_in TEXT,
      scope_out TEXT,
      requirements TEXT,
      technical_approach TEXT,
      changelog TEXT,
      created_by INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (prd_id) REFERENCES prds(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `)

  // Add FK current_version_id after prd_versions exists
  await db.execute(`ALTER TABLE prds ADD CONSTRAINT fk_prd_current_version FOREIGN KEY (current_version_id) REFERENCES prd_versions(id) ON DELETE SET NULL`).catch(() => {})

  await db.execute(`
    CREATE TABLE IF NOT EXISTS prd_milestones (
      id INT AUTO_INCREMENT PRIMARY KEY,
      prd_id INT NOT NULL,
      prd_version_id INT NOT NULL,
      name VARCHAR(500) NOT NULL,
      due_date DATE,
      \`order\` INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (prd_id) REFERENCES prds(id) ON DELETE CASCADE,
      FOREIGN KEY (prd_version_id) REFERENCES prd_versions(id) ON DELETE CASCADE
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS requests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(500) NOT NULL,
      description TEXT,
      requester_id INT NOT NULL,
      project_id INT NOT NULL,
      urgency ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
      status ENUM('under_review','approved','in_progress','done','rejected','standalone') NOT NULL DEFAULT 'under_review',
      prd_id INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (requester_id) REFERENCES users(id),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (prd_id) REFERENCES prds(id) ON DELETE SET NULL,
      INDEX idx_req_prd (prd_id),
      INDEX idx_req_status (status)
    )
  `)

  // Extend tasks with PRD foreign keys
  await db.execute(`ALTER TABLE tasks ADD COLUMN prd_id INT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD COLUMN prd_version_id INT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD COLUMN milestone_id INT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD CONSTRAINT fk_task_prd FOREIGN KEY (prd_id) REFERENCES prds(id) ON DELETE SET NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD CONSTRAINT fk_task_prd_version FOREIGN KEY (prd_version_id) REFERENCES prd_versions(id) ON DELETE SET NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD CONSTRAINT fk_task_milestone FOREIGN KEY (milestone_id) REFERENCES prd_milestones(id) ON DELETE SET NULL`).catch(() => {})

  // Add Requests & PRDs menu items (idempotent)
  await db.execute(`INSERT INTO menus (name, path, icon, order_index, role) SELECT 'Requests','/requests','inbox',3,'all' WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path='/requests')`).catch(() => {})
  await db.execute(`INSERT INTO menus (name, path, icon, order_index, role) SELECT 'PRDs','/prds','document',4,'all' WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path='/prds')`).catch(() => {})

  // === QC (Quality Control) ===

  await db.execute(`
    CREATE TABLE IF NOT EXISTS qc_templates (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      created_by INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS qc_template_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      qc_template_id INT NOT NULL,
      item_name VARCHAR(500) NOT NULL,
      order_index INT NOT NULL DEFAULT 0,
      FOREIGN KEY (qc_template_id) REFERENCES qc_templates(id) ON DELETE CASCADE,
      INDEX idx_qcti_template (qc_template_id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS qc_forms (
      id INT AUTO_INCREMENT PRIMARY KEY,
      task_id INT NOT NULL,
      sequence INT NOT NULL DEFAULT 1,
      qc_template_id INT,
      status ENUM('active','completed','waiting_resubmit') NOT NULL DEFAULT 'active',
      created_by INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (qc_template_id) REFERENCES qc_templates(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id),
      INDEX idx_qcf_task (task_id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS qc_form_checkers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      qc_form_id INT NOT NULL,
      user_id INT NOT NULL,
      is_done TINYINT(1) NOT NULL DEFAULT 0,
      done_at DATETIME,
      UNIQUE KEY uk_form_checker (qc_form_id, user_id),
      FOREIGN KEY (qc_form_id) REFERENCES qc_forms(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS qc_checklist_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      qc_form_id INT NOT NULL,
      checker_id INT NOT NULL,
      item_name VARCHAR(500) NOT NULL,
      source ENUM('template','manual') NOT NULL DEFAULT 'template',
      is_checked TINYINT(1) NOT NULL DEFAULT 0,
      checked_at DATETIME,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (qc_form_id) REFERENCES qc_forms(id) ON DELETE CASCADE,
      FOREIGN KEY (checker_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_qcitem_form (qc_form_id),
      INDEX idx_qcitem_checker (checker_id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS qc_checklist_item_tickets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      qc_checklist_item_id INT NOT NULL,
      ticket_id INT NOT NULL,
      FOREIGN KEY (qc_checklist_item_id) REFERENCES qc_checklist_items(id) ON DELETE CASCADE,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      INDEX idx_qcit_item (qc_checklist_item_id),
      INDEX idx_qcit_ticket (ticket_id)
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS qc_timelogs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      qc_form_id INT NOT NULL,
      user_id INT NOT NULL,
      started_at DATETIME NOT NULL,
      stopped_at DATETIME,
      duration_seconds INT,
      note VARCHAR(500),
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (qc_form_id) REFERENCES qc_forms(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_qctl_form (qc_form_id)
    )
  `)

  // Close zombie QC timelogs (> 12 hours open)
  try {
    await db.execute(
      `UPDATE qc_timelogs SET stopped_at = NOW(), duration_seconds = TIMESTAMPDIFF(SECOND, started_at, NOW()) WHERE stopped_at IS NULL AND started_at < DATE_SUB(NOW(), INTERVAL 12 HOUR)`
    )
  } catch {}

  // PRD participants
  await db.execute(`
    CREATE TABLE IF NOT EXISTS prd_participants (
      prd_id INT NOT NULL,
      user_id INT NOT NULL,
      invited_by INT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (prd_id, user_id),
      FOREIGN KEY (prd_id) REFERENCES prds(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)

  // Menu tree: add parent_id (NULL = top-level or folder, non-NULL = child of another menu)
  await db.execute(`ALTER TABLE menus ADD COLUMN parent_id INT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE menus MODIFY COLUMN path VARCHAR(255) NULL`).catch(() => {})

  // Add QC columns to tickets
  await db.execute(`ALTER TABLE tickets ADD COLUMN source ENUM('user','qc') NOT NULL DEFAULT 'user'`).catch(() => {})
  await db.execute(`ALTER TABLE tickets ADD COLUMN qc_checklist_item_id INT NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tickets ADD COLUMN resolution_type ENUM('fixed','mismatch_requirement') NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tickets ADD CONSTRAINT fk_ticket_qc_item FOREIGN KEY (qc_checklist_item_id) REFERENCES qc_checklist_items(id) ON DELETE SET NULL`).catch(() => {})

  // Add in_qc to tasks status enum (safe: MySQL ALTER ENUM is non-locking for ADD)
  await db.execute(`ALTER TABLE tasks MODIFY COLUMN status ENUM('backlog','todo','in_progress','review','in_qc','done') NOT NULL DEFAULT 'backlog'`).catch(() => {})

  // QC Template menu item (admin only)
  await db.execute(`INSERT INTO menus (name, path, icon, order_index, role) SELECT 'Template QC','/master/qc-templates','clipboard-check',13,'admin' WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path='/master/qc-templates')`).catch(() => {})

  // ── Timeline / Due Date columns ──────────────────────────────────────────

  // PRD date columns
  await db.execute(`ALTER TABLE prds ADD COLUMN original_due_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE prds ADD COLUMN revised_due_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE prds ADD COLUMN planned_start_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE prds ADD COLUMN actual_start_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE prds ADD COLUMN actual_end_date DATE NULL`).catch(() => {})

  // Task date / estimation columns (due_date already exists)
  await db.execute(`ALTER TABLE tasks ADD COLUMN original_due_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD COLUMN planned_start_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD COLUMN actual_start_date DATETIME NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD COLUMN actual_end_date DATETIME NULL`).catch(() => {})
  await db.execute(`ALTER TABLE tasks ADD COLUMN estimated_duration INT NULL COMMENT 'jam'`).catch(() => {})

  // QC form date / estimation columns
  await db.execute(`ALTER TABLE qc_forms ADD COLUMN original_due_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE qc_forms ADD COLUMN revised_due_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE qc_forms ADD COLUMN planned_start_date DATE NULL`).catch(() => {})
  await db.execute(`ALTER TABLE qc_forms ADD COLUMN actual_start_date DATETIME NULL`).catch(() => {})
  await db.execute(`ALTER TABLE qc_forms ADD COLUMN actual_end_date DATETIME NULL`).catch(() => {})
  await db.execute(`ALTER TABLE qc_forms ADD COLUMN estimated_duration INT NULL COMMENT 'jam'`).catch(() => {})
  await db.execute(`ALTER TABLE qc_forms MODIFY COLUMN status ENUM('active','completed','waiting_resubmit') NOT NULL DEFAULT 'active'`).catch(() => {})

  // Due date revision audit log
  await db.execute(`
    CREATE TABLE IF NOT EXISTS due_date_revisions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      entity_type ENUM('prd','task','qc_form') NOT NULL,
      entity_id INT NOT NULL,
      previous_due_date DATE NULL,
      new_due_date DATE NOT NULL,
      reason TEXT NOT NULL,
      revised_by INT NOT NULL,
      revised_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_entity (entity_type, entity_id),
      FOREIGN KEY (revised_by) REFERENCES users(id) ON DELETE CASCADE
    )
  `)

  // Pinned QC form tabs
  await db.execute(`
    CREATE TABLE IF NOT EXISTS user_pinned_qc_tabs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      qc_form_id INT NOT NULL,
      task_title VARCHAR(500) NOT NULL DEFAULT '',
      sequence INT NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_user_qc (user_id, qc_form_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (qc_form_id) REFERENCES qc_forms(id) ON DELETE CASCADE
    )
  `)

  // Per-user read tracking for ticket Diskusi (ticket_responses)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS ticket_response_reads (
      ticket_id INT NOT NULL,
      user_id INT NOT NULL,
      last_read_response_id INT NOT NULL DEFAULT 0,
      last_read_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (ticket_id, user_id),
      KEY idx_user (user_id),
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `)

  // Superseded by registered_systems below (API key/webhook now belong to a registered
  // external system, not the project directly) — one-time cutover.
  await db.execute(`ALTER TABLE projects DROP COLUMN api_key`).catch(() => {})
  await db.execute(`DROP TABLE IF EXISTS project_webhooks`).catch(() => {})
  // webhook_deliveries survives the cutover (holds real delivery history once systems are
  // registered), so only drop+recreate it while it still has the OLD column — once migrated,
  // this must become a no-op forever, unlike the two unconditional drops above.
  const dbNameForCutover = process.env.DB_NAME || 'ticketing'
  const [[oldWebhookDeliveriesCol]] = await db.execute(
    `SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'webhook_deliveries' AND COLUMN_NAME = 'project_webhook_id'`,
    [dbNameForCutover]
  ) as any[]
  if (oldWebhookDeliveriesCol) {
    await db.execute(`DROP TABLE IF EXISTS webhook_deliveries`).catch(() => {})
  }

  // One external system registration = one project. Carries its own API key and
  // (optionally) its own webhook config for receiving ticket event notifications.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS registered_systems (
      id INT AUTO_INCREMENT PRIMARY KEY,
      project_id INT NOT NULL,
      name VARCHAR(255) NOT NULL,
      description VARCHAR(500) NULL,
      api_key VARCHAR(64) UNIQUE NOT NULL,
      webhook_url VARCHAR(500) NULL,
      webhook_secret VARCHAR(100) NULL,
      webhook_events VARCHAR(255) NOT NULL DEFAULT 'ticket.created,ticket.commented,ticket.closed,ticket.status_changed',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)

  await db.execute(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id INT AUTO_INCREMENT PRIMARY KEY,
      registered_system_id INT NOT NULL,
      event VARCHAR(50) NOT NULL,
      payload TEXT NOT NULL,
      response_status INT,
      success TINYINT(1) NOT NULL DEFAULT 0,
      error TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (registered_system_id) REFERENCES registered_systems(id) ON DELETE CASCADE
    )
  `)

  // ── Infrastruktur: ruangan, device/AP, network check, pembersihan PC ──────
  await db.execute(`
    CREATE TABLE IF NOT EXISTS rooms (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      location VARCHAR(200) NULL,
      description VARCHAR(500) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS network_devices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      room_id INT NOT NULL,
      name VARCHAR(150) NOT NULL,
      type ENUM('ap','switch','router','other') NOT NULL DEFAULT 'ap',
      ip_address VARCHAR(64) NULL,
      mac_address VARCHAR(32) NULL,
      brand_model VARCHAR(150) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_nd_room (room_id),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS pc_assets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      room_id INT NOT NULL,
      name VARCHAR(150) NOT NULL,
      description VARCHAR(300) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_pc_room (room_id),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS network_checks (
      id INT AUTO_INCREMENT PRIMARY KEY,
      room_id INT NOT NULL,
      device_id INT NULL,
      checked_by INT NULL,
      checked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      source ENUM('browser','manual') NOT NULL DEFAULT 'browser',
      download_mbps DECIMAL(10,2) NULL,
      upload_mbps DECIMAL(10,2) NULL,
      latency_ms DECIMAL(10,2) NULL,
      jitter_ms DECIMAL(10,2) NULL,
      download_jitter_ms DECIMAL(10,2) NULL,
      upload_jitter_ms DECIMAL(10,2) NULL,
      packet_loss_pct DECIMAL(5,2) NULL,
      duration_sec INT NULL,
      connected_clients INT NULL,
      status ENUM('good','fair','poor') NOT NULL DEFAULT 'good',
      note VARCHAR(500) NULL,
      INDEX idx_nc_room (room_id, checked_at),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (device_id) REFERENCES network_devices(id) ON DELETE SET NULL,
      FOREIGN KEY (checked_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS cleaning_schedules (
      id INT AUTO_INCREMENT PRIMARY KEY,
      room_id INT NOT NULL,
      pc_id INT NULL,
      title VARCHAR(200) NOT NULL,
      frequency_days INT NOT NULL DEFAULT 30,
      next_due_date DATE NOT NULL,
      assigned_to INT NULL,
      last_notified_date DATE NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cs_due (next_due_date),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (pc_id) REFERENCES pc_assets(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS cleaning_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      schedule_id INT NULL,
      room_id INT NOT NULL,
      pc_id INT NULL,
      cleaned_by INT NULL,
      cleaned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      tasks_done VARCHAR(300) NULL,
      note VARCHAR(500) NULL,
      INDEX idx_cl_room (room_id, cleaned_at),
      FOREIGN KEY (schedule_id) REFERENCES cleaning_schedules(id) ON DELETE SET NULL,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (pc_id) REFERENCES pc_assets(id) ON DELETE SET NULL,
      FOREIGN KEY (cleaned_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)

  await db.execute(`ALTER TABLE pc_assets ADD COLUMN arf_number VARCHAR(100) NULL`).catch(() => {})
  await db.execute(`ALTER TABLE pc_assets ADD COLUMN owner_name VARCHAR(150) NULL`).catch(() => {})
  await db.execute(`
    CREATE TABLE IF NOT EXISTS cleaning_log_photos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      log_id INT NOT NULL,
      filename VARCHAR(255) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(100),
      size INT,
      uploaded_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_clp_log (log_id),
      FOREIGN KEY (log_id) REFERENCES cleaning_logs(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)

  // Riwayat gangguan WAN MikroTik. Event terbuka = recovered_at IS NULL.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS wan_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interface_name VARCHAR(100) NOT NULL,
      comment VARCHAR(255) NULL,
      went_down_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      recovered_at DATETIME NULL,
      INDEX idx_wan_open (interface_name, recovered_at)
    )
  `)

  // Kualitas koneksi WAN (ping dari router): satu baris per WAN per target per siklus.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS net_ping_samples (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      ts DATETIME NOT NULL,
      interface_name VARCHAR(100) NOT NULL,
      target VARCHAR(100) NOT NULL,
      sent TINYINT UNSIGNED NOT NULL DEFAULT 0,
      received TINYINT UNSIGNED NOT NULL DEFAULT 0,
      loss_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
      rtt_min DECIMAL(8,2) NULL,
      rtt_avg DECIMAL(8,2) NULL,
      rtt_max DECIMAL(8,2) NULL,
      jitter_ms DECIMAL(8,2) NULL,
      INDEX idx_nps_iface_ts (interface_name, ts),
      INDEX idx_nps_ts (ts)
    )
  `)
  // Riwayat insiden kualitas WAN. Insiden terbuka = ended_at IS NULL.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS wan_quality_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interface_name VARCHAR(100) NOT NULL,
      reason VARCHAR(255) NULL,
      started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at DATETIME NULL,
      INDEX idx_wqe_open (interface_name, ended_at)
    )
  `)

  // Sampel historis untuk Analitik Jaringan (diisi sampler tiap menit, retensi 30 hari).
  await db.execute(`
    CREATE TABLE IF NOT EXISTS net_iface_samples (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      ts DATETIME NOT NULL,
      interface_name VARCHAR(100) NOT NULL,
      rx_bps BIGINT NOT NULL DEFAULT 0,
      tx_bps BIGINT NOT NULL DEFAULT 0,
      rx_bytes BIGINT UNSIGNED NULL,
      tx_bytes BIGINT UNSIGNED NULL,
      rx_errors BIGINT UNSIGNED NULL,
      tx_errors BIGINT UNSIGNED NULL,
      rx_drops BIGINT UNSIGNED NULL,
      tx_drops BIGINT UNSIGNED NULL,
      link_downs INT UNSIGNED NULL,
      running TINYINT(1) NOT NULL DEFAULT 1,
      INDEX idx_nis_iface_ts (interface_name, ts),
      INDEX idx_nis_ts (ts)
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS net_subnet_samples (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      ts DATETIME NOT NULL,
      cidr VARCHAR(50) NOT NULL,
      interface_name VARCHAR(100) NOT NULL DEFAULT '',
      online INT NOT NULL DEFAULT 0,
      total INT NOT NULL DEFAULT 0,
      rx_bps BIGINT NOT NULL DEFAULT 0,
      tx_bps BIGINT NOT NULL DEFAULT 0,
      INDEX idx_nss_cidr_ts (cidr, ts),
      INDEX idx_nss_ts (ts)
    )
  `)

  // Folder menu "Infrastruktur" + anak-anaknya (admin & staff)
  // (kolom menus.role hanya satu nilai, jadi satu set baris per role)
  const infraChildren: [string, string, string, number][] = [
    ['Ruangan & Device', '/infra/rooms', 'server', 1],
    ['Network Check', '/infra/network', 'chart-bar', 2],
    ['Pembersihan PC', '/infra/cleaning', 'clipboard', 3],
    ['Jaringan', '/infra/mikrotik', 'chart-bar', 4],
  ]
  for (const role of ['staff']) {
    await db.execute(
      `INSERT INTO menus (name, path, icon, order_index, role) SELECT 'Infrastruktur', NULL, 'server', 20, ? WHERE NOT EXISTS (SELECT 1 FROM menus WHERE name='Infrastruktur' AND path IS NULL AND role=?)`,
      [role, role]
    ).catch(() => {})
    for (const [name, path, icon, ord] of infraChildren) {
      await db.execute(
        `INSERT INTO menus (name, path, icon, order_index, role, parent_id)
         SELECT ?, ?, ?, ?, ?, (SELECT id FROM (SELECT id FROM menus WHERE name='Infrastruktur' AND path IS NULL AND role=? LIMIT 1) x)
         WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path=? AND role=?)`,
        [name, path, icon, ord, role, role, path, role]
      ).catch(() => {})
    }
  }

  // Menu "Jaringan" (MikroTik, read-only) kini ikut infraChildren (admin & staff). Perbaiki baris lama yang
  // parent_id-nya menunjuk folder role lain (mis. role diubah lewat Master Menu) agar tidak jadi anak yatim.
  for (const role of ['staff']) {
    await db.execute(
      `UPDATE menus SET parent_id = (SELECT id FROM (SELECT id FROM menus WHERE name='Infrastruktur' AND path IS NULL AND role=? LIMIT 1) x)
       WHERE path='/infra/mikrotik' AND role=?`,
      [role, role]
    ).catch(() => {})
  }

  // Menu "Daily Report" di bawah folder Reports (admin & staff, satu baris per role)
  for (const role of ['admin', 'staff']) {
    await db.execute(
      `INSERT INTO menus (name, path, icon, order_index, role) SELECT 'Reports', NULL, 'chart-bar', 7, ? WHERE NOT EXISTS (SELECT 1 FROM menus WHERE name='Reports' AND parent_id IS NULL AND role=?)`,
      [role, role]
    ).catch(() => {})
    await db.execute(
      `INSERT INTO menus (name, path, icon, order_index, role, parent_id)
       SELECT 'Daily Report', '/reports/daily', 'chart-bar', 4, ?, (SELECT id FROM (SELECT id FROM menus WHERE name='Reports' AND parent_id IS NULL AND role=? ORDER BY id LIMIT 1) x)
       WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path='/reports/daily' AND role=?)`,
      [role, role, role]
    ).catch(() => {})
  }

  // Rapikan menu Infrastruktur & Tagihan: satu set baris role 'staff' (dilihat staff + admin).
  // 1) hapus baris admin yang duplikat dengan baris staff, 2) kumpulkan semua anak staff ke satu folder staff,
  // 3) hapus baris staff ganda (path sama) dan folder staff ganda.
  try {
    await db.execute(`DELETE a FROM menus a JOIN menus s ON s.role='staff' AND s.name=a.name AND s.path <=> a.path
                      WHERE a.role='admin' AND (a.path IN ('/infra/rooms','/infra/network','/infra/cleaning','/infra/mikrotik','/bills') OR (a.name='Infrastruktur' AND a.path IS NULL))`)
    await db.execute(`UPDATE menus SET is_active=1 WHERE role='staff' AND (path IN ('/infra/rooms','/infra/network','/infra/cleaning','/infra/mikrotik','/bills') OR (name='Infrastruktur' AND path IS NULL))`)
    const [folders] = await db.execute(`SELECT id FROM menus WHERE name='Infrastruktur' AND path IS NULL AND role='staff' ORDER BY id`) as any[]
    if ((folders as any[]).length) {
      const keep = (folders as any[])[0].id
      await db.execute(`UPDATE menus SET parent_id=? WHERE role='staff' AND path IN ('/infra/rooms','/infra/network','/infra/cleaning','/infra/mikrotik')`, [keep])
      await db.execute(`DELETE FROM menus WHERE name='Infrastruktur' AND path IS NULL AND role='staff' AND id<>?`, [keep])
    }
    await db.execute(`DELETE m FROM menus m JOIN menus k ON k.role=m.role AND k.path=m.path AND k.id<m.id
                      WHERE m.role='staff' AND m.path IN ('/infra/rooms','/infra/network','/infra/cleaning','/infra/mikrotik','/bills')`)
  } catch {}

  // Menu setting DingTalk (admin)
  await db.execute(`INSERT INTO menus (name, path, icon, order_index, role) SELECT 'DingTalk','/master/dingtalk','menu',14,'admin' WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path='/master/dingtalk')`).catch(() => {})

  // === DingTalk daily report ===
  await db.execute(`
    CREATE TABLE IF NOT EXISTS dingtalk_settings (
      id INT PRIMARY KEY,
      app_key VARCHAR(200) NOT NULL DEFAULT '',
      app_secret VARCHAR(300) NOT NULL DEFAULT '',
      robot_code VARCHAR(200) NOT NULL DEFAULT '',
      open_conversation_id VARCHAR(300) NOT NULL DEFAULT '',
      enabled TINYINT(1) NOT NULL DEFAULT 0,
      send_time VARCHAR(5) NOT NULL DEFAULT '17:00',
      staff_user_ids TEXT NULL,
      last_sent_date DATE NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS dingtalk_send_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      trigger_type ENUM('auto','manual','test') NOT NULL,
      report_date DATE NULL,
      status ENUM('success','failed') NOT NULL,
      detail TEXT NULL,
      sent_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_dtl_created (created_at)
    )
  `)
  {
    const [exists] = await db.execute('SELECT id FROM dingtalk_settings WHERE id = 1') as any[]
    if (!(exists as any[]).length) {
      const [found] = await db.execute(
        `SELECT id FROM users WHERE is_active = 1 AND role <> 'customer'
           AND (name LIKE 'Galang%' OR name LIKE 'Bintang%' OR name LIKE 'Raka%')`
      ) as any[]
      const ids = (found as any[]).map(r => r.id)
      await db.execute('INSERT INTO dingtalk_settings (id, staff_user_ids) VALUES (1, ?)', [JSON.stringify(ids)])
    }
  }

  // === Pengingat tagihan jatuh tempo ===
  await db.execute(`
    CREATE TABLE IF NOT EXISTS bills (
      id INT AUTO_INCREMENT PRIMARY KEY,
      provider VARCHAR(150) NOT NULL,
      type VARCHAR(20) NOT NULL,
      type_other VARCHAR(100) NULL,
      title VARCHAR(200) NULL,
      amount DECIMAL(15,2) NULL,
      billing_cycle VARCHAR(20) NOT NULL DEFAULT 'monthly',
      due_date DATE NOT NULL,
      remind_days INT NOT NULL DEFAULT 7,
      last_notified_date DATE NULL,
      last_notified_stage VARCHAR(10) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      notes TEXT NULL,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_bills_due (is_active, due_date),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS bill_payments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      bill_id INT NOT NULL,
      paid_at DATE NOT NULL,
      amount_paid DECIMAL(15,2) NULL,
      previous_due_date DATE NOT NULL,
      new_due_date DATE NOT NULL,
      proof_filename VARCHAR(500) NULL,
      proof_original_name VARCHAR(255) NULL,
      proof_mime_type VARCHAR(100) NULL,
      proof_size INT NULL,
      note TEXT NULL,
      paid_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_bp_bill (bill_id, paid_at),
      FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE,
      FOREIGN KEY (paid_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `)
  // Satu baris role 'staff' cukup: sidebar admin ikut menampilkan menu role 'staff'.
  await db.execute(
    `INSERT INTO menus (name, path, icon, order_index, role) SELECT 'Tagihan', '/bills', 'calendar', 21, 'staff' WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path='/bills' AND role IN ('staff','all'))`
  ).catch(() => {})

  // Fix constraints that were never enforced (column-level REFERENCES shorthand) or
  // that block deletes (default RESTRICT) so ticket/task/prd/qc deletes clean up properly.
  await ensureCascadeFk(db, 'tickets', 'task_id', 'tasks', 'SET NULL')
  await ensureCascadeFk(db, 'notifications', 'ticket_id', 'tickets', 'CASCADE')
}

async function seed(db: mysql.Pool) {
  const [rows] = await db.execute('SELECT COUNT(*) as c FROM users')
  const count = (rows as any[])[0].c
  if (count > 0) return

  const demoPass = 'demo_password_hashed'

  const users = [
    ['Admin Utama', 'admin@ticketing.com', demoPass, 'admin'],
    ['Budi Santoso', 'budi@ticketing.com', demoPass, 'staff'],
    ['Siti Rahayu', 'siti@ticketing.com', demoPass, 'staff'],
    ['Ahmad Fauzi', 'ahmad@ticketing.com', demoPass, 'staff'],
    ['PT Maju Jaya', 'customer1@example.com', demoPass, 'customer'],
    ['CV Berkah', 'customer2@example.com', demoPass, 'customer'],
  ]
  for (const u of users) {
    await db.execute('INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)', u)
  }

  const priorities = [
    ['Critical', '#ef4444', 1, 4],
    ['High', '#f97316', 2, 24],
    ['Medium', '#f59e0b', 3, 72],
    ['Low', '#22c55e', 4, 168],
  ]
  for (const p of priorities) {
    await db.execute('INSERT INTO priorities (name, color, order_index, sla_hours) VALUES (?, ?, ?, ?)', p)
  }

  const statuses = [
    ['Open', '#6366f1', 1, 0],
    ['In Progress', '#3b82f6', 2, 0],
    ['Waiting Customer', '#f59e0b', 3, 0],
    ['Resolved', '#22c55e', 4, 1],
    ['Closed', '#64748b', 5, 1],
  ]
  for (const s of statuses) {
    await db.execute('INSERT INTO ticket_statuses (name, color, order_index, is_resolved) VALUES (?, ?, ?, ?)', s)
  }

  const projects = [
    ['Website Company Profile', 'Maintenance website utama perusahaan'],
    ['Aplikasi Mobile', 'Development aplikasi mobile iOS dan Android'],
    ['ERP System', 'Implementasi dan support ERP'],
    ['IT Infrastructure', 'Pengelolaan server dan jaringan'],
  ]
  for (const p of projects) {
    await db.execute('INSERT INTO projects (name, description) VALUES (?, ?)', p)
  }

  const menus = [
    ['Dashboard', '/', 'dashboard', 1, 'all'],
    ['Projects', '/projects', 'folder', 2, 'all'],
    ['Tasks', '/tasks', 'check-square', 3, 'all'],
    ['Tickets', '/tickets', 'ticket', 4, 'all'],
    ['Workload', '/workload', 'users', 5, 'admin'],
    ['Kalender', '/calendar', 'calendar', 6, 'all'],
    ['Reports', '/reports', 'chart-bar', 7, 'admin'],
    ['Users', '/master/users', 'users', 8, 'admin'],
    ['Master Projects', '/master/projects', 'folder', 9, 'admin'],
    ['Priority', '/master/priorities', 'flag', 10, 'admin'],
    ['Status', '/master/statuses', 'tag', 11, 'admin'],
    ['Menus', '/master/menus', 'menu', 12, 'admin'],
  ]
  for (const m of menus) {
    await db.execute('INSERT INTO menus (name, path, icon, order_index, role) VALUES (?, ?, ?, ?, ?)', m)
  }

  const now = new Date()
  const ticketData = [
    { title: 'Website tidak bisa diakses sejak pagi', desc: 'Website company profile error 500 sejak jam 08.00 WIB. Sudah dicoba dari beberapa browser.', proj: 1, pri: 1, sta: 2, by: 5, to: 2 },
    { title: 'Bug pada form contact us', desc: 'Form contact us tidak mengirim email ke admin setelah user submit.', proj: 1, pri: 2, sta: 1, by: 5, to: 3 },
    { title: 'App crash saat login di Android 14', desc: 'Aplikasi langsung force close ketika tombol login ditekan di device Android 14.', proj: 2, pri: 1, sta: 2, by: 6, to: 2 },
    { title: 'Notifikasi push tidak muncul', desc: 'Setelah update v2.1.0 notifikasi push sudah tidak muncul sama sekali.', proj: 2, pri: 2, sta: 3, by: 6, to: 4 },
    { title: 'Export laporan gagal untuk data > 1000 baris', desc: 'Ketika export ke Excel dengan data lebih dari 1000 baris, proses timeout.', proj: 3, pri: 2, sta: 1, by: 5, to: 3 },
    { title: 'Hak akses modul purchasing salah', desc: 'User level supervisor bisa akses menu yang seharusnya hanya untuk manager.', proj: 3, pri: 3, sta: 4, by: 6, to: 4 },
    { title: 'Server staging down', desc: 'Server staging tidak bisa diakses via SSH maupun browser.', proj: 4, pri: 1, sta: 5, by: 1, to: 2 },
    { title: 'Bandwidth internet kantor lambat', desc: 'Koneksi internet di lantai 3 sangat lambat sejak kemarin sore.', proj: 4, pri: 3, sta: 2, by: 1, to: 3 },
    { title: 'SSL certificate akan expired 7 hari lagi', desc: 'Certificate untuk domain utama akan expired tanggal 19 Juni 2026.', proj: 4, pri: 2, sta: 1, by: 1, to: 4 },
    { title: 'Tampilan mobile tidak responsive', desc: 'Halaman produk pada mobile view berantakan di iPhone SE.', proj: 1, pri: 3, sta: 1, by: 5, to: 3 },
  ]

  const slaMap: Record<number, number> = { 1: 4, 2: 24, 3: 72, 4: 168 }

  for (let i = 0; i < ticketData.length; i++) {
    const t = ticketData[i]
    const num = `TKT-${String(i + 1).padStart(4, '0')}`
    const daysAgo = Math.floor(Math.random() * 14)
    const created = new Date(now.getTime() - daysAgo * 86400000)
    const slaHours = slaMap[t.pri] || 24
    const due = new Date(created.getTime() + slaHours * 3600000)
    const breached = due < now && t.sta < 4 ? 1 : 0

    const toMySQL = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ')

    const [ticketResult] = await db.execute(
      `INSERT INTO tickets (ticket_number, title, description, project_id, priority_id, status_id, created_by, assigned_to, due_date, sla_breached, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [num, t.title, t.desc, t.proj, t.pri, t.sta, t.by, t.to, toMySQL(due), breached, toMySQL(created), toMySQL(created)]
    )
    const ticketId = (ticketResult as mysql.ResultSetHeader).insertId

    const resp1Time = new Date(created.getTime() + 3600000)
    await db.execute(
      'INSERT INTO ticket_responses (ticket_id, user_id, message, is_internal, created_at) VALUES (?, ?, ?, ?, ?)',
      [ticketId, t.to, 'Sudah kami terima dan sedang dalam pengecekan. Mohon ditunggu.', 0, toMySQL(resp1Time)]
    )
    if (i % 3 === 0) {
      const resp2Time = new Date(created.getTime() + 7200000)
      await db.execute(
        'INSERT INTO ticket_responses (ticket_id, user_id, message, is_internal, created_at) VALUES (?, ?, ?, ?, ?)',
        [ticketId, t.to, 'Catatan internal: sudah eskalasi ke tim infrastruktur.', 1, toMySQL(resp2Time)]
      )
    }
  }

  console.log('[DB] Seed completed')
}
