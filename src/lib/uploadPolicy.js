export const PUBLIC_AUDIO_UPLOAD_NOTICE =
  'Direct public audio uploads to Supabase Storage are disabled. Use the authenticated Cloudflare Telegram Bot API upload path or the Telegram import tool.';

export function isSupabasePublicAudioBucket(bucket) {
  return String(bucket || '').trim().toLowerCase() === 'audio';
}

export function assertUploadDestinationAllowed(bucket) {
  if (isSupabasePublicAudioBucket(bucket)) {
    throw new Error(PUBLIC_AUDIO_UPLOAD_NOTICE);
  }
}
