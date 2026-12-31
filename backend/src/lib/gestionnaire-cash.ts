import { InvoiceStatus, InvoiceType, ReceptionShiftSlot, UserRole } from "@prisma/client";
import { prisma } from "./db.js";
import {
  formatBusinessDate,
  inferShiftSlotFromDate,
  parseBusinessDate,
  SHIFT_SLOT_LABELS,
} from "./cash-shift.js";
import { comptabiliteInvoicePatientWhere } from "./patient-billing.js";
import { COLLECTED_INVOICE_TYPES, INVOICE_TYPE_LABELS, startOfDay } from "./revenue-stats.js";
import { CASH_VALIDATION_START, isBeforeCashValidation } from "./cash-validation-start.js";
import { applyDoctorShareCash, closureDoctorShareCashFcfa } from "./doctor-share-cash.js";
import { closureDayBounds } from "./cashier-personal-stats.js";
import { buildPharmacyDayClosureSnapshot } from "./pharmacy-day-closure.js";

type CashRegisterId = "reception" | "comptabilite";

const REGISTER_LABELS: Record<CashRegisterId, string> = {
  reception: "Caisse Réception",
  comptabilite: "Caisse Comptable",
};

function registerForRole(role: UserRole): CashRegisterId {
  return role === UserRole.RECEPTIONNISTE ? "reception" : "comptabilite";
}

/** Clôtures réception et pharmacie en attente du gestionnaire (sans celles d'avant la mise en route). */
export async function countPendingDayClosures() {
  const where = { validatedAt: null, businessDate: { gte: CASH_VALIDATION_START } };
  const [reception, pharmacy] = await Promise.all([
    prisma.receptionDayClosure.count({ where }),
    prisma.pharmacyDayClosure.count({ where }),
  ]);
  return reception + pharmacy;
}

/** Reprend les ventes et retours faits après la clôture, tant qu'elle n'est pas validée. */
export async function refreshUnvalidatedPharmacyClosure(id: string) {
  const closure = await prisma.pharmacyDayClosure.findUnique({ where: { id } });
  if (!closure || closure.validatedAt) return;
  const bounds = closureDayBounds(closure);
  if (!bounds) return;
  const day = formatBusinessDate(closure.businessDate);
  const snapshot = await buildPharmacyDayClosureSnapshot(closure.pharmacistId, bounds.from, {
    from: day,
    to: day,
  });
  await prisma.pharmacyDayClosure.updateMany({
    where: { id, validatedAt: null },
    data: {
      salesCount: snapshot.salesCount,
      returnsCount: snapshot.returnsCount,
      grossSalesFcfa: snapshot.grossSalesFcfa,
      returnsFcfa: snapshot.returnsFcfa,
      netFcfa: snapshot.netFcfa,
    },
  });
}

/**
 * Versements présents dans le solde. Une clôture y entre sans validation : la pharmacie pour
 * ses ventes nettes, la réception par ses factures ouvertes (computeGlobalCashBalance).
 * Dès que le gestionnaire saisit le montant réel, c'est lui qui compte.
 */
export async function closureVersementsFcfa() {
  const [pharmacyOpen, pharmacyCounted, receptionCounted] = await Promise.all([
    prisma.pharmacyDayClosure.aggregate({
      where: { validatedAt: null },
      _sum: { netFcfa: true },
    }),
    prisma.pharmacyDayClosure.aggregate({
      where: { validatedAt: { not: null } },
      _sum: { physicalCashFcfa: true },
    }),
    prisma.receptionDayClosure.aggregate({
      where: { validatedAt: { not: null } },
      _sum: { physicalCashFcfa: true },
    }),
  ]);
  return {
    pharmacyFcfa: (pharmacyOpen._sum.netFcfa ?? 0) + (pharmacyCounted._sum.physicalCashFcfa ?? 0),
    receptionFcfa: receptionCounted._sum.physicalCashFcfa ?? 0,
  };
}

/** Fige la somme comptée d'une clôture pharmacie. */
export async function validatePharmacyClosure(params: {
  id: string;
  gestionnaireId: string;
  expectedCashFcfa: number;
  physicalCashFcfa: number;
}) {
  await refreshUnvalidatedPharmacyClosure(params.id);
  await prisma.$transaction(async (tx) => {
    const closure = await tx.pharmacyDayClosure.findUnique({ where: { id: params.id } });
    if (!closure) throw new Error("NOT_FOUND");
    if (closure.validatedAt) throw new Error("ALREADY_VALIDATED");
    if (isBeforeCashValidation(closure.businessDate)) throw new Error("BEFORE_VALIDATION_START");
    const expectedCashFcfa = Math.max(0, closure.netFcfa);
    if (expectedCashFcfa !== params.expectedCashFcfa) throw new Error("EXPECTED_CHANGED");

    const claimed = await tx.pharmacyDayClosure.updateMany({
      where: { id: params.id, validatedAt: null },
      data: {
        validatedAt: new Date(),
        validatedById: params.gestionnaireId,
        expectedCashFcfa,
        physicalCashFcfa: params.physicalCashFcfa,
      },
    });
    if (claimed.count === 0) throw new Error("ALREADY_VALIDATED");

    await tx.auditLog.create({
      data: {
        userId: params.gestionnaireId,
        action: "PHARMACY_DAY_CLOSURE_VALIDATED",
        entity: "PharmacyDayClosure",
        entityId: params.id,
        metadata: { expectedCashFcfa, physicalCashFcfa: params.physicalCashFcfa },
      },
    });
  });
}

export async function disburseFromDayClosure(params: {
  closure: {
    id: string;
    receptionistId: string;
    businessDate: Date;
    shiftSlot: ReceptionShiftSlot | null;
    collectedFcfa: number;
    expensesFcfa: number;
    netFcfa: number;
    closedAt: Date;
    comment: string | null;
  };
  gestionnaireId: string;
  /** Somme attendue affichée au gestionnaire : refus si elle a changé depuis. */
  expectedCashFcfa: number;
  /** Somme réellement comptée dans la caisse. */
  physicalCashFcfa: number;
  validationComment?: string;
}) {
  if (isBeforeCashValidation(params.closure.businessDate)) {
    throw new Error("BEFORE_VALIDATION_START");
  }
  const shiftSlot =
    params.closure.shiftSlot ??
    inferShiftSlotFromDate(params.closure.closedAt) ??
    ReceptionShiftSlot.MORNING;

  const dayStart = startOfDay(params.closure.businessDate);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);

  const unsettled = await prisma.invoice.findMany({
    where: {
      issuedById: params.closure.receptionistId,
      type: { in: COLLECTED_INVOICE_TYPES },
      status: { not: InvoiceStatus.CANCELLED },
      cashSettlementLine: null,
      ...comptabiliteInvoicePatientWhere(),
      OR: [
        { status: InvoiceStatus.PAID, paidAt: { gte: dayStart, lt: dayEnd } },
        {
          type: InvoiceType.CONSULTATION,
          status: InvoiceStatus.PENDING,
          createdAt: { gte: dayStart, lt: dayEnd },
        },
      ],
    },
    select: { id: true, amountFcfa: true },
  });

  const systemTotalFcfa =
    unsettled.length > 0
      ? unsettled.reduce((sum, row) => sum + row.amountFcfa, 0)
      : params.closure.collectedFcfa;
  const closureNetFcfa = Math.max(0, params.closure.netFcfa);
  const withheldFcfa = Math.min(closureNetFcfa, await closureDoctorShareCashFcfa());
  const expectedCashFcfa = closureNetFcfa - withheldFcfa;
  if (expectedCashFcfa !== params.expectedCashFcfa) throw new Error("EXPECTED_CHANGED");
  const physicalCashFcfa = params.physicalCashFcfa;
  const disbursementFcfa = physicalCashFcfa;

  const comment = [
    `Clôture de journée validée — ${formatBusinessDate(params.closure.businessDate)}`,
    withheldFcfa > 0
      ? `Parts médecins déduites : ${withheldFcfa.toLocaleString("fr-FR")} FCFA`
      : null,
    params.closure.comment?.trim(),
    params.validationComment?.trim(),
  ]
    .filter(Boolean)
    .join(" · ");

  return prisma.$transaction(async (tx) => {
    // Réserve la clôture : deux validations simultanées ne décaissent qu'une fois.
    const claimed = await tx.receptionDayClosure.updateMany({
      where: { id: params.closure.id, validatedAt: null },
      data: { validatedAt: new Date(), validatedById: params.gestionnaireId },
    });
    if (claimed.count === 0) throw new Error("ALREADY_VALIDATED");

    const existing = await tx.receptionCashSettlement.findUnique({
      where: {
        receptionistId_businessDate_shiftSlot: {
          receptionistId: params.closure.receptionistId,
          businessDate: params.closure.businessDate,
          shiftSlot,
        },
      },
    });

    let settlementId: string;

    if (existing) {
      await tx.receptionCashSettlement.update({
        where: { id: existing.id },
        data: {
          accountantId: params.gestionnaireId,
          systemTotalFcfa: Math.max(existing.systemTotalFcfa, systemTotalFcfa),
          physicalCashFcfa: existing.physicalCashFcfa + physicalCashFcfa,
          disbursementFcfa: existing.disbursementFcfa + disbursementFcfa,
          varianceFcfa:
            existing.disbursementFcfa +
            disbursementFcfa -
            Math.max(existing.systemTotalFcfa, systemTotalFcfa),
          comment: [existing.comment, comment].filter(Boolean).join(" · ") || null,
          settledAt: new Date(),
        },
      });
      settlementId = existing.id;

      if (unsettled.length) {
        const fresh = await tx.invoice.findMany({
          where: {
            id: { in: unsettled.map((row) => row.id) },
            cashSettlementLine: null,
          },
          select: { id: true },
        });
        if (fresh.length) {
          await tx.receptionCashSettlementLine.createMany({
            data: fresh.map((invoice) => ({
              settlementId,
              invoiceId: invoice.id,
            })),
          });
        }
      }
    } else {
      const settlement = await tx.receptionCashSettlement.create({
        data: {
          receptionistId: params.closure.receptionistId,
          accountantId: params.gestionnaireId,
          businessDate: params.closure.businessDate,
          shiftSlot,
          systemTotalFcfa,
          physicalCashFcfa,
          disbursementFcfa,
          varianceFcfa: disbursementFcfa - systemTotalFcfa,
          isCoherent:
            params.closure.expensesFcfa === 0 && disbursementFcfa === systemTotalFcfa,
          comment: comment || null,
        },
      });
      settlementId = settlement.id;

      if (unsettled.length) {
        await tx.receptionCashSettlementLine.createMany({
          data: unsettled.map((invoice) => ({
            settlementId,
            invoiceId: invoice.id,
          })),
        });
      }
    }

    if (withheldFcfa > 0) await applyDoctorShareCash(tx, withheldFcfa);

    await tx.receptionDayClosure.update({
      where: { id: params.closure.id },
      data: {
        validationComment: params.validationComment?.trim() || null,
        expectedCashFcfa,
        physicalCashFcfa,
        settlementId,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: params.gestionnaireId,
        action: "RECEPTION_DAY_CLOSURE_VALIDATED",
        entity: "ReceptionDayClosure",
        entityId: params.closure.id,
        metadata: {
          settlementId,
          businessDate: formatBusinessDate(params.closure.businessDate),
          receptionistId: params.closure.receptionistId,
          netFcfa: disbursementFcfa,
          expectedCashFcfa,
          collectedFcfa: params.closure.collectedFcfa,
          autoDisbursement: true,
        },
      },
    });

    return { settlementId, disbursedFcfa: disbursementFcfa };
  });
}

/**
 * Corrige un montant réel déjà saisi, autant de fois que nécessaire. L'heure de la première
 * saisie ne bouge pas : elle sépare les dépenses déjà comptées de celles faites ensuite.
 */
export async function correctClosureCash(params: {
  id: string;
  source: "reception" | "pharmacie";
  gestionnaireId: string;
  /** Montant affiché au gestionnaire : refus s'il a été corrigé entre-temps. */
  currentCashFcfa: number;
  physicalCashFcfa: number;
}) {
  const { id, currentCashFcfa, physicalCashFcfa } = params;
  const where = { id, validatedAt: { not: null }, physicalCashFcfa: currentCashFcfa };
  const data = { physicalCashFcfa, validatedById: params.gestionnaireId };

  return prisma.$transaction(async (tx) => {
    let settlementId: string | null = null;
    if (params.source === "pharmacie") {
      const updated = await tx.pharmacyDayClosure.updateMany({ where, data });
      if (updated.count === 0) throw new Error("AMOUNT_CHANGED");
    } else {
      const updated = await tx.receptionDayClosure.updateMany({ where, data });
      if (updated.count === 0) throw new Error("AMOUNT_CHANGED");
      const closure = await tx.receptionDayClosure.findUniqueOrThrow({
        where: { id },
        include: { settlement: true },
      });
      if (closure.settlement) {
        settlementId = closure.settlement.id;
        const disbursementFcfa =
          closure.settlement.disbursementFcfa + physicalCashFcfa - currentCashFcfa;
        await tx.receptionCashSettlement.update({
          where: { id: settlementId },
          data: {
            accountantId: params.gestionnaireId,
            physicalCashFcfa:
              closure.settlement.physicalCashFcfa + physicalCashFcfa - currentCashFcfa,
            disbursementFcfa,
            varianceFcfa: disbursementFcfa - closure.settlement.systemTotalFcfa,
            isCoherent:
              closure.expensesFcfa === 0 &&
              disbursementFcfa === closure.settlement.systemTotalFcfa,
          },
        });
      }
    }
    await tx.auditLog.create({
      data: {
        userId: params.gestionnaireId,
        action: "DAY_CLOSURE_CASH_CORRECTED",
        entity: params.source === "pharmacie" ? "PharmacyDayClosure" : "ReceptionDayClosure",
        entityId: id,
        metadata: { previousCashFcfa: currentCashFcfa, physicalCashFcfa },
      },
    });
    return { settlementId: settlementId ?? id };
  });
}

export async function listDisbursementHistory(filters: {
  from?: string;
  to?: string;
}) {
  const fromDate = filters.from ? parseBusinessDate(filters.from) : null;
  const toDate = filters.to ? parseBusinessDate(filters.to) : null;
  if (toDate) toDate.setDate(toDate.getDate() + 1);

  const period = {
    ...(fromDate ? { gte: fromDate } : {}),
    ...(toDate ? { lt: toDate } : {}),
  };
  const [rows, pharmacyRows] = await Promise.all([
    prisma.receptionCashSettlement.findMany({
      where: { settledAt: period },
      orderBy: { settledAt: "desc" },
      take: 500,
      include: {
        receptionist: { select: { firstName: true, lastName: true, role: true } },
        accountant: { select: { firstName: true, lastName: true } },
        _count: { select: { lines: true } },
      },
    }),
    prisma.pharmacyDayClosure.findMany({
      where: { validatedAt: { not: null, ...period } },
      orderBy: { validatedAt: "desc" },
      take: 500,
      include: pharmacyClosureUsers,
    }),
  ]);

  const receptionHistory = rows.map((row) => ({
    id: row.id,
    settledAt: row.settledAt.toISOString(),
    businessDate: formatBusinessDate(row.businessDate),
    shiftSlot: row.shiftSlot,
    shiftLabel: SHIFT_SLOT_LABELS[row.shiftSlot],
    registerId: registerForRole(row.receptionist.role),
    registerLabel: REGISTER_LABELS[registerForRole(row.receptionist.role)],
    amountFcfa: row.disbursementFcfa,
    transactionCount: row._count.lines,
    cashierName: `${row.receptionist.firstName} ${row.receptionist.lastName}`.trim(),
    gestionnaireName: `${row.accountant.firstName} ${row.accountant.lastName}`.trim(),
    comment: row.comment,
  }));
  return [...receptionHistory, ...pharmacyRows.map(serializePharmacyDisbursement)].sort((a, b) =>
    b.settledAt.localeCompare(a.settledAt),
  );
}

const pharmacyClosureUsers = {
  pharmacist: { select: { firstName: true, lastName: true } },
  validatedBy: { select: { firstName: true, lastName: true } },
} as const;

function serializePharmacyDisbursement(row: {
  id: string;
  businessDate: Date;
  validatedAt: Date | null;
  closedAt: Date;
  physicalCashFcfa: number | null;
  salesCount: number;
  pharmacist: { firstName: string; lastName: string };
  validatedBy: { firstName: string; lastName: string } | null;
}) {
  return {
    id: row.id,
    settledAt: (row.validatedAt ?? row.closedAt).toISOString(),
    businessDate: formatBusinessDate(row.businessDate),
    registerLabel: "Pharmacie",
    amountFcfa: row.physicalCashFcfa ?? 0,
    transactionCount: row.salesCount,
    cashierName: `${row.pharmacist.firstName} ${row.pharmacist.lastName}`.trim(),
    gestionnaireName: row.validatedBy
      ? `${row.validatedBy.firstName} ${row.validatedBy.lastName}`.trim()
      : "—",
    comment: null,
  };
}

export async function getDisbursementDetail(id: string) {
  const row = await prisma.receptionCashSettlement.findUnique({
    where: { id },
    include: {
      receptionist: { select: { firstName: true, lastName: true, role: true } },
      accountant: { select: { firstName: true, lastName: true } },
      lines: {
        include: {
          invoice: {
            select: {
              id: true,
              invoiceNumber: true,
              amountFcfa: true,
              type: true,
            },
          },
        },
      },
    },
  });
  if (!row) {
    const pharmacy = await prisma.pharmacyDayClosure.findFirst({
      where: { id, validatedAt: { not: null } },
      include: pharmacyClosureUsers,
    });
    if (!pharmacy) throw new Error("NOT_FOUND");
    return serializePharmacyDisbursement(pharmacy);
  }

  const registerId = registerForRole(row.receptionist.role);
  return {
    id: row.id,
    settledAt: row.settledAt.toISOString(),
    businessDate: formatBusinessDate(row.businessDate),
    shiftSlot: row.shiftSlot,
    shiftLabel: SHIFT_SLOT_LABELS[row.shiftSlot],
    registerId,
    registerLabel: REGISTER_LABELS[registerId],
    amountFcfa: row.disbursementFcfa,
    transactionCount: row.lines.length,
    cashierName: `${row.receptionist.firstName} ${row.receptionist.lastName}`.trim(),
    gestionnaireName: `${row.accountant.firstName} ${row.accountant.lastName}`.trim(),
    comment: row.comment,
    transactions: row.lines.map((line) => ({
      id: line.invoice.id,
      invoiceNumber: line.invoice.invoiceNumber,
      typeLabel: INVOICE_TYPE_LABELS[line.invoice.type] ?? line.invoice.type,
      amountFcfa: line.invoice.amountFcfa,
    })),
  };
}
