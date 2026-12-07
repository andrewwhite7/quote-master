/** Customer, job, and signer names. Inputs stop here; the server trims to the same length. */
export const CUSTOMER_NAME_MAX = 120
/** Show the "n/120 characters" hint once the name is this long. */
export const CUSTOMER_NAME_HINT_AT = 100

/** Trim, then keep the first CUSTOMER_NAME_MAX characters. Nothing is stored past the limit. */
export function clampCustomerName(name: string): string {
  return name.trim().slice(0, CUSTOMER_NAME_MAX)
}
