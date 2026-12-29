import { parseBusinessDate } from "./cash-shift.js";

/**
 * Première journée validée par le gestionnaire (somme comptée + décaissement).
 * Les journées d'avant n'ont jamais été validées : elles restent telles quelles dans le
 * solde, avec leurs dépenses et leurs parts médecins, et ne sont plus à valider.
 */
export const CASH_VALIDATION_START = parseBusinessDate("2026-12-29");

export function isBeforeCashValidation(businessDate: Date) {
  return businessDate < CASH_VALIDATION_START;
}
