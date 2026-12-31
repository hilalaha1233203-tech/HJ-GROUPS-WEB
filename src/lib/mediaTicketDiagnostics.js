export function getMediaTicketDiagnostics(response) {
  const headers = response?.headers
  const requestId = String(
    headers?.get?.('x-hj-request-id') ||
    headers?.get?.('x-request-id') ||
    headers?.get?.('cf-ray') ||
    headers?.get?.('x-correlation-id') ||
    ''
  ).trim().slice(0, 120) || null

  return {
    status: Number(response?.status) || null,
    ok: Boolean(response?.ok),
    contentType: String(headers?.get?.('content-type') || '').slice(0, 120) || null,
    requestId,
  }
}
