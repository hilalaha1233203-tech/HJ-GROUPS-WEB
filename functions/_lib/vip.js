import {
  authenticateUser,
  isAdminUser,
  jsonResponse,
  readJsonBody,
  supabaseJson,
  supabaseRequest,
  validUuid,
  validPositiveId,
} from './runtime.js';

function futureExpiry(value) {
  if (value == null || value === '') return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time <= Date.now()) throw Object.assign(new Error('VIP expiry must be a future date or empty for lifetime access.'), { status: 400 });
  return new Date(time).toISOString();
}

async function adminUserById(id) {
  return supabaseJson('/auth/v1/admin/users/' + encodeURIComponent(id));
}

async function listUsers() {
  const all = [];
  for (let page = 1; page <= 1000; page += 1) {
    const batch = await supabaseJson('/auth/v1/admin/users', { params: { page, per_page: 1000 } });
    const users = Array.isArray(batch?.users) ? batch.users : [];
    all.push(...users);
    if (users.length < 1000) break;
  }
  return all
    .filter((user) => user?.is_anonymous !== true && !user?.deleted_at)
    .map((user) => ({
      id: user.id,
      email: String(user.email || ''),
      name: String(user.user_metadata?.full_name || user.user_metadata?.name || ''),
      createdAt: user.created_at || null,
      isAdmin: isAdminUser(user),
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

async function listGrants() {
  return supabaseJson('/rest/v1/user_vip_grants', {
    params: { select: 'user_id,granted_by,granted_at,expires_at,note', order: 'granted_at.desc' },
  });
}

async function listContentGrants() {
  return supabaseJson('/rest/v1/user_content_access_grants', {
    params: { select: 'id,user_id,granted_by,scope_type,content_type,story_id,episode_numbers,starts_at,expires_at,note,created_at', order: 'created_at.desc', limit: 200 },
  });
}

function normalizeEpisodeNumbers(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) return [];
  const numbers = [...new Set(value.map(Number))];
  if (numbers.some((number) => !Number.isInteger(number) || number < 1 || number > 100000)) return [];
  return numbers.sort((a, b) => a - b);
}

export async function handleVipAdmin(request) {
  const user = await authenticateUser(request);
  if (!user?.id) return jsonResponse(request, 401, { error: 'Unauthorized' });
  if (!isAdminUser(user)) return jsonResponse(request, 403, { error: 'Admin access required.' });

  try {
    if (request.method === 'GET') {
      const [users, grants, contentGrants] = await Promise.all([listUsers(), listGrants(), listContentGrants().catch(() => [])]);
      return jsonResponse(request, 200, { ok: true, users, grants, contentGrants });
    }
    if (request.method !== 'POST') return jsonResponse(request, 405, { error: 'Method not allowed' }, { Allow: 'GET, POST' });

    const body = await readJsonBody(request);
    const action = String(body?.action || '').trim().toLowerCase();
    const userId = String(body?.userId || '').trim();
    if (!validUuid(userId)) return jsonResponse(request, 400, { error: 'Invalid user id.' });
    if (userId === user.id) return jsonResponse(request, 400, { error: 'The admin account does not need a separate VIP grant.' });

    const targetResponse = await adminUserById(userId);
    const target = targetResponse?.user || null;
    if (!target || target.deleted_at || target.is_anonymous) return jsonResponse(request, 404, { error: 'User was not found.' });

    if (action === 'grant_content') {
      const scopeType = String(body?.scopeType || '').trim().toLowerCase();
      const contentType = body?.contentType == null ? null : String(body.contentType).trim().toLowerCase();
      const storyIdText = String(body?.storyId ?? '').trim();
      const storyIdMatch = storyIdText.match(/^(?:tg-(?:story|video)-)?(\d+)$/i);
      const storyId = storyIdMatch ? validPositiveId(storyIdMatch[1]) : null;
      const episodeNumbers = normalizeEpisodeNumbers(body?.episodeNumbers);
      const startsAt = body?.startsAt ? Date.parse(body.startsAt) : Date.now();
      const expiresAt = Date.parse(body?.expiresAt || '');
      if (!['all', 'story', 'episodes'].includes(scopeType)) return jsonResponse(request, 400, { error: 'Choose all content, one story, or selected episodes.' });
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return jsonResponse(request, 400, { error: 'Choose a future expiry date and time.' });
      if (!Number.isFinite(startsAt) || startsAt >= expiresAt) return jsonResponse(request, 400, { error: 'The start time must be before the expiry time.' });
      if (scopeType === 'all' && (contentType || storyId || episodeNumbers.length)) return jsonResponse(request, 400, { error: 'All-content grants cannot include a story or episode target.' });
      if (scopeType !== 'all' && (!['audio', 'video'].includes(contentType) || !storyId)) return jsonResponse(request, 400, { error: 'Choose an audio/video story for this grant.' });
      if (scopeType === 'story' && episodeNumbers.length) return jsonResponse(request, 400, { error: 'Story-wide grants do not take episode numbers.' });
      if (scopeType === 'episodes' && (!episodeNumbers.length || episodeNumbers.length !== body.episodeNumbers.length)) return jsonResponse(request, 400, { error: 'Enter 1–100 valid, unique episode numbers.' });
      const result = await supabaseRequest('/rest/v1/user_content_access_grants', {
        method: 'POST',
        body: {
          user_id: userId, granted_by: user.id, scope_type: scopeType,
          content_type: scopeType === 'all' ? null : contentType,
          story_id: scopeType === 'all' ? null : storyId,
          episode_numbers: scopeType === 'episodes' ? episodeNumbers : [],
          starts_at: new Date(startsAt).toISOString(),
          expires_at: new Date(expiresAt).toISOString(),
          note: String(body?.note || '').trim().slice(0, 500),
        },
        headers: { Prefer: 'return=minimal' },
      });
      if (!result.ok) return jsonResponse(request, 500, { error: 'Unable to save temporary free-access grant.' });
      return jsonResponse(request, 200, { ok: true, action: 'content_granted', userId, scopeType, expiresAt: new Date(expiresAt).toISOString() });
    }

    if (action === 'revoke_content') {
      const grantId = validPositiveId(body?.grantId);
      if (!grantId) return jsonResponse(request, 400, { error: 'Invalid content grant id.' });
      const response = await supabaseRequest('/rest/v1/user_content_access_grants', {
        method: 'DELETE',
        params: { id: 'eq.' + grantId, user_id: 'eq.' + userId },
      });
      if (!response.ok) return jsonResponse(request, 500, { error: 'Unable to revoke temporary free-access grant.' });
      return jsonResponse(request, 200, { ok: true, action: 'content_revoked', userId, grantId });
    }

    if (action === 'grant') {
      const expiresAt = futureExpiry(body?.expiresAt);
      const note = String(body?.note || '').trim().slice(0, 500);
      const result = await supabaseRequest('/rest/v1/user_vip_grants', {
        method: 'POST',
        body: {
          user_id: userId,
          granted_by: user.id,
          granted_at: new Date().toISOString(),
          expires_at: expiresAt,
          note,
        },
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      });
      if (!result.ok) return jsonResponse(request, 500, { error: 'Unable to save VIP grant.' });
      return jsonResponse(request, 200, { ok: true, action: 'granted', userId, expiresAt });
    }

    if (action === 'revoke') {
      const response = await supabaseRequest('/rest/v1/user_vip_grants', {
        method: 'DELETE',
        params: { user_id: 'eq.' + userId },
      });
      if (!response.ok) return jsonResponse(request, 500, { error: 'Unable to revoke VIP grant.' });
      return jsonResponse(request, 200, { ok: true, action: 'revoked', userId });
    }

    return jsonResponse(request, 400, { error: 'Unsupported VIP action.' });
  } catch (error) {
    return jsonResponse(request, Number(error?.status) || 500, { error: error?.message || 'VIP access service error.' });
  }
}

export async function hasActiveVipGrant(userId) {
  if (!validUuid(userId)) return false;
  try {
    const rows = await supabaseJson('/rest/v1/user_vip_grants', {
      params: { select: 'expires_at', user_id: 'eq.' + userId, limit: 1 },
    });
    const row = Array.isArray(rows) ? rows[0] : null;
    return Boolean(row) && (!row.expires_at || Date.parse(row.expires_at) > Date.now());
  } catch {
    return false;
  }
}

export async function handleVipSelf(request) {
  const user = await authenticateUser(request);
  if (!user?.id) return jsonResponse(request, 401, { error: 'Unauthorized' });
  if (request.method !== 'GET') return jsonResponse(request, 405, { error: 'Method not allowed' }, { Allow: 'GET' });

  if (isAdminUser(user)) return jsonResponse(request, 200, { ok: true, active: true, expiresAt: null, source: 'admin' });

  try {
    const now = new Date().toISOString();
    const [rows, contentGrants] = await Promise.all([
      supabaseJson('/rest/v1/user_vip_grants', { params: { select: 'expires_at', user_id: 'eq.' + user.id, limit: 1 } }),
      supabaseJson('/rest/v1/user_content_access_grants', { params: { select: 'scope_type,content_type,story_id,episode_numbers,starts_at,expires_at', user_id: 'eq.' + user.id, starts_at: 'lte.' + now, expires_at: 'gt.' + now, limit: 200 } }).catch(() => []),
    ]);
    const row = Array.isArray(rows) ? rows[0] : null;
    const active = Boolean(row) && (!row.expires_at || Date.parse(row.expires_at) > Date.now());
    const freeAccessIds = new Set();
    let allContentFree = false;
    for (const grant of Array.isArray(contentGrants) ? contentGrants : []) {
      if (grant.scope_type === 'all') allContentFree = true;
      else if (grant.scope_type === 'story' && grant.story_id != null && ['audio', 'video'].includes(grant.content_type)) freeAccessIds.add(grant.content_type + ':' + String(grant.story_id));
      else if (grant.scope_type === 'episodes' && grant.story_id != null) {
        for (const episodeNumber of Array.isArray(grant.episode_numbers) ? grant.episode_numbers : []) {
          if (['audio', 'video'].includes(grant.content_type)) freeAccessIds.add(grant.content_type + ':' + String(grant.story_id) + ':episode:' + String(episodeNumber));
        }
      }
    }
    return jsonResponse(request, 200, { ok: true, active, expiresAt: active ? row.expires_at || null : null, source: active ? 'admin_vip' : null, allContentFree, freeAccessIds: [...freeAccessIds] });
  } catch {
    return jsonResponse(request, 500, { error: 'VIP access verification failed.' });
  }
}
