import {
  authenticateUser,
  isAdminUser,
  jsonResponse,
  readJsonBody,
  supabaseJson,
  supabaseRequest,
  validUuid,
} from './runtime.js';

const rateBuckets = new Map();
function rateLimit(key, limit = 30) {
  const now = Date.now();
  const item = rateBuckets.get(key);
  if (!item || now - item.startedAt >= 60_000) { rateBuckets.set(key, { startedAt: now, count: 1 }); return true; }
  item.count += 1;
  return item.count <= limit;
}
function cleanText(value, max) {
  return Array.from(String(value ?? '')).filter((ch) => {
    const code = ch.codePointAt(0) || 0;
    return code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
  }).join('').trim().slice(0, max);
}
function safePath(value) {
  const path = String(value || '/').trim();
  return path.startsWith('/') && !path.startsWith('//') && !path.includes(String.fromCharCode(92)) && !/[\r\n]/.test(path) ? path.slice(0, 500) : '/';
}

export async function createUserInboxMessage(userId, { createdBy = null, type = 'account_update', title, body = '', metadata = {} } = {}) {
  if (!validUuid(userId)) throw new Error('Invalid inbox recipient.');
  const cleanTitle = cleanText(title, 120);
  if (!cleanTitle) throw new Error('Inbox message title is required.');
  const safeMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  return supabaseRequest('/rest/v1/user_inbox_messages', {
    method: 'POST',
    body: {
      user_id: userId,
      created_by: validUuid(createdBy) ? createdBy : null,
      message_type: cleanText(type, 40) || 'account_update',
      title: cleanTitle,
      body: cleanText(body, 2000),
      metadata: safeMetadata,
    },
    headers: { Prefer: 'return=minimal' },
  });
}

async function listRegisteredUsers() {
  const users = [];
  for (let page = 1; page <= 6; page += 1) {
    const batch = await supabaseJson('/auth/v1/admin/users', { params: { page, per_page: 1000 } });
    const items = Array.isArray(batch?.users) ? batch.users : [];
    if (page === 6 && items.length) throw new Error('User audience exceeds the 5,000-account safe send limit. Narrow the audience before sending.');
    users.push(...items.filter((item) => item?.id && !item.deleted_at && item.is_anonymous !== true));
    if (items.length < 1000) return users;
  }
  return users;
}

export async function handleUserInbox(request) {
  const path = new URL(request.url).pathname;
  if (path !== '/api/inbox') return null;
  const user = await authenticateUser(request);
  if (!user?.id) return jsonResponse(request, 401, { error: 'Unauthorized' });
  if (!rateLimit('inbox:' + user.id)) return jsonResponse(request, 429, { error: 'Too many inbox requests.' });

  if (request.method === 'GET') {
    const requestedOffset = Number(new URL(request.url).searchParams.get('offset') || 0);
    const offset = Number.isSafeInteger(requestedOffset) && requestedOffset >= 0 && requestedOffset <= 10000 ? requestedOffset : 0;
    const rows = await supabaseJson('/rest/v1/user_inbox_messages', {
      params: { select: 'id,message_type,title,body,metadata,created_at,read_at', user_id: 'eq.' + user.id, order: 'created_at.desc', limit: 50, offset },
    });
    const messages = Array.isArray(rows) ? rows : [];
    let unreadCount = null;
    if (offset === 0) {
      unreadCount = messages.filter((item) => !item.read_at).length;
      try {
        const countResponse = await supabaseRequest('/rest/v1/user_inbox_messages', {
          method: 'HEAD',
          params: { select: 'id', user_id: 'eq.' + user.id, read_at: 'is.null' },
          headers: { Prefer: 'count=exact', 'Range-Unit': 'items', Range: '0-0' },
        });
        const total = countResponse.headers.get('Content-Range')?.match(/\/(\d+)$/)?.[1];
        if (countResponse.ok && total != null) unreadCount = Number(total);
      } catch {
        // Keep the visible-page count as a graceful fallback if exact counting is unavailable.
      }
    }
    return jsonResponse(request, 200, { ok: true, messages, hasMore: messages.length === 50, unreadCount });
  }

  if (request.method === 'PATCH') {
    const body = await readJsonBody(request);
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map(String).filter(validUuid))].slice(0, 50) : [];
    const params = { user_id: 'eq.' + user.id, read_at: 'is.null' };
    if (body?.all === true) {
      // Mark only the latest 50 inbox items in one bounded request.
      const rows = await supabaseJson('/rest/v1/user_inbox_messages', {
        params: { select: 'id', user_id: 'eq.' + user.id, read_at: 'is.null', order: 'created_at.desc', limit: 50 },
      });
      const selected = (Array.isArray(rows) ? rows : []).map((item) => item.id).filter(validUuid);
      if (!selected.length) return jsonResponse(request, 200, { ok: true, markedRead: 0 });
      params.id = 'in.(' + selected.join(',') + ')';
    } else {
      if (!ids.length) return jsonResponse(request, 400, { error: 'Choose inbox messages to mark as read.' });
      params.id = 'in.(' + ids.join(',') + ')';
    }
    const response = await supabaseRequest('/rest/v1/user_inbox_messages', {
      method: 'PATCH', params, body: { read_at: new Date().toISOString() }, headers: { Prefer: 'return=representation' },
    });
    if (!response.ok) return jsonResponse(request, 500, { error: 'Could not update inbox messages.' });
    const updated = await response.json().catch(() => []);
    return jsonResponse(request, 200, { ok: true, markedRead: Array.isArray(updated) ? updated.length : 0 });
  }
  return jsonResponse(request, 405, { error: 'Method not allowed' }, { Allow: 'GET, PATCH' });
}

export async function handleAdminInboxSend(request) {
  if (new URL(request.url).pathname !== '/api/admin/inbox/send') return null;
  const user = await authenticateUser(request);
  if (!user?.id) return jsonResponse(request, 401, { error: 'Unauthorized' });
  if (!isAdminUser(user)) return jsonResponse(request, 403, { error: 'Admin access required.' });
  if (request.method !== 'POST') return jsonResponse(request, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
  if (!rateLimit('inbox-admin:' + user.id, 5)) return jsonResponse(request, 429, { error: 'Please wait before sending another announcement.' });

  try {
    const body = await readJsonBody(request);
    const title = cleanText(body?.title, 120);
    const message = cleanText(body?.message, 2000);
    if (!title || !message) return jsonResponse(request, 400, { error: 'Enter a title and message.' });
    const kind = cleanText(body?.kind, 40) || 'announcement';
    const targetUrl = safePath(body?.targetUrl);
    const audience = await listRegisteredUsers();
    let sent = 0;
    for (let offset = 0; offset < audience.length; offset += 100) {
      const batch = audience.slice(offset, offset + 100).map((target) => ({
        user_id: target.id,
        created_by: user.id,
        message_type: kind,
        title,
        body: message,
        metadata: { targetUrl },
      }));
      const response = await supabaseRequest('/rest/v1/user_inbox_messages', {
        method: 'POST', body: batch, headers: { Prefer: 'return=minimal' },
      });
      if (!response.ok) return jsonResponse(request, 500, { error: 'Inbox announcement partially sent to ' + sent + ' accounts. Delivery stopped after a batch failure; do not retry immediately.', sent });
      sent += batch.length;
    }
    return jsonResponse(request, 200, { ok: true, sent, targetedUsers: audience.length });
  } catch (error) {
    return jsonResponse(request, 500, { error: String(error?.message || 'Inbox announcement failed.').slice(0, 240) });
  }
}
