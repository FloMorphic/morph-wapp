import type { LicenseGate, LicenseNotice } from '@/types/api'
import { apiEnabled, http } from './client'

/** Infra license gate and notice as cached by inflow-fusion on the backend. */
export const licenseApi = {
  isRemote: (): boolean => apiEnabled(),

  gate: (): Promise<LicenseGate | null> => http.get<LicenseGate | null>('/license/gate'),

  notice: (): Promise<LicenseNotice | null> => http.get<LicenseNotice | null>('/license/notice'),
}