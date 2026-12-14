import type { LicenseGate, LicenseNotice, LicenseStatus } from '@/types/api'
import { apiEnabled, http } from './client'

/** Infra license gate, notice, and the licence id from lc/status. */
export const licenseApi = {
  isRemote: (): boolean => apiEnabled(),

  gate: (): Promise<LicenseGate | null> => http.get<LicenseGate | null>('/license/gate'),

  notice: (): Promise<LicenseNotice | null> => http.get<LicenseNotice | null>('/license/notice'),

  /** licenceId from infra GET /license/status (lcStatus). */
  status: (): Promise<LicenseStatus | null> => http.get<LicenseStatus | null>('/license/status'),
}