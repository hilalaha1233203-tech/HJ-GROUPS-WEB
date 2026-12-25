import {
  authenticateUser,
  isAdminUser,
  jsonResponse,
  readJsonBody,
  supabaseJson,
  supabaseRequest,
  validUuid,
} from './runtime.js';

function futureExpiry(value) {
  if (value == null || value === '') return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time <= Date.now()) throw Object.assign(new Error('VIP expiry must be a future date or empty for lifetime access.'), { status: 400 });
  return new Date(time).toISOString();
}

async function adminUserById(id) {
  const response = await supabaseJson('/auth/v1/admin/users/' + encodeURIComponent(id));
  // The raw GoTrue REST endpoint returns the User object directly. The
  // supabase-js admin helper wraps it as { user }, so normalize both shapes.
  return response?.user ? response : { user: response };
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
      emailConfirmedAt: user.email_confirmed_at || user.confirmed_at || null,
      lastSignInAt: user.last_sign_in_at || null,
      provider: String(user.app_metadata?.provider || ''),
      bannedUntil: user.banned_until || null,
      isAnonymous: user.is_anonymous === true,
      isAdmin: isAdminUser(user),
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

async function listGrants() {
  return supabaseJson('/rest/v1/user_vip_grants', {
    params: { select: 'user_id,granted_by,granted_at,expires_at,note', order: 'granted_at.desc' },
  });
}


function isMissingContentGrantTable(error) {
  return Number(error?.status) === 404 || error?.code === 'PGRST205' ||
    /user_content_access_grants.*(does not exist|schema cache)|relation .*user_content_access_grants/i.test(String(error?.message || ''));
}

async function listContentGrants() {
  try {
    return await supabaseJson('/rest/v1/user_content_access_grants', {
    params: {
      select: 'id,user_id,granted_by,scope_type,content_type,story_id,episode_numbers,starts_at,expires_at,revoked_at,revoked_by,note,created_at',
      order: 'created_at.desc',
      limit: 500,
    },
  });
  } catch (error) {
    if (isMissingContentGrantTable(error)) return [];
    throw error;
  }
}

async function validateContentGrantTarget(contentType, storyId, episodeNumbers = null) {
  const table = contentType === 'audio' ? 'episodes' : 'video_episodes';
  const storyColumn = contentType === 'audio' ? 'story_id' : 'video_story_id';
  const select = contentType === 'audio' ? 'number,episode_number' : 'number';
  const available = new Set();
  let offset = 0;

  // Story-wide grants only need one matching episode. Episode-scoped grants
  // page only as far as needed so valid high episode numbers are not rejected
  // by PostgREST's 1,000-row response ceiling.
  while (true) {
    const rows = await supabaseJson('/rest/v1/' + table, {
      params: {
        select,
        [storyColumn]: 'eq.' + storyId,
        order: 'number.asc',
        limit: 1000,
        offset,
      },
    });
    const batch = Array.isArray(rows) ? rows : [];
    for (const row of batch) {
      const number = Number(contentType === 'audio' ? (row.number ?? row.episode_number) : row.number);
      if (Number.isSafeInteger(number) && number > 0) available.add(number);
    }

    if (!episodeNumbers || episodeNumbers.every((number) => available.has(number)) || batch.length < 1000) break;
    offset += batch.length;
  }

  if (!available.size) {
    throw Object.assign(new Error('The selected story has no available episodes.'), { status: 400 });
  }
  if (episodeNumbers && episodeNumbers.some((number) => !available.has(number))) {
    throw Object.assign(new Error('One or more selected episode numbers do not exist in this story.'), { status: 400 });
  }
}

function normalizeEpisodeNumbers(value) {
  if (!Array.isArray(value) || !value.length || value.length > 200) {
    throw Object.assign(new Error('Select between 1 and 200 episode numbers.'), { status: 400 });
  }
  const numbers = [...new Set(value.map(Number))];
  if (numbers.some((number) => !Number.isSafeInteger(number) || number < 1 || number > 100000)) {
    throw Object.assign(new Error('Episode numbers must be positive whole numbers.'), { status: 400 });
  }
  return numbers.sort((a, b) => a - b);
}

async function activeContentGrantsForUser(userId) {
  const now = new Date().toISOString();
  try {
    return await supabaseJson('/rest/v1/user_content_access_grants', {
    params: {
      select: 'id,scope_type,content_type,story_id,episode_numbers,starts_at,expires_at',
      user_id: 'eq.' + userId,
      revoked_at: 'is.null',
      starts_at: 'lte.' + now,
      expires_at: 'gt.' + now,
      order: 'expires_at.desc',
      limit: 100,
    },
  });
  } catch (error) {
    if (isMissingContentGrantTable(error)) return [];
    throw error;
  }
}

export async function hasActiveTemporaryContentGrant(userId, type, row) {
  if (!validUuid(userId) || !row) return null;
  try {
    const grants = await activeContentGrantsForUser(userId);
    const storyId = type === 'audio' ? row.story_id : type === 'video' ? row.video_story_id : null;
    const episodeNumber = type === 'audio'
      ? Number(row.number ?? row.episode_number)
      : type === 'video' ? Number(row.number) : null;
    for (const grant of Array.isArray(grants) ? grants : []) {
      if (grant.scope_type === 'all') return { source: 'admin_temporary', expiresAt: grant.expires_at, grantId: grant.id };
      if (type === 'book' || grant.content_type !== type || String(grant.story_id) !== String(storyId)) continue;
      if (grant.scope_type === 'story') return { source: 'admin_temporary', expiresAt: grant.expires_at, grantId: grant.id };
      if (grant.scope_type === 'episodes' && Number.isInteger(episodeNumber) &&
          Array.isArray(grant.episode_numbers) && grant.episode_numbers.includes(episodeNumber)) {
        return { source: 'admin_temporary', expiresAt: grant.expires_at, grantId: grant.id };
      }
    }
    return null;
  } catch {
    // Fail closed: temporary grants never bypass an unavailable entitlement store.
    return null;
  }
}

export async function handleVipAdmin(request) {
  const user = await authenticateUser(request);
  if (!user?.id) return jsonResponse(request, 401, { error: 'Unauthorized' });
  if (!isAdminUser(user)) return jsonResponse(request, 403, { error: 'Admin access required.' });

  try {
    if (request.method === 'GET') {
      const [users, grants, contentGrants] = await Promise.all([listUsers(), listGrants(), listContentGrants()]);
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
      const contentType = String(body?.contentType || '').trim().toLowerCase();
      const expiresAt = futureExpiry(body?.expiresAt);
      if (!expiresAt) return jsonResponse(request, 400, { error: 'Temporary access requires an expiry date and time.' });
      if (!['all', 'story', 'episodes'].includes(scopeType)) return jsonResponse(request, 400, { error: 'Invalid temporary access scope.' });
      let storyId = null;
      let episodeNumbers = null;
      let normalizedType = null;
      if (scopeType !== 'all') {
        if (!['audio', 'video'].includes(contentType)) return jsonResponse(request, 400, { error: 'Choose Audio or Video for story-level access.' });
        storyId = Number(body?.storyId);
        if (!Number.isSafeInteger(storyId) || storyId <= 0) return jsonResponse(request, 400, { error: 'Invalid story selection.' });
        normalizedType = contentType;
        if (scopeType === 'episodes') episodeNumbers = normalizeEpisodeNumbers(body?.episodeNumbers);
        await validateContentGrantTarget(contentType, storyId, episodeNumbers);
      }
      const note = String(body?.note || '').trim().slice(0, 500);
      const result = await supabaseRequest('/rest/v1/user_content_access_grants', {
        method: 'POST',
        body: {
          user_id: userId,
          granted_by: user.id,
          scope_type: scopeType,
          content_type: normalizedType,
          story_id: storyId,
          episode_numbers: episodeNumbers,
          starts_at: new Date(Date.now() - 1000).toISOString(),
          expires_at: expiresAt,
          note,
        },
        headers: { Prefer: 'return=representation' },
      });
      if (!result.ok) return jsonResponse(request, 500, { error: 'Unable to save temporary content access.' });
      return jsonResponse(request, 200, { ok: true, action: 'content_granted', userId, expiresAt });
    }

    if (action === 'revoke_content') {
      const grantId = String(body?.grantId || '').trim();
      if (!validUuid(grantId)) return jsonResponse(request, 400, { error: 'Invalid grant id.' });
      const response = await supabaseRequest('/rest/v1/user_content_access_grants', {
        method: 'PATCH',
        body: { revoked_at: new Date().toISOString(), revoked_by: user.id },
        headers: { Prefer: 'return=representation' },
        params: { id: 'eq.' + grantId, user_id: 'eq.' + userId, revoked_at: 'is.null' },
      });
      if (!response.ok) return jsonResponse(request, 500, { error: 'Unable to revoke temporary access.' });
      const revokedRows = await response.json().catch(() => []);
      if (!Array.isArray(revokedRows) || !revokedRows.length) return jsonResponse(request, 404, { error: 'Active temporary grant was not found.' });
      return jsonResponse(request, 200, { ok: true, action: 'content_revoked', grantId });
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
    const rows = await supabaseJson('/rest/v1/user_vip_grants', {
      params: { select: 'expires_at', user_id: 'eq.' + user.id, limit: 1 },
    });
    const row = Array.isArray(rows) ? rows[0] : null;
    const active = Boolean(row) && (!row.expires_at || Date.parse(row.expires_at) > Date.now());
    // A temporary-grant store outage must not disable an independently valid VIP grant.
    let contentGrants = [];
    try {
      contentGrants = await activeContentGrantsForUser(user.id);
    } catch {
      contentGrants = [];
    }
    return jsonResponse(request, 200, { ok: true, active, expiresAt: active ? row.expires_at || null : null, source: active ? 'admin_vip' : null, contentGrants });
  } catch {
    return jsonResponse(request, 500, { error: 'VIP access verification failed.' });
  }
}
