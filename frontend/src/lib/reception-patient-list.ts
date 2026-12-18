export type ReceptionPatientListFilters = {
  search: string
  historyMode: boolean
  from: string
  to: string
  createdById?: string
  doctorId?: string
  service?: string
}

export function canonicalReceptionServiceName(service: string): string {
  const normalized = service
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')

  if (normalized.includes('imager') || normalized.includes('radiolog') || normalized === 'radio') {
    return 'Imagerie'
  }
  return service.trim()
}

export function receptionRadioActivityAmountFcfa(patientCount: number): number {
  return Math.max(0, patientCount) * 10_000
}

export function buildReceptionPatientListParams(
  filters: ReceptionPatientListFilters,
): Record<string, string | undefined> {
  const query = filters.search.trim()
  if (query) return { q: query }

  const service = filters.service?.trim() || undefined
  if (filters.historyMode) {
    return { othersUntreated: '1', service }
  }

  return {
    from: filters.from,
    to: filters.to,
    createdById: filters.createdById,
    doctorId: filters.doctorId,
    service,
  }
}
