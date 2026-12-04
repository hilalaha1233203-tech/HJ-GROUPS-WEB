const DEFAULT_SUPABASE_URL = 'https://yajkfglagnyvenddyvok.supabase.co';

const THUMBNAIL_MAX_BYTES = 80 * 1024;
const LARGE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_MULTIPART_BYTES = THUMBNAIL_MAX_BYTES + LARGE_MAX_BYTES + 64 * 1024;

async function readBoundedFormData(request, maxBytes) {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return { tooLarge: true };
  if (!request.body) return { error: true };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { error: true };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return { form: await new Response(bytes, { headers: request.headers }).formData() };
  } catch {
    return { error: true };
  }
}



function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function authorizeCoverAdmin(request, env) {
  const header = String(request.headers.get('authorization') || '');
  const token = /^Bearer\s+\S+$/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) return json(401, { error: 'Unauthorized' });
  const base = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const key = String(env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || env.VITE_HJ_CLIENT_KEY || '').trim();
  if (!key) return json(503, { error: 'Supabase public authentication key is not configured', code: 'COVER_AUTH_NOT_CONFIGURED' });

  let response;
  try {
    response = await fetch(base + '/auth/v1/user', {
      method: 'GET',
      headers: { apikey: key, Authorization: 'Bearer ' + token, Accept: 'application/json' },
    });
  } catch {
    return json(503, { error: 'Could not validate the admin session', code: 'COVER_AUTH_UNAVAILABLE' });
  }
  if (!response.ok) return json(401, { error: 'Unauthorized' });
  let user;
  try { user = await response.json(); } catch { return json(401, { error: 'Unauthorized' }); }
  if (!user?.id) return json(401, { error: 'Unauthorized' });
  if (user?.app_metadata?.role !== 'admin') return json(403, { error: 'Forbidden' });
  return null;
}

async function webpFile(form, key, maxBytes) {
  const file = form.get(key);
  if (!file || typeof file.arrayBuffer !== 'function') return { error: key + ' image is required' };
  if (String(file.type || '').toLowerCase() !== 'image/webp') return { error: key + ' must be WebP' };
  if (file.size < 12 || file.size > maxBytes) return { error: key + ' size is outside the allowed range' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ascii = (start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WEBP') return { error: key + ' is not a valid WebP container' };
  return { bytes };
}

async function digestCoverPair(thumbnail, large) {
  const combined = new Uint8Array(thumbnail.length + 1 + large.length);
  combined.set(thumbnail, 0);
  combined[thumbnail.length] = 0;
  combined.set(large, thumbnail.length + 1);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

function safePublicBase(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export async function onRequestPost(context) {
  const request = context.request;
  const env = context.env || {};
  const authError = await authorizeCoverAdmin(request, env);
  if (authError) return authError;

  const bucket = env.COVERS_BUCKET;
  if (!bucket || typeof bucket.put !== 'function') {
    return json(503, { error: 'Cover R2 bucket binding is missing', code: 'COVER_STORAGE_NOT_CONFIGURED' });
  }

  const parsed = await readBoundedFormData(request, MAX_MULTIPART_BYTES);
  if (parsed.tooLarge) return json(413, { error: 'Cover upload request exceeds the allowed size', code: 'COVER_REQUEST_TOO_LARGE' });
  if (parsed.error) return json(400, { error: 'Expected a valid bounded multipart image upload' });
  const form = parsed.form;

  const thumbnailResult = await webpFile(form, 'thumbnail', THUMBNAIL_MAX_BYTES);
  if (thumbnailResult.error) return json(413, { error: thumbnailResult.error, code: 'INVALID_COVER_THUMBNAIL' });
  const largeResult = await webpFile(form, 'large', LARGE_MAX_BYTES);
  if (largeResult.error) return json(413, { error: largeResult.error, code: 'INVALID_COVER_LARGE_IMAGE' });

  const width = Number(form.get('width'));
  const height = Number(form.get('height'));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 12000 || height > 12000) {
    return json(400, { error: 'Image dimensions are invalid', code: 'INVALID_COVER_DIMENSIONS' });
  }

  const publicBase = safePublicBase(env.COVER_PUBLIC_BASE_URL);
  if (publicBase === null) return json(503, { error: 'COVER_PUBLIC_BASE_URL must be a valid HTTPS origin', code: 'COVER_PUBLIC_BASE_URL_INVALID' });

  const thumbnail = thumbnailResult.bytes;
  const large = largeResult.bytes;
  const assetId = await digestCoverPair(thumbnail, large);
  const url = new URL(request.url);
  const branch = String(env.CF_PAGES_BRANCH || '').toLowerCase();
  const prefix = branch === 'main' || url.hostname === 'hj-groups-web.pages.dev' ? 'prod-' : 'preview-';
  const thumbnailName = prefix + assetId + '-400.webp';
  const largeName = prefix + assetId + '-800.webp';
  const metadata = {
    httpMetadata: {
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    },
    customMetadata: {
      originalWidth: String(width),
      originalHeight: String(height),
      variantSetHash: assetId,
    },
  };

  try {
    await bucket.put(thumbnailName, thumbnail, metadata);
    await bucket.put(largeName, large, metadata);
  } catch {
    return json(503, { error: 'Could not save cover image to R2', code: 'COVER_STORAGE_WRITE_FAILED' });
  }

  const path = publicBase ? publicBase + '/' + largeName : '/api/covers/' + largeName;
  const thumbnailUrl = publicBase ? publicBase + '/' + thumbnailName : '/api/covers/' + thumbnailName;
  return json(201, { ok: true, url: path, thumbnailUrl, path: assetId, width, height, thumbnailBytes: thumbnail.length, largeBytes: large.length });
}
