import type { LicenseGate } from '@/types/api'

/** Commercial products that bind prepaid credit on this infra (see infra/models/product). */
export const PAID_PRODUCT_KEYS = ['venapce', 'surfstat', 'unexos'] as const

export type PaidProductKey = (typeof PAID_PRODUCT_KEYS)[number]

export function isPaidProductKey(value: string): value is PaidProductKey {
  return (PAID_PRODUCT_KEYS as readonly string[]).includes(value)
}

export function formatProductLabel(key: string): string {
  switch (key) {
    case 'venapce':
      return 'Venapce'
    case 'surfstat':
      return 'SurfStat'
    case 'unexos':
      return 'UNEXOS'
    default:
      return key
  }
}

/** True when infra has sighted a gated commercial product on this deployment. */
export function gateHasPaidProducts(gate: LicenseGate | null | undefined): boolean {
  return (gate?.products ?? []).some((p) => isPaidProductKey(p))
}