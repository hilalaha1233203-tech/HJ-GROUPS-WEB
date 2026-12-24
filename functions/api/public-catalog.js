const PUBLIC_CATALOG_R2_KEY = 'streaming-cache/public-catalog-v2.json';

const TABLES = {
  stories: [
    "id","title","genre","language","cover_url","cover_path",
    "description","status"
  ],
  episodes: [
    "id","story_id","episode_number","number","title","type","telegram_message_id",
    "telegram_import_key","telegram_source_channel","telegram_source_peer_id","file_url","audio_url","file_path","language","available",
    "access_type","created_at"
  ],
  books: [
    "id","title","author","description","type","category","language","cover_url",
    "cover_file_id","cover_path","file_url","file_id","file_path","telegram_message_id",
    "volumes","telegram_source_channel","telegram_source_peer_id","access_type","status"
  ],
  video_stories: [
    "id","title","category","language","cover_url","cover_file_id","cover_path",
    "telegram_message_id","access_type","status"
  ],
  video_episodes: [
    "id","video_story_id","number","title","type","file_id","file_url","file_path",
    "telegram_message_id","telegram_source_channel","telegram_source_peer_id","access_type","available","language"
  ],
};

function getEnv(env, ...keys) {
  for (const key of keys) {
    const value = String(env?.[key] ?? "").trim();
    if (value) return value;
  }
  return "";
}

function baseHeaders() {
  return new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=300, s-maxage=300",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Vary": "Accept-Encoding",
  });
}

const PUBLIC_CATALOG_PAGE_SIZE = 1000;
const PUBLIC_CATALOG_MAX_PAGES = 9;

async function fetchTable(supabaseUrl, supabaseKey, table, columns) {
  const rows = [];

  for (let page = 0; page < PUBLIC_CATALOG_MAX_PAGES; page += 1) {
    const start = page * PUBLIC_CATALOG_PAGE_SIZE;
    const params = new URLSearchParams({
      select: columns.join(","),
      order: "id.asc",
      limit: String(PUBLIC_CATALOG_PAGE_SIZE),
      offset: String(start),
    });

    const response = await fetch(
      supabaseUrl.replace(/\/+$/, "") + "/rest/v1/" + table + "?" + params.toString(),
      {
        method: "GET",
        headers: {
          apikey: supabaseKey,
          Accept: "application/json",
        },
      },
    );

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      if (
        response.status === 404 &&
        /could not find the table|schema cache|relation .* does not exist/i.test(body)
      ) {
        if (page === 0) return [];
        throw new Error("Supabase " + table + " disappeared during catalog pagination");
      }
      throw new Error("Supabase " + table + " request failed: HTTP " + response.status);
    }

    const batch = await response.json();
    if (!Array.isArray(batch)) {
      throw new Error("Supabase " + table + " returned an invalid catalog page");
    }
    rows.push(...batch);

    if (batch.length < PUBLIC_CATALOG_PAGE_SIZE) return rows;
  }

  throw new Error(
    "Supabase " + table + " exceeded the public catalog pagination safety limit (" +
    PUBLIC_CATALOG_PAGE_SIZE * PUBLIC_CATALOG_MAX_PAGES + " rows)",
  );
}

export async function onRequestGet(context) {
  const request = context.request;
  const url = new URL(request.url);

  if (request.headers.has("Authorization") || request.headers.has("Cookie")) {
    return new Response(
      JSON.stringify({ error: "PUBLIC_CATALOG_AUTH_NOT_SUPPORTED" }),
      { status: 400, headers: new Headers({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      }) },
    );
  }

  const isFresh = url.searchParams.has("refresh");
  const canonicalUrl = new URL(url);
  canonicalUrl.searchParams.delete("refresh");
  canonicalUrl.searchParams.set("catalog_version", "3");
  const cacheKey = new Request(canonicalUrl.toString(), { method: "GET" });
  const cache = caches.default;

  // Fresh admin refreshes bypass and replace the shared canonical cache.
  const cached = isFresh ? null : await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    headers.set("X-HJ-Public-Catalog-Cache", "HIT");
    return new Response(cached.body, {
      status: cached.status,
      headers,
    });
  }

  const supabaseUrl = getEnv(context.env, "VITE_SUPABASE_URL", "SUPABASE_URL");
  const supabaseKey = getEnv(
    context.env,
    "VITE_HJ_CLIENT_KEY",
    "VITE_SUPABASE_PUBLISHABLE_KEY",
    "VITE_SUPABASE_ANON_KEY",
    "SUPABASE_PUBLISHABLE_KEY",
  );

  if (!supabaseUrl || !supabaseKey) {
    return new Response(
      JSON.stringify({ error: "PUBLIC_CATALOG_SUPABASE_NOT_CONFIGURED" }),
      {
        status: 503,
        headers: new Headers({
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        }),
      },
    );
  }

  try {
    const [stories, episodes, books, videoStories, videoEpisodes] = await Promise.all([
      fetchTable(supabaseUrl, supabaseKey, "stories", TABLES.stories),
      fetchTable(supabaseUrl, supabaseKey, "episodes", TABLES.episodes),
      fetchTable(supabaseUrl, supabaseKey, "books", TABLES.books),
      fetchTable(supabaseUrl, supabaseKey, "video_stories", TABLES.video_stories),
      fetchTable(supabaseUrl, supabaseKey, "video_episodes", TABLES.video_episodes),
    ]);

    const headers = baseHeaders();
    headers.set("X-HJ-Public-Catalog-Cache", "MISS");

    const payload = {
      ok: true,
      catalogVersion: 3,
      stories: Array.isArray(stories) ? stories : [],
      episodes: Array.isArray(episodes) ? episodes : [],
      // Telegram access hashes are account-session scoped; keep them out of public and R2-cached catalog payloads.
      books: Array.isArray(books) ? books.map((book) => ({
        ...book,
        volumes: (Array.isArray(book.volumes) ? book.volumes : []).map((volume) => {
          const publicVolume = { ...(volume || {}) };
          delete publicVolume.telegramSourceAccessHash;
          delete publicVolume.telegram_source_access_hash;
          delete publicVolume.telegramSourceDocumentId;
          delete publicVolume.telegramSourceFileSize;
          delete publicVolume.telegramSourceMimeType;
          delete publicVolume.telegramSourceFileName;
          delete publicVolume.telegram_source_document_id;
          delete publicVolume.telegram_source_file_size;
          delete publicVolume.telegram_source_mime_type;
          delete publicVolume.telegram_source_file_name;
          return publicVolume;
        }),
      })) : [],
      videoStories: Array.isArray(videoStories) ? videoStories : [],
      videoEpisodes: Array.isArray(videoEpisodes) ? videoEpisodes : [],
    };
    const response = new Response(JSON.stringify(payload), { status: 200, headers });
    const tasks = [cache.put(cacheKey, response.clone())];
    if (context.env?.MEDIA_CACHE?.put) {
      tasks.push(context.env.MEDIA_CACHE.put(PUBLIC_CATALOG_R2_KEY, JSON.stringify(payload), {
        httpMetadata: {
          contentType: 'application/json; charset=utf-8',
          cacheControl: 'public, max-age=300',
        },
        customMetadata: {
          kind: 'public-catalog-backup',
          schemaVersion: '2',
          savedAt: new Date().toISOString(),
        },
      }).catch(() => null));
    }
    context.waitUntil(Promise.all(tasks).catch(() => null));
    return response;
  } catch (error) {
    const bucket = context.env?.MEDIA_CACHE;
    if (bucket?.get) {
      try {
        const object = await bucket.get(PUBLIC_CATALOG_R2_KEY);
        if (object) {
          const stale = JSON.parse(await object.text());
          if (
            stale?.ok === true &&
            stale?.catalogVersion === 3 &&
            Array.isArray(stale.stories) &&
            Array.isArray(stale.episodes) &&
            Array.isArray(stale.books) &&
            Array.isArray(stale.videoStories) &&
            Array.isArray(stale.videoEpisodes)
          ) {
            const staleHeaders = baseHeaders();
            staleHeaders.set('X-HJ-Public-Catalog-Cache', 'STALE');
            staleHeaders.set('X-HJ-Public-Catalog-Stale', 'true');
            staleHeaders.set('Cache-Control', 'public, max-age=60, s-maxage=60');
            staleHeaders.set('Warning', '110 - "Response is stale"');
            const response = new Response(JSON.stringify(stale), { status: 200, headers: staleHeaders });
            context.waitUntil(cache.put(cacheKey, response.clone()).catch(() => null));
            return response;
          }
        }
      } catch {
        // A missing/corrupt R2 backup must not hide the original Supabase failure.
      }
    }
    return new Response(
      JSON.stringify({
        error: 'PUBLIC_CATALOG_UNAVAILABLE',
        detail: String(error?.message || error).replace(/[\r\n]+/g, ' ').slice(0, 180),
      }),
      {
        status: 503,
        headers: new Headers({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        }),
      },
    );
  }
}
