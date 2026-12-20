import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

test('Phase 3 migration stores stable channel peer IDs and removes message-only uniqueness', () => {
  const sql = read('supabase/phase3-telegram-source-mapping.sql')
  assert.match(sql, /add column if not exists telegram_source_peer_id text/i)
  assert.match(sql, /create table if not exists public\.telegram_source_mappings/i)
  assert.match(sql, /source_access_hash text not null/i)
  assert.match(sql, /enable row level security/i)
  assert.match(sql, /revoke all on table public\.telegram_source_mappings from anon/i)
  assert.match(sql, /public\.is_hj_admin\(\)/i)
  assert.doesNotMatch(sql, /add column if not exists telegram_source_access_hash/i)
  assert.match(sql, /drop index if exists public\.episodes_story_telegram_message_unique/i)
  assert.match(sql, /drop index if exists public\.video_episodes_story_telegram_message_unique/i)
  assert.match(sql, /episodes_story_source_peer_message_unique/i)
  assert.match(sql, /video_episodes_story_source_peer_message_unique/i)
  assert.match(sql, /books_volumes_source_mapping_idx/i)
})

test('Admin import refuses messages without a stable source peer ID and records per-volume identity', () => {
  const admin = read('src/AdminContentV2.jsx')
  assert.match(admin, /sourcePeerId/)
  assert.match(admin, /\^-100\\d\+\$/)
  assert.match(admin, /telegram_source_peer_id: sourcePeerId/)
  assert.match(admin, /telegramSourcePeerId: sourcePeerId/)
  assert.match(admin, /Active Scan Channel changed after this scan/i)
})

test('Account-scoped Telegram access hashes are written only to the private mapping table', () => {
  const app = read('src/App.jsx')
  const migration = read('supabase/phase3-telegram-source-mapping.sql')
  assert.match(app, /from\('telegram_source_mappings'\)/)
  assert.match(app, /onConflict: 'media_kind,source_peer_id,message_id'/)
  assert.match(app, /stripTelegramVolumeCredentials/)
  assert.match(migration, /grant select, insert, update, delete on table public\.telegram_source_mappings to authenticated, service_role/i)
  assert.match(migration, /using \(\(select public\.is_hj_admin\(\)\)\)/i)
});

test('Phase 4 cache metadata is private and additive', () => {
  const phase4 = read('supabase/migrations/20261218124022_phase4_mtproto_r2_metadata.sql')
  const app = read('src/App.jsx')
  assert.match(phase4, /alter table public\.telegram_source_mappings/i)
  assert.match(phase4, /add column if not exists document_id/i)
  assert.match(phase4, /add column if not exists file_size/i)
  assert.doesNotMatch(phase4, /alter table if exists public\.(episodes|video_episodes|books)/i)
  assert.match(app, /document_id: telegramDocumentId/)
  assert.match(app, /file_size: parsedFileSize/)
  assert.match(app, /stripTelegramVolumeCredentials/)
});

test('Catalog and player preserve source peer identity for audio, video and books', () => {
  const catalog = read('functions/api/public-catalog.js')
  const normalizer = read('src/lib/telegramContent.js')
  const secureMedia = read('src/lib/secureMedia.js')
  assert.match(catalog, /telegram_source_peer_id/)
  const publicColumns = catalog.slice(catalog.indexOf('const TABLES'), catalog.indexOf('function getEnv'))
  assert.doesNotMatch(publicColumns, /telegram_source_access_hash/)
  assert.match(catalog, /delete publicVolume\.telegramSourceAccessHash/)
  assert.match(normalizer, /telegram_source_peer_id/)
  assert.match(normalizer, /telegramSourcePeerId/)
  assert.match(secureMedia, /source_peer_id=/)
  assert.match(secureMedia, /\^-100\\d\+\$/)
  assert.match(secureMedia, /immutable channel peer\/access mapping/)
})

test('Audio/video persistence uses channel-scoped import identity', () => {
  const app = read('src/App.jsx')
  const imports = read('src/lib/telegramImport.js')
  assert.match(app, /\$\{supabaseId\}:\$\{String\(episode\.telegram_source_peer_id/)
  assert.match(app, /eq\('telegram_source_peer_id', sourcePeerId\)/)
  assert.match(imports, /if \(sourcePeerId && peerId === sourcePeerId\)/)
  assert.match(imports, /else if \(!peerId\)/)
  assert.match(imports, /legacyEpisodesByMessageId/)
})

test('Legacy episode linking verifies exactly one updated database row before reporting success', () => {
  const app = read('src/App.jsx')
  const start = app.indexOf('const updateEpisode = async')
  const end = app.indexOf('\n  const deleteEpisode', start)
  const block = app.slice(start, end)
  assert.match(block, /return query\.select\('id'\)/)
  assert.match(block, /response\.data\.length !== 1/)
  assert.match(block, /Legacy episode link did not update exactly the expected database row/)
  assert.match(block, /Legacy episode metadata update did not affect the expected database row/)
  assert.match(block, /requiredTelegramIdentity = \['telegram_message_id', 'telegram_source_peer_id', 'telegram_source_channel'\]/)
  assert.match(block, /Episode link did not update exactly the expected database row/)
})
