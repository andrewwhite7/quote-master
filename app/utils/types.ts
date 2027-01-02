import type { FinancingSettings, FinancingTerm } from './financing'
export interface LineItem {
  id: string
  name: string
  description?: string
  qty: number
  discount?: import('../../shared/utils/linePricing').LineDiscount
  /** Unit price before any whole-line discount. */
  price: number
  /** Unit cost. Internal only: never shown or shared with the customer. */
  cost?: number
  /** Pricebook item this came from, so pricebook edits can be pushed to it. */
  catalogId?: string
  variantId?: string
  /**
   * The warranty term sold on this line, in months (null = lifetime,
   * 0 = explicitly no warranty). Copied from the pricebook item when the
   * line is created; undefined = no term was stated for this line. The
   * warranty register reads this — it never invents a term.
   */
  warrantyMonths?: number | null
  /**
   * Set when a tech added this. Techs can change or remove only what they
   * added; anything the office put on the quote they can't reduce.
   */
  addedBy?: string
}

export interface QuoteOption {
  id: string
  /** Short tier label shown above the name, e.g. "Good", "Better", "Best". */
  tier: string
  name: string
  /** One-line pitch shown under the name. */
  tagline?: string
  /** Ribbon such as "Most popular". Empty = no ribbon. */
  badge?: string
  /** Customer-facing bullet points. */
  features: string[]
  /** e.g. "5-year spring warranty". Shown as a badge under the price. */
  warranty?: string
  /**
   * Structured warranty terms sold with this option, by part family
   * (months; null = lifetime; 0 = explicitly no coverage). Company data —
   * set on the template/option, never derived from the option's name.
   * Absent family = the option states no term for it; parts then inherit
   * the springs term unless parts is set (0 stops inheritance).
   */
  warrantyTerms?: WarrantyOptionTerms
  items: LineItem[]
  /**
   * Set when a tech added this. Techs can change or remove only what they
   * added; anything the office put on the quote they can't reduce.
   */
  addedBy?: string
}

/** A template is a ready-made set of options, e.g. the three spring packages. */
export interface Template {
  id: string
  name: string
  category: string
  options: QuoteOption[]
  /** Catalog ids offered as optional extras when this template starts a quote. */
  addOnIds: string[]
}

/** A choice within a pricebook item, e.g. a spring wire size or a door size. */
export interface Variant {
  id: string
  name: string
  price: number
  cost?: number
}

/** A pricebook entry used for quick-adding line items and optional add-ons. */
export interface CatalogItem {
  id: string
  category: string
  name: string
  /** Customer-facing description, carried onto the line item. */
  description?: string
  /** Plain name the customer sees on quotes. Lines copy it instead of the internal pricebook name. */
  customerName?: string
  /** Price/cost when the item has no variants. */
  price: number
  cost?: number
  /** e.g. "each", "pair", "ft". Shown after the quantity. */
  unit?: string
  /** Copied onto an option when this item is added and the option has no warranty yet. */
  warranty?: string
  /**
   * This item's warranty term in months (null = lifetime, 0 = explicitly
   * no warranty). Undefined = no term stated. Copied onto line items when
   * the item is added to a quote; the warranty register reads it from the
   * sold line.
   */
  warrantyMonths?: number | null
  /** If present, you pick one when adding the item; its price replaces the base price. */
  variants?: Variant[]
  /** Came from the generic starter pricebook and has not been priced yet (utils/starter.ts). */
  starter?: boolean
}

export interface AddOn {
  id: string
  name: string
  description?: string
  price: number
  cost?: number
  /** Customer ticked it (or you pre-ticked it). */
  selected: boolean
  /** Pricebook item this came from (lets the server check a tech's price). */
  catalogId?: string
  variantId?: string
  /** The pricebook item's warranty term in months (null = lifetime), carried onto the job line when chosen. */
  warrantyMonths?: number | null
  /**
   * Set when a tech added this. Techs can change or remove only what they
   * added; anything the office put on the quote they can't reduce.
   */
  addedBy?: string
}

export type QuoteStatus = 'draft' | 'sent' | 'approved' | 'declined'

/** Customer details as written on a quote (a snapshot at quote time). */
export interface Customer {
  name: string
  phone: string
  email: string
  address: string
}

/** A saved customer record (Customers tab). */
export interface SavedCustomer extends Customer {
  id: string
  notes: string
  createdAt: string
}

export interface Approval {
  optionId: string
  addOnIds: string[]
  total: number
  signedName: string
  signature?: string // PNG data URL
  at: string
  /**
   * 'device' = signed on your iPad/phone; 'link' = signed from the customer's link;
   * 'owner' = an owner/admin marked it approved (the customer said yes, no signature).
   */
  via?: 'device' | 'link' | 'owner'
  /** 'owner' approvals: who marked it approved. */
  markedBy?: string
  markedById?: string
  /**
   * Whether the customer saw per-line prices when they approved.
   * Missing on approvals from before this was recorded: the PDF then uses
   * the quote's current flag.
   */
  showItems?: boolean
  /** E-signature record: consent wording agreed to, and SHA-256 of the version signed. */
  consent?: string
  hash?: string
  userAgent?: string
  ip?: string
}

/** Customer activity on a quote, from the server (not part of the quote itself). */
export interface QuoteActivity {
  views: number
  lastViewed: string | null
}

export interface Quote {
  id: string
  number: number
  status: QuoteStatus
  createdAt: string
  updatedAt: string
  customer: Customer
  /** Saved customer this quote belongs to, if any. */
  customerId?: string
  /** Door/opener this quote is about, if the customer has equipment records. */
  equipmentId?: string
  title: string
  /**
   * Set while the title is still automatic (nobody typed their own). Holds the
   * title used while there's no customer name, e.g. the template name.
   */
  autoTitle?: string
  note: string
  options: QuoteOption[]
  addOns: AddOn[]
  /** Show each option's line-item breakdown to the customer. */
  showItems: boolean
  /** When the customer link was last refreshed with this version. */
  lastSentAt?: string
  /** Customer or owner declined this quote; null means it was explicitly reopened. */
  declinedAt?: string | null
  /** Last time someone marked this quote followed up. ISO time. Null clears it. */
  followedUpAt?: string | null
  /** Hidden from Needs follow-up until this ISO time. Null clears the snooze. */
  snoozeUntil?: string | null
  /** Owner stopped chasing. The quote stays sent. Null puts it back on the list once it is due. */
  lostAt?: string | null
  approval?: Approval
}

export interface Settings extends FinancingSettings {
  businessName: string
  phone: string
  email: string
  website: string
  license: string
  /** Shown on the quote as "Prepared by ...". */
  preparedBy: string
  /** Google rating and review count, shown near the approve button. Blank hides it. */
  rating: string
  reviewCount: string
  validDays: number
  terms: string
  /**
   * Order options are shown to the customer.
   * 'high-low' = top-down (Crisara: build bottom-up, present top-down).
   */
  presentOrder: 'high-low' | 'low-high' | 'as-built'
  nextNumber: number
  /** Next invoice number this device will propose (the server has the final say). */
  nextInvoiceNumber: number
  showMargins: boolean
  /** Company brand color: a key from BRAND_SWATCHES (utils/brand.ts). Missing = navy. */
  brand?: string
  /** Weekdays the company is closed (0 = Sunday … 6 = Saturday). Missing = Sundays. */
  closedDays?: number[]
  /** Public URL of the company logo (utils/logo.ts). Missing = no logo. */
  logo?: string
  /**
   * Company policy: may a warranty be transferred to a new homeowner when
   * the house sells? Missing/false = warranties end with the original buyer
   * (the register never promises transferability). Office can flip it in
   * Settings; the transfer action only appears when it's on.
   */
  warrantyTransferable?: boolean
  /** Set when the company was created through self-serve onboarding (never for True Safe / legacy orgs). */
  onboardedAt?: string
  /** Setup wizard progress, saved so a refresh or second device resumes. */
  onboarding?: { step: number, finished?: boolean }
  /** The Today "Getting started" card was dismissed (shared by the team). */
  checklistDismissed?: boolean
  /**
   * Needs follow-up list. Missing or true shows sent quotes with no answer
   * after 2 days. False hides the list. Nothing is emailed on its own.
   */
  quoteFollowUp?: boolean
  /**
   * Due for a tune-up list. Missing or true shows past customers whose last
   * visit is near the interval, or whose warranty ends soon. False hides it.
   * Nothing is emailed on its own.
   */
  tuneUpList?: boolean
  /** Months between tune-ups. Missing = 12. Clamped to 1–36 when the list is built. */
  tuneUpIntervalMonths?: number
  /**
   * Automatic customer emails. Missing or false = off. Nothing sends until
   * an owner or admin turns the switch on.
   */
  notifyJobBooked?: boolean
  notifyDayBefore?: boolean
  notifyJobFinished?: boolean
  /** Assigned-tech day-before, morning-of, and 1-hour-before emails. Missing = on. */
  notifyTechJobReminders?: boolean
  /** Reserved for #280. v1 is email only. */
  notifyChannel?: { job_booked?: 'email', day_before?: 'email', job_finished?: 'email' }
  /** Local quiet-hours start, inclusive. Missing = 21:00. */
  quietHoursStart?: string
  /** Local quiet-hours end, exclusive. Missing = 08:00. */
  quietHoursEnd?: string
  /** IANA timezone. Missing or invalid = America/Chicago. */
  timeZone?: string
  /** Direct Google review link. Blank = job-finished email has no review button. */
  reviewUrl?: string
  /** Short service-area text (city) shown on setup; informational. */
  serviceArea?: string
  /** Sales tax % entered in setup (informational; also written into the terms text). */
  salesTaxPercent?: number
  /** Warranty wording entered in setup (also written into the terms text). */
  warrantyText?: string
}

/** What a shared link carries. Costs and internal fields are stripped. */
export interface SharedQuote {
  previewMonths?: FinancingTerm
  previewApr?: number
  previewAprMax?: number
  /** Sanitized https:// financing application link. Missing hides Apply for financing. */
  financingApplicationUrl?: string
  v: 1
  n: number
  d: string
  c: Pick<Customer, 'name' | 'address'>
  t: string
  note: string
  si: boolean
  o: Array<Omit<QuoteOption, 'items'> & { items: Array<Omit<LineItem, 'cost' | 'id'>> }>
  a: Array<Omit<AddOn, 'cost'>>
  b: Pick<Settings, 'businessName' | 'phone' | 'email' | 'website' | 'license' | 'validDays' | 'terms' | 'preparedBy' | 'rating' | 'reviewCount' | 'presentOrder' | 'brand' | 'logo'>
}

// ---------------------------------------------------------------- jobs

/** In order. Cancelled sits outside the flow. */
export type JobStatus = 'scheduled' | 'in_progress' | 'completed' | 'invoiced' | 'paid' | 'cancelled'

export interface Job {
  source?: 'quick-bill'
  id: string
  createdAt: string
  updatedAt: string
  status: JobStatus
  /** Customer details on the job (copied from the quote or saved customer). */
  customer: Customer
  customerId?: string
  /** Where the work happens. Starts as the customer's address. */
  serviceAddress: string
  description: string
  /**
   * Internal shop notes for the office and the assigned tech. Never shown
   * on quotes, invoices, the customer portal, or customer emails.
   */
  notes?: string
  items: LineItem[]
  /** Local calendar day, YYYY-MM-DD. Empty = not scheduled yet. */
  scheduledDate: string
  /** e.g. "8–10 AM". Free text. */
  arrivalWindow: string
  /**
   * First assigned team member's user id. Empty = unassigned.
   * Kept in sync with assigneeIds[0] so older clients keep working.
   */
  assigneeId: string
  /** First assignee's name when assigned, so it shows offline and after they leave. */
  assigneeName: string
  /**
   * Every assigned team member, equal, no lead/helper. Missing on older
   * jobs: readers treat assigneeId as a one-item list.
   */
  assigneeIds?: string[]
  /** Names aligned with assigneeIds, stored so they show offline. */
  assigneeNames?: string[]
  /** The approved quote this job came from. */
  quoteId?: string
  /** Door/opener being worked on. */
  equipmentId?: string
  invoiceId?: string
  /**
   * Optional one-off parts/materials cost in dollars, for items that are
   * not on a line. Internal only: never shown to techs or customers.
   */
  partsCost?: number
  /**
   * ISO timestamp of the first entry into in_progress. Lives in the job's
   * data (no SQL column). Later status changes never overwrite it.
   */
  startedAt?: string
  /**
   * ISO timestamp of the first entry into completed/invoiced/paid. Lives in
   * the job's data (no SQL column); warranty coverage counts from this date.
   */
  completedAt?: string
  /**
   * Set on completed jobs imported from Housecall Pro job history. Money is
   * integer cents. The HCP invoice number is only a reference: no invoice row
   * exists, and nothing is sent or charged.
   */
  historical?: { source: 'hcp', externalId: string, invoiceNumber: string, totalCents: number, batch: string }
  /** Booking confirmation email. */
  confirmation?: (ConfirmationResult | { status?: undefined, to: string }) & { at: string }
  /** When the person ticked "Send confirmation email" at schedule time and it hasn't gone out yet. Cleared once sent. */
  confirmRequested?: string
}

export type PaymentMethod = 'card' | 'cash' | 'check' | 'zelle' | 'venmo'

export interface Payment {
  /** Stable id, so a payment syncs once (old payments may not have one). */
  id?: string
  method: PaymentMethod
  amount: number
  at: string
  /** User id of whoever recorded it, or 'stripe' when paid online. */
  by: string
  stripe?: { sessionId: string, paymentIntentId: string | null }
  /** Set when the office voids a mistaken manual payment. The row stays in history. */
  voidedAt?: string
  voidedBy?: string
  voidReason?: string
}

/** A deposit requested on an invoice: part of the total, not extra. */
export interface Deposit {
  type: 'amount' | 'percent'
  /** Dollars or percent, as entered. */
  value: number
  /** The dollar amount, worked out when it was requested. */
  amount: number
  requestedAt: string
}

export interface InvoiceSend { at: string, via: 'email' | 'shared' }

/** A card charge that was declined. Plain-language reason only, never card details. */
export interface CardDecline { at: string, reason: string }

export interface Invoice {
  id: string
  /** Proposed by the device; the server keeps it if free or gives the next one. */
  number: number
  createdAt: string
  updatedAt: string
  /** unpaid = nothing collected, partial = deposit/part payment, paid = in full. */
  status: 'unpaid' | 'partial' | 'paid'
  jobId: string
  quoteId?: string
  equipmentId?: string
  customer: Customer
  customerId?: string
  serviceAddress: string
  description: string
  items: LineItem[]
  total: number
  /** Deposit requested (not added to the total). */
  deposit?: Deposit
  /** Every payment, oldest first. `payment` is the old single-payment field. */
  payments?: Payment[]
  /** The payment that completed it (kept for old app versions). */
  payment?: Payment
  /** Set by the server when paid online through Stripe. */
  stripe?: { sessionId: string, paymentIntentId: string | null, eventId: string }
  /** Card payments that came in after it was already paid (refund one in Stripe). */
  stripeDuplicates?: Array<{ sessionId: string, paymentIntentId: string | null, amount: number, at: string }>
  sends?: InvoiceSend[]
  /** Declined in-app card charges, oldest first. Not payments. */
  declines?: CardDecline[]
  /** Latest send for older clients. Legacy copies are not sends. */
  lastSentAt?: string
  lastSentVia?: 'email' | 'shared' | 'copied'
}

// ---------------------------------------------------------------- equipment

export type EquipmentKind = 'door' | 'opener'

/** Spring details, for a door or a spring-only record. */
export interface SpringSpecs {
  wireSize?: string
  length?: string
  insideDiameter?: string
  wind?: 'left' | 'right' | ''
  cycleLife?: string
}

/** Warranty terms for the installed item. The register (phase 5) reads these. */
export interface EquipmentWarranty {
  /** e.g. "Lifetime spring", "5-year parts", "1-year labor". */
  tier: string
  partsMonths?: number
  laborMonths?: number
  /** Set directly, or worked out from install date + months. */
  expiresAt?: string
  notes?: string
}

/** A door or opener at a customer's address. */
export interface Equipment {
  id: string
  customerId: string
  kind: EquipmentKind
  brand: string
  model: string
  /** Door size, e.g. 16x7. Blank for openers. */
  size: string
  springSpecs?: SpringSpecs
  /** YYYY-MM-DD, or '' if unknown. */
  installDate: string
  warranty?: EquipmentWarranty
  notes: string
  createdAt: string
  updatedAt: string
}

// ---------------------------------------------------------------- photos

/** A job photo. The original full-resolution file is in storage; its path is here. */
export interface Photo {
  id: string
  jobId: string
  customerId?: string
  /** Which door/opener it shows, if known. */
  equipmentId?: string
  /** Storage path in the private job-photos bucket. */
  path: string
  contentType: string
  /** Bytes, for showing size before/after upload. */
  size: number
  width?: number
  height?: number
  caption?: string
  takenAt: string
  createdAt: string
}

// ---------------------------------------------------------------- warranties

/**
 * An option's sold warranty terms, by part family. Months of coverage;
 * null = lifetime; 0 = explicitly no coverage for that family.
 */
export interface WarrantyOptionTerms {
  springs?: number | null
  rollers?: number | null
  parts?: number | null
}

/** Component families coverage is tracked in. */
export type WarrantyComponentCategory =
  | 'springs' | 'rollers' | 'cables' | 'drums' | 'bearings'
  | 'hinges' | 'tube' | 'strut' | 'door' | 'opener' | 'other'

export interface WarrantyComponent {
  /** Stable within the record: the category, or category + equipmentId when a job covers two doors. */
  key: string
  category: WarrantyComponentCategory
  /** Display name, e.g. "Springs (pair)", copied from the sold line. */
  label: string
  /** Pricebook item this came from, when known. */
  catalogId?: string
  /** Door/opener this component belongs to, when known. */
  equipmentId?: string
  /** Months of coverage from the record's startDate. null = lifetime. */
  termMonths: number | null
  /** True when termMonths is null because the term is lifetime (vs. unknown). */
  lifetime: boolean
  /** YYYY-MM-DD. null when lifetime. */
  expiresAt: string | null
  /**
   * 'none' = sold with explicitly no warranty (e.g. strut). Such rows are
   * kept so the register can answer "not covered" instead of "no record".
   * 'manufacturer' = the maker's warranty (openers); no dates are invented.
   */
  coverage: 'covered' | 'none' | 'manufacturer'
  /** Set when a later job replaced this component on the same equipment. */
  supersededAt?: string
  supersededByJobId?: string
  notes?: string
}

export interface WarrantyClaim {
  id: string
  /** ISO timestamp logged. */
  at: string
  byUserId: string
  byName: string
  /** What the customer reported. */
  note: string
  /** Component keys the claim is about. */
  componentKeys: string[]
  /** The service job booked for the claim visit, once created. */
  visitJobId?: string
  /** Free-text outcome, filled in after the visit. */
  resolution?: string
  resolvedAt?: string
}

/**
 * One warranty record per job (or per manually entered past job). Component
 * names and dates only — never prices, costs or totals, so techs can read
 * coverage without seeing money.
 */
export interface WarrantyRecord {
  id: string
  source: 'job' | 'manual' | 'housecall'
  jobId?: string
  quoteId?: string
  invoiceId?: string
  customerId?: string
  /** Snapshot at install time (same shape as Job.customer). */
  customer: Customer
  serviceAddress: string
  equipmentId?: string
  /** Name of the sold option, e.g. "Premium Spring Renewal". Blank for manual records until set. */
  optionName?: string
  /** Coverage starts: the job's completion date, YYYY-MM-DD. */
  startDate: string
  components: WarrantyComponent[]
  claims: WarrantyClaim[]
  /** Office notes, including transfer history when a record changes hands. */
  notes?: string
  /** Record-level kill switch: coverage denied/voided (mistake, fraud, job deleted). */
  voidedAt?: string
  voidReason?: string
  /** True when any term was hand-edited away from the generated default. */
  edited?: boolean
  createdAt: string
  updatedAt: string
}

export type ConfirmationResult =
  | { status: 'sent' | 'redirected', to: string }
  | { status: 'skipped', reason: string }
