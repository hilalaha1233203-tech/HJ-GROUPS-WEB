export function getMediaResourceDiagnostics(entries) {
  const resources = Array.from(entries || []).filter((entry) => entry?.entryType === 'resource')
  if (!resources.length) return null

  const correlatedEntry = [...resources].reverse().find((entry) =>
    entry?.serverTiming?.some((item) => item?.name === 'hj' && item.description)
  )
  const entry = correlatedEntry || resources[resources.length - 1]
  const requestId = correlatedEntry?.serverTiming?.find((item) => item?.name === 'hj')?.description || null
  const finitePositive = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null
  const finiteNumber = (value) => Number.isFinite(Number(value)) ? Number(value) : null

  return {
    requestId,
    responseStatus: finitePositive(entry.responseStatus),
    transferSize: finiteNumber(entry.transferSize),
    encodedBodySize: finiteNumber(entry.encodedBodySize),
  }
}
