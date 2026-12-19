import type { LicenseGate, LicenseNotice, LicenseStatus } from '@/types/api'
import { apiEnabled, http } from './client'

/** Infra license gate, notice, and the licence id from lc/status. */
export const licenseApi = {
  isRemote: (): boolean => apiEnabled(),

  gate: (): Promise<LicenseGate | null> => http.get<LicenseGate | null>('/license/gate'),

  notice: (): Promise<LicenseNotice | null> => http.get<LicenseNotice | null>('/license/notice'),

  /** Registration fields from infra GET /license/status (lcStatus). */
  status: (): Promise<LicenseStatus | null> => http.get<LicenseStatus | null>('/license/status'),

  /** Claim a base64 licence key on infra (after Google OAuth on the issuer). */
  register: (key: string): Promise<{ clientId: string; licenceId: string }> =>
    http.post<{ clientId: string; licenceId: string }>('/license/register', { key }),
}