/**
 * lib/types/statementSettings.ts
 *
 * Pure multi-tenant Financial Statements & Pro Statements settings model and helpers.
 * Zero Firebase / Next.js runtime dependencies so it can be shared across UI,
 * accounting reports engine, and Node unit tests.
 */

import type { AccountingReportType } from "./accountingReport";

/** Statements locked by default until configured & unlocked in Settings → Statements */
export const DEFAULT_LOCKED_PRO_STATEMENTS: readonly AccountingReportType[] = [
  "trial_balance",
  "bank_cash_reconciliation",
] as const;

export interface ShopStatementSettings {
  shopId: string;
  /** Master unlock for Pro Statements (Trial Balance & GL, Bank & Cash Recon) */
  proStatementsUnlocked: boolean;
  /** Per-statement lock map (`true` = locked, `false` = unlocked) */
  lockedStatements: Partial<Record<AccountingReportType, boolean>>;
  /** Owner's paid-in capital (defaults strictly to 0) */
  ownersCapital: number;
  /** Total business liabilities / loans / obligations configured by owner */
  totalLiabilities: number;
  /** Optional description for configured liabilities (e.g. Bank Loan, Credit Line) */
  liabilitiesNote: string;
  /** Opening supplier payable outside Purchase Orders (default 0) */
  openingAccountsPayable: number;
  /** Opening Cash Drawer / Till Float balance (default 0) */
  openingCashBalance: number;
  /** Opening Bank Account balance (default 0) */
  openingBankBalance: number;
  /** Store Equipment / Fixtures / Fixed Assets value (default 0) */
  fixedAssetsValue: number;
  /** When false (default), Balance Sheet Current Assets strictly reflects shop stock value */
  includeLiquidCashInCurrentAssets: boolean;
  /** When false (default), Balance Sheet Current Assets excludes receivables */
  includeReceivablesInCurrentAssets: boolean;
  /** True once the owner has explicitly saved required financial setup in Settings */
  requiredSetupCompleted: boolean;
  updatedAt: number;
  updatedBy?: string;
}

export function createDefaultStatementSettings(shopId: string): ShopStatementSettings {
  return {
    shopId: (shopId || "").trim().toUpperCase(),
    proStatementsUnlocked: false,
    lockedStatements: {
      trial_balance: true,
      bank_cash_reconciliation: true,
    },
    ownersCapital: 0,
    totalLiabilities: 0,
    liabilitiesNote: "",
    openingAccountsPayable: 0,
    openingCashBalance: 0,
    openingBankBalance: 0,
    fixedAssetsValue: 0,
    includeLiquidCashInCurrentAssets: false,
    includeReceivablesInCurrentAssets: false,
    requiredSetupCompleted: false,
    updatedAt: 0,
  };
}

export function normalizeStatementSettings(
  shopId: string,
  raw?: Partial<ShopStatementSettings> | null
): ShopStatementSettings {
  const base = createDefaultStatementSettings(shopId);
  if (!raw || typeof raw !== "object") return base;

  const proUnlocked = Boolean(raw.proStatementsUnlocked);
  const rawLocks = raw.lockedStatements && typeof raw.lockedStatements === "object"
    ? raw.lockedStatements
    : {};

  const normalizedLocks: Partial<Record<AccountingReportType, boolean>> = { ...rawLocks };
  // Guarantee default lock state for Pro Statements unless explicitly unlocked
  for (const proId of DEFAULT_LOCKED_PRO_STATEMENTS) {
    if (typeof normalizedLocks[proId] !== "boolean") {
      normalizedLocks[proId] = !proUnlocked;
    }
  }

  return {
    shopId: (raw.shopId || shopId || "").trim().toUpperCase(),
    proStatementsUnlocked: proUnlocked,
    lockedStatements: normalizedLocks,
    ownersCapital: Math.max(0, Number(raw.ownersCapital) || 0),
    totalLiabilities: Math.max(0, Number(raw.totalLiabilities) || 0),
    liabilitiesNote: typeof raw.liabilitiesNote === "string" ? raw.liabilitiesNote.trim() : "",
    openingAccountsPayable: Math.max(0, Number(raw.openingAccountsPayable) || 0),
    openingCashBalance: Math.max(0, Number(raw.openingCashBalance) || 0),
    openingBankBalance: Math.max(0, Number(raw.openingBankBalance) || 0),
    fixedAssetsValue: Math.max(0, Number(raw.fixedAssetsValue) || 0),
    includeLiquidCashInCurrentAssets: Boolean(raw.includeLiquidCashInCurrentAssets),
    includeReceivablesInCurrentAssets: Boolean(raw.includeReceivablesInCurrentAssets),
    requiredSetupCompleted: Boolean(raw.requiredSetupCompleted),
    updatedAt: Number(raw.updatedAt) || 0,
    ...(raw.updatedBy ? { updatedBy: String(raw.updatedBy) } : {}),
  };
}

/**
 * Determines whether a given financial statement is currently locked for the shop.
 * By default, `trial_balance` and `bank_cash_reconciliation` are locked until unlocked in Settings.
 */
export function isStatementLocked(
  reportId: AccountingReportType,
  settings?: ShopStatementSettings | null
): boolean {
  const effective = settings || createDefaultStatementSettings("");
  const explicit = effective.lockedStatements?.[reportId];
  if (typeof explicit === "boolean") {
    return explicit;
  }
  if ((DEFAULT_LOCKED_PRO_STATEMENTS as readonly string[]).includes(reportId)) {
    return !effective.proStatementsUnlocked;
  }
  return false;
}

export function isProStatement(reportId: AccountingReportType): boolean {
  return (DEFAULT_LOCKED_PRO_STATEMENTS as readonly string[]).includes(reportId);
}
