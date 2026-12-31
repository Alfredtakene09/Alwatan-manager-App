import { parseBusinessDate } from "./cash-shift.js";

/** Date avancée uniquement par le banc de test (base « alwatan_test »), jamais en service. */
const testStart = process.env.ALWATAN_TEST_DATABASE_URL
  ? process.env.ALWATAN_TEST_CASH_VALIDATION_START
  : undefined;

/**
 * Première journée validée par le gestionnaire (somme comptée + décaissement).
 * Les journées d'avant n'ont jamais été validées : elles restent telles quelles dans le
 * solde, avec leurs dépenses et leurs parts médecins, et ne sont plus à valider.
 */
export const CASH_VALIDATION_START = parseBusinessDate(testStart ?? "2027-01-01");

export function isBeforeCashValidation(businessDate: Date) {
  return businessDate < CASH_VALIDATION_START;
}
