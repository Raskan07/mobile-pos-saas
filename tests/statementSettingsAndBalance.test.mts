/**
 * tests/statementSettingsAndBalance.test.mts
 *
 * Unit tests for Pro Statements default locks, zero-default Owner's Capital,
 * and stock-based Balance Sheet / Trial Balance settings normalization.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LOCKED_PRO_STATEMENTS,
  createDefaultStatementSettings,
  isProStatement,
  isStatementLocked,
  normalizeStatementSettings,
} from "../lib/types/statementSettings.ts";

test("default statement settings lock Trial Balance & GL and Bank & Cash Recon and set Owner Capital to 0", () => {
  const defaults = createDefaultStatementSettings("SHP-1001");

  assert.equal(defaults.ownersCapital, 0);
  assert.equal(defaults.totalLiabilities, 0);
  assert.equal(defaults.proStatementsUnlocked, false);
  assert.equal(defaults.includeLiquidCashInCurrentAssets, false);
  assert.equal(defaults.includeReceivablesInCurrentAssets, false);

  assert.deepEqual([...DEFAULT_LOCKED_PRO_STATEMENTS], [
    "trial_balance",
    "bank_cash_reconciliation",
  ]);

  assert.equal(isProStatement("trial_balance"), true);
  assert.equal(isProStatement("bank_cash_reconciliation"), true);
  assert.equal(isProStatement("pnl"), false);
  assert.equal(isProStatement("balance_sheet"), false);

  assert.equal(isStatementLocked("trial_balance", defaults), true);
  assert.equal(isStatementLocked("bank_cash_reconciliation", defaults), true);
  assert.equal(isStatementLocked("pnl", defaults), false);
  assert.equal(isStatementLocked("balance_sheet", defaults), false);
  assert.equal(isStatementLocked("sales_statement", defaults), false);
});

test("unlocking Pro Statements and configuring Total Liabilities & Owner Capital normalizes safely", () => {
  const unlocked = normalizeStatementSettings("SHP-1001", {
    proStatementsUnlocked: true,
    lockedStatements: {
      trial_balance: false,
      bank_cash_reconciliation: false,
    },
    totalLiabilities: 350000,
    liabilitiesNote: "Bank Business Loan",
    ownersCapital: 0,
    openingCashBalance: 25000,
    openingBankBalance: 120000,
    requiredSetupCompleted: true,
  });

  assert.equal(isStatementLocked("trial_balance", unlocked), false);
  assert.equal(isStatementLocked("bank_cash_reconciliation", unlocked), false);
  assert.equal(unlocked.ownersCapital, 0);
  assert.equal(unlocked.totalLiabilities, 350000);
  assert.equal(unlocked.liabilitiesNote, "Bank Business Loan");
  assert.equal(unlocked.openingCashBalance, 25000);
  assert.equal(unlocked.openingBankBalance, 120000);

  // Locking any individual statement overrides cleanly
  const customLock = normalizeStatementSettings("SHP-1001", {
    ...unlocked,
    lockedStatements: {
      ...unlocked.lockedStatements,
      cash_flow: true,
    },
  });
  assert.equal(isStatementLocked("cash_flow", customLock), true);
  assert.equal(isStatementLocked("trial_balance", customLock), false);
});

test("negative financial inputs are safely clamped to 0", () => {
  const sanitized = normalizeStatementSettings("SHP-1001", {
    ownersCapital: -5000,
    totalLiabilities: -1200,
    openingCashBalance: -100,
    openingBankBalance: -50,
    fixedAssetsValue: -300,
  });

  assert.equal(sanitized.ownersCapital, 0);
  assert.equal(sanitized.totalLiabilities, 0);
  assert.equal(sanitized.openingCashBalance, 0);
  assert.equal(sanitized.openingBankBalance, 0);
  assert.equal(sanitized.fixedAssetsValue, 0);
});
