import { receptionistShiftLabel } from "../lib/reception-shift.js";
import { Router } from "express";
import { z } from "zod";
import { InvoiceStatus, InvoiceType, PatientCategory, UserRole, VisitStatus, type Prisma } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { generateInvoiceNumber, generatePatientCode } from "../lib/patient-code.js";
import { computeConsultationAmounts } from "../lib/consultation-amounts.js";
import { ageUnitSchema, refinePatientAge } from "../lib/patient-age.js";
import {
  DEFAULT_STAFF_DISCOUNT_PERCENT,
  resolveConsultationBilling,
  resolveEditedConsultationAmount,
  shouldCreateImmediateInvoice,
  withPatientDiscount,
} from "../lib/patient-billing.js";
import { loadRegisteredOperations } from "../lib/registered-operations.js";
import {
  aggregateCollectedBetween,
  COLLECTED_INVOICE_TYPES,
  sumRegisteredPatientsConsultationsFcfa,
  sumRegisteredPatientsEntriesFcfa,
} from "../lib/revenue-stats.js";
import {
  buildRegistrationReport,
  buildRegistrationSummary,
  operationDoctorShareFcfa,
  registrationActivityDoctorShares,
} from "../lib/registration-summary.js";
import { applyDoctorSharesToVisit } from "../lib/recalculate-employee-compensation.js";
import { sumExpensesForCashierBetween } from "../lib/cashier-personal-stats.js";
import { CASH_COLLECTOR_ROLES } from "../lib/cash-shift.js";
import { resolveConsultationFeeForPatientDoctor } from "../lib/consultation-validity.js";
import {
  consultationInvoiceCreateData,
  consultationInvoiceUpdateData,
} from "../lib/consultation-invoice.js";
import {
  archiveVisitsForReconsultation,
  planReconsultation,
} from "../lib/reconsultation.js";
import {
  PATIENT_ALREADY_CONSULTED_CODE,
  PATIENT_ALREADY_CONSULTED_MESSAGE,
  PATIENT_HAS_DATA_CODE,
  PATIENT_HAS_DATA_MESSAGE,
  PATIENT_HAS_PAYMENTS_CODE,
  PATIENT_HAS_PAYMENTS_MESSAGE,
  assertPatientDeletable,
  findPatientIdsDeletionLocked,
} from "../lib/patient-payment-guard.js";
import { forceDeletePatientCascade } from "../lib/patient-admin-delete.js";
import { reopenVisitForNewConsultation, reregistrationRequired } from "../lib/visit-reregistration.js";
import {
  activeExamInvoices,
  mapCombinedExamPayment,
  mapInvoicePayment,
} from "../lib/visit-exam-payment.js";
import {
  findDuplicatePatient,
  findPatientForDossierFusion,
  serializePatientForDuplicate,
} from "../lib/duplicate-detection.js";
import {
  isUsablePatientPhone,
  mergePatientIntoCanonical,
  phonesMatchForDossierReuse,
} from "../lib/merge-patients.js";
import { duplicateErrorResponse } from "../lib/duplicate-error.js";
import { selectableDoctorByIdWhere, resolveDoctorConsultationAmount } from "../lib/doctor-compensation.js";
import { isUiActionPermitted, requireAuth, requireModule, requireUiAction } from "../middleware/auth.js";
import { isAllowedReceptionReduction } from "../lib/reception-reduction.js";
import {
  canAccessModule,
  canReduceExamPrices,
  isReceptionExamReductionCapped,
  isDirectionOrGestionnaire,
  type AppUserRole,
} from "../lib/roles.js";
import {
  EXTERNAL_PATIENT_VISIT_NOTE,
  buildExternalPatientVisitNote,
  extractExternalPatientService,
  isExternalPatientVisit,
} from "../lib/visit-external.js";
import {
  colleagueHistorySince,
  otherReceptionistsUntreatedPatientsWhere,
  patientsInDoctorScopeWhere,
  patientRegisteredInPeriodWhere,
  receptionistOwnPatientsWhere,
  receptionistScopeUserId,
} from "../lib/reception-scope.js";
import {
  clinicServiceFilterWhere,
  isKinesitherapieServiceName,
  resolveActiveClinicServiceByName,
  resolveVisitClinicServiceId,
  resolveDoctorClinicServices,
} from "../lib/clinic-service-exam.js";

const router = Router();
router.use(requireAuth);

const patientSchema = z
  .object({
    firstName: z.string().min(2),
    lastName: z.string().min(2),
    age: z.number().int().min(0).optional(),
    ageUnit: ageUnitSchema,
    phone: z.string().optional(),
    service: z.string().max(120).optional(),
    gender: z.string().optional(),
    dateOfBirth: z.string().optional(),
    address: z.string().optional(),
    category: z.nativeEnum(PatientCategory).optional(),
    recommendedByName: z.string().optional(),
    /** Patient ONG / partenaire : organisation qui prend en charge. */
    ongName: z.string().max(160).optional(),
    /** Patient personnel : % de réduction sur tout le parcours (20 par défaut). */
    discountPercent: z.number().int().min(0).max(100).nullable().optional(),
    /** Médecin traitant permanent du dossier (optionnel) */
    treatingDoctorId: z.string().nullable().optional(),
  })
  .superRefine((data, ctx) => {
    refinePatientAge(data, ctx);
  });

const treatingDoctorSelect = {
  id: true,
  firstName: true,
  lastName: true,
} as const;

function normalizeRecommendedByName(name?: string | null) {
  const trimmed = name?.trim();
  return trimmed ? trimmed : null;
}

/** Seuls l'administrateur et le gestionnaire enregistrent un patient personnel ou changent sa réduction. */
function canManageStaffPatients(role: string) {
  return role === "ADMIN" || role === "GESTIONNAIRE";
}

const STAFF_PATIENT_FORBIDDEN = "Seuls l'administrateur ou le gestionnaire peuvent enregistrer un patient personnel.";

/** % enregistré sur la fiche : seulement pour le personnel. */
function staffDiscountPercentField(category: PatientCategory, requested?: number | null) {
  if (category !== PatientCategory.PERSONNEL) return null;
  return requested ?? DEFAULT_STAFF_DISCOUNT_PERCENT;
}

function resolvePatientCategory(category?: PatientCategory | null) {
  if (!category) return PatientCategory.STANDARD;
  return category;
}

function normalizeTreatingDoctorId(value?: string | null) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

async function assertSelectableTreatingDoctor(treatingDoctorId: string | null | undefined) {
  const normalized = normalizeTreatingDoctorId(treatingDoctorId);
  if (!normalized) return normalized;
  const doctor = await prisma.user.findFirst({
    where: selectableDoctorByIdWhere(normalized),
  });
  if (!doctor) {
    throw new Error("TREATING_DOCTOR_INVALID");
  }
  return normalized;
}

const REDUCTION_ADMIN_ONLY = "Seul l'administrateur peut appliquer une réduction.";

const receptionUpdateSchema = patientSchema.safeExtend({
  doctorId: z.string().optional(),
  consultationAmountFcfa: z.number().int().positive().optional(),
  reductionFcfa: z.number().int().min(0).optional(),
});

const receptionistPatientEditSchema = z
  .object({
    firstName: z.string().min(2),
    lastName: z.string().min(2),
    age: z.number().int().min(0).optional(),
    ageUnit: ageUnitSchema,
    phone: z
      .string()
      .optional()
      .refine((value) => !value?.trim() || value.replace(/\D/g, "").length >= 6, {
        message: "Le téléphone doit contenir au moins 6 chiffres.",
      }),
    service: z.string().max(120).optional(),
    doctorId: z.string().optional(),
    /** Patient ONG : partenaire qui prend en charge. */
    ongName: z.string().max(160).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    refinePatientAge(data, ctx);
  });

const ACTIVE_CONSULTATION_STATUSES: VisitStatus[] = [
  VisitStatus.WAITING_CONSULTATION,
  VisitStatus.IN_CONSULTATION,
  VisitStatus.NEEDS_SURGERY,
  VisitStatus.NEEDS_HOSPITALIZATION,
  VisitStatus.AWAITING_ACCOUNTING,
];

const consultationVisitInclude = {
  assignedDoctor: { select: { id: true, firstName: true, lastName: true } },
  assignedClinicService: { select: { name: true } },
  consultation: {
    select: {
      doctorId: true,
      labExamReductionFcfa: true,
      doctor: { select: { id: true, firstName: true, lastName: true } },
    },
  },
  invoices: {
    where: {
      type: { in: [InvoiceType.CONSULTATION, InvoiceType.LAB_EXAM] },
      status: { not: InvoiceStatus.CANCELLED },
    },
    orderBy: { createdAt: "desc" as const },
    include: {
      payments: {
        select: { paidAt: true },
        orderBy: { paidAt: "asc" as const },
      },
    },
  },
};

async function findPrintableConsultationVisit(patientId: string) {
  const hasBill = (visit: {
    consultationFeeFcfa: number | null
    invoices: unknown[]
  }) =>
    (visit.consultationFeeFcfa != null && visit.consultationFeeFcfa > 0) ||
    visit.invoices.length > 0

  const activeVisit = await prisma.visit.findFirst({
    where: {
      patientId,
      status: { in: ACTIVE_CONSULTATION_STATUSES },
    },
    orderBy: { createdAt: "desc" },
    include: consultationVisitInclude,
  });

  if (activeVisit && hasBill(activeVisit)) return activeVisit;

  const billedVisit = await prisma.visit.findFirst({
    where: {
      patientId,
      status: { not: VisitStatus.CANCELLED },
      OR: [
        { consultationFeeFcfa: { gt: 0 } },
        { invoices: { some: { type: InvoiceType.CONSULTATION } } },
      ],
    },
    orderBy: { createdAt: "desc" },
    include: consultationVisitInclude,
  });

  if (billedVisit) return billedVisit;
  if (activeVisit) return activeVisit;

  return prisma.visit.findFirst({
    where: {
      patientId,
      status: { not: VisitStatus.CANCELLED },
    },
    orderBy: { createdAt: "desc" },
    include: consultationVisitInclude,
  });
}

const mapConsultationPayment = mapInvoicePayment;

function mapConsultationVisitForReception(
  visit: NonNullable<Awaited<ReturnType<typeof findPrintableConsultationVisit>>>,
) {
  const consultationInvoice = visit.invoices.find((invoice) => invoice.type === InvoiceType.CONSULTATION);
  const labInvoices = visit.invoices.filter((invoice) => invoice.type === InvoiceType.LAB_EXAM);
  const doctor = visit.assignedDoctor ?? visit.consultation?.doctor ?? null;
  const doctorId = visit.assignedDoctorId ?? visit.consultation?.doctorId ?? null;
  const serviceName =
    extractExternalPatientService(visit.notes) ||
    visit.assignedClinicService?.name ||
    null;
  const examLine =
    labInvoices.length > 0 &&
    !consultationInvoice &&
    (visit.consultationFeeFcfa ?? 0) <= 0;

  if (examLine) {
    const reductionFcfa = Math.max(0, visit.consultation?.labExamReductionFcfa ?? 0);
    const netFcfa = labInvoices.reduce((sum, invoice) => sum + invoice.amountFcfa, 0);
    const grossFcfa = netFcfa + reductionFcfa;
    const orderedLabInvoices = activeExamInvoices(labInvoices);
    return {
      id: visit.id,
      doctorId,
      doctor,
      serviceName,
      billingKind: "exam" as const,
      consultationFeeFcfa: grossFcfa,
      reductionFcfa,
      consultationAmountFcfa: grossFcfa || null,
      invoiceNumber: orderedLabInvoices.map((invoice) => invoice.invoiceNumber).join(" + ") || null,
      totalFcfa: netFcfa,
      consultationPayment: mapCombinedExamPayment(orderedLabInvoices),
    };
  }

  const amounts = computeConsultationAmounts(
    visit.consultationFeeFcfa,
    visit.reductionFcfa,
    consultationInvoice?.amountFcfa,
  );

  return {
    id: visit.id,
    doctorId,
    doctor,
    serviceName,
    billingKind: "consultation" as const,
    sessionsCount: visit.sessionsCount ?? null,
    sessionPriceFcfa: visit.sessionPriceFcfa ?? null,
    consultationFeeFcfa: amounts.consultationFeeFcfa,
    reductionFcfa: amounts.reductionFcfa,
    consultationAmountFcfa: amounts.consultationFeeFcfa || null,
    invoiceNumber: consultationInvoice?.invoiceNumber ?? null,
    totalFcfa: amounts.totalFcfa,
    consultationPayment: mapConsultationPayment(consultationInvoice),
  };
}

/** Aligne une consultation déjà encaissée sur le nouveau prix, sans changer le jour de caisse. */
async function syncPaidConsultationAmount(
  tx: Prisma.TransactionClient,
  invoice: { id: string; paidAt: Date | null; createdAt: Date },
  amountFcfa: number,
  recordedById: string,
) {
  const cashAt = invoice.paidAt ?? invoice.createdAt;
  await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      amountFcfa,
      paidAmountFcfa: amountFcfa,
      status: amountFcfa > 0 ? InvoiceStatus.PAID : InvoiceStatus.CANCELLED,
      paidAt: amountFcfa > 0 ? cashAt : null,
    },
  });

  const payments = await tx.invoicePayment.findMany({
    where: { invoiceId: invoice.id },
    orderBy: { paidAt: "asc" },
  });
  if (!payments.length) {
    if (amountFcfa > 0) {
      await tx.invoicePayment.create({
        data: {
          invoiceId: invoice.id,
          amountFcfa,
          recordedById,
          paidAt: cashAt,
        },
      });
    }
    return;
  }

  await tx.invoicePayment.update({
    where: { id: payments[0].id },
    data: { amountFcfa },
  });
  if (payments.length > 1) {
    await tx.invoicePayment.updateMany({
      where: { invoiceId: invoice.id, id: { not: payments[0].id } },
      data: { amountFcfa: 0 },
    });
  }
}

async function syncVisitClinicService(
  tx: Prisma.TransactionClient,
  patientId: string,
  serviceName: string | null,
  previousServiceName?: string | null,
) {
  const clinicService = await resolveActiveClinicServiceByName(tx, serviceName);
  const previousName = previousServiceName?.trim() || "";
  const previousService = previousName
    ? await resolveActiveClinicServiceByName(tx, previousName)
    : null;

  // Le service choisi à la réception suit sur la visite en cours et sur
  // celles encore rattachées à l'ancien service du dossier. Une visite déjà
  // terminée dans un autre service (réorientation) garde le sien.
  await tx.visit.updateMany({
    where: {
      patientId,
      status: { not: VisitStatus.CANCELLED },
      OR: [
        { assignedClinicServiceId: null },
        { status: { in: [VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION] } },
        ...(previousService ? [{ assignedClinicServiceId: previousService.id }] : []),
      ],
    },
    data: { assignedClinicServiceId: clinicService?.id ?? null },
  });
  if (clinicService) {
    await tx.patient.update({
      where: { id: patientId },
      data: { service: clinicService.name },
    });
  }
}

async function syncWaitingVisit(
  tx: Prisma.TransactionClient,
  patientId: string,
  doctorId: string | undefined,
  consultationAmountFcfa: number | undefined,
  reductionFcfa: number | undefined,
  issuedById: string,
) {
  if (!doctorId && consultationAmountFcfa === undefined && reductionFcfa === undefined) return;

  const patient = await tx.patient.findUnique({ where: { id: patientId } });
  if (!patient) return;

  let visit = await tx.visit.findFirst({
    where: {
      patientId,
      status: { in: [VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION] },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!visit) {
    visit = await tx.visit.findFirst({
      where: { patientId, status: { not: VisitStatus.CANCELLED } },
      orderBy: { createdAt: "desc" },
    });
  }

  let resolvedAmount = consultationAmountFcfa;
  if (doctorId) {
    const doctor = await tx.user.findFirst({
      where: selectableDoctorByIdWhere(doctorId),
      include: { employee: true },
    });
    if (doctor) {
      const previousDoctorId = visit?.assignedDoctorId ?? null;
      const editedAmount = resolveEditedConsultationAmount({
        doctorChanged: Boolean(previousDoctorId && doctorId !== previousDoctorId),
        configuredAmount: resolveDoctorConsultationAmount(doctor),
        requestedAmount: consultationAmountFcfa,
        previousFee: visit?.consultationFeeFcfa ?? 0,
      });
      resolvedAmount = resolveDoctorConsultationAmount(doctor, editedAmount);
    }
  }

  const nextReduction =
    resolvedAmount != null && (reductionFcfa ?? 0) > resolvedAmount ? 0 : reductionFcfa;
  const billing = resolveConsultationBilling(
    patient.category,
    resolvedAmount,
    nextReduction ?? 0,
    patient.discountPercent,
  );

  if (!visit) {
    if (!doctorId && consultationAmountFcfa === undefined) return;
    visit = await tx.visit.create({
      data: {
        patientId,
        status: VisitStatus.WAITING_CONSULTATION,
        createdById: issuedById,
        assignedDoctorId: doctorId,
        consultationFeeFcfa: billing.consultationAmountFcfa || undefined,
        reductionFcfa: billing.reductionFcfa,
      },
    });
  } else {
    visit = await tx.visit.update({
      where: { id: visit.id },
      data: {
        assignedDoctorId: doctorId ?? visit.assignedDoctorId,
        consultationFeeFcfa: doctorId || consultationAmountFcfa !== undefined
          ? billing.consultationAmountFcfa || null
          : visit.consultationFeeFcfa,
        reductionFcfa: billing.reductionFcfa,
      },
    });
  }

  if (doctorId) {
    await tx.consultation.updateMany({
      where: { visitId: visit.id },
      data: { doctorId },
    });
  }

  if (billing.billableAmountFcfa > 0) {
    const existingInvoice = await tx.invoice.findFirst({
      where: { visitId: visit.id, type: InvoiceType.CONSULTATION },
    });

    if (
      existingInvoice &&
      (existingInvoice.status === InvoiceStatus.PAID ||
        existingInvoice.status === InvoiceStatus.PARTIALLY_PAID)
    ) {
      await syncPaidConsultationAmount(
        tx,
        existingInvoice,
        billing.billableAmountFcfa,
        issuedById,
      );
      if (doctorId) await applyDoctorSharesToVisit(tx, visit.id, doctorId);
      return;
    }

    if (existingInvoice) {
      await tx.invoice.update({
        where: { id: existingInvoice.id },
        data: consultationInvoiceUpdateData(patient.category, billing.billableAmountFcfa),
      });
    } else {
      await tx.invoice.create({
        data: consultationInvoiceCreateData(patient.category, {
          invoiceNumber: await generateInvoiceNumber(tx),
          patientId,
          visitId: visit.id,
          amountFcfa: billing.billableAmountFcfa,
          issuedById,
        }),
      });
    }
  } else {
    const existingInvoice = await tx.invoice.findFirst({
      where: { visitId: visit.id, type: InvoiceType.CONSULTATION },
    });
    if (
      existingInvoice &&
      (existingInvoice.status === InvoiceStatus.PAID ||
        existingInvoice.status === InvoiceStatus.PARTIALLY_PAID)
    ) {
      await syncPaidConsultationAmount(tx, existingInvoice, 0, issuedById);
      if (doctorId) await applyDoctorSharesToVisit(tx, visit.id, doctorId);
      return;
    }
    if (existingInvoice) {
      await tx.invoice.delete({ where: { id: existingInvoice.id } });
    }
  }
  if (doctorId) await applyDoctorSharesToVisit(tx, visit.id, doctorId);
}

/** Ligne examen / externe : garder le service, le médecin et appliquer la réduction sur la facture. */
async function syncExamRegistrationLine(
  tx: Prisma.TransactionClient,
  patientId: string,
  doctorId: string | undefined,
  consultationAmountFcfa: number | undefined,
  reductionFcfa: number | undefined,
  serviceName: string | undefined,
  issuedById: string,
  role: AppUserRole,
) {
  const visit = await tx.visit.findFirst({
    where: { patientId, status: { not: VisitStatus.CANCELLED } },
    orderBy: { createdAt: "desc" },
    include: {
      consultation: { select: { id: true, labExamReductionFcfa: true } },
      invoices: {
        where: {
          status: { not: InvoiceStatus.CANCELLED },
          type: { in: [InvoiceType.CONSULTATION, InvoiceType.LAB_EXAM] },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!visit) return false;

  const consultationInvoices = visit.invoices.filter((invoice) => invoice.type === InvoiceType.CONSULTATION);
  const labInvoices = visit.invoices.filter((invoice) => invoice.type === InvoiceType.LAB_EXAM);
  const isExamLine =
    labInvoices.length > 0 &&
    consultationInvoices.length === 0 &&
    (visit.consultationFeeFcfa ?? 0) <= 0;
  if (!isExamLine) return false;

  const currentReduction = Math.max(0, visit.consultation?.labExamReductionFcfa ?? 0);
  const currentNet = labInvoices.reduce((sum, invoice) => sum + invoice.amountFcfa, 0);
  const currentGross = currentNet + currentReduction;
  const gross =
    consultationAmountFcfa != null && consultationAmountFcfa > 0
      ? consultationAmountFcfa
      : currentGross;
  const reduction = Math.max(0, reductionFcfa ?? currentReduction);
  if (reduction > gross) throw new Error("REDUCTION_TOO_HIGH");
  if (reduction > currentReduction && !canReduceExamPrices(role)) {
    throw new Error("REDUCTION_FORBIDDEN");
  }
  if (
    reduction > currentReduction &&
    isReceptionExamReductionCapped(role) &&
    !isAllowedReceptionReduction(gross, reduction)
  ) {
    throw new Error("REDUCTION_PERCENT_INVALID");
  }
  // Patient personnel : au moins sa réduction (20 % par défaut).
  const patientRow = await tx.patient.findUnique({
    where: { id: patientId },
    select: { category: true, discountPercent: true },
  });
  const appliedReduction = withPatientDiscount(patientRow, gross, reduction);
  const net = Math.max(0, gross - appliedReduction);

  const nextDoctorId = doctorId?.trim() || null;
  await tx.visit.update({
    where: { id: visit.id },
    data: {
      ...(nextDoctorId ? { assignedDoctorId: nextDoctorId } : {}),
      ...(serviceName !== undefined && isExternalPatientVisit(visit.notes)
        ? { notes: buildExternalPatientVisitNote(serviceName) }
        : {}),
    },
  });
  if (visit.consultation) {
    await tx.consultation.update({
      where: { id: visit.consultation.id },
      data: {
        labExamReductionFcfa: appliedReduction,
        ...(nextDoctorId ? { doctorId: nextDoctorId } : {}),
      },
    });
  }
  const currentTotal = currentNet > 0 ? currentNet : labInvoices.length;
  let allocated = 0;
  for (let index = 0; index < labInvoices.length; index += 1) {
    const invoice = labInvoices[index]!;
    const share =
      index === labInvoices.length - 1
        ? Math.max(0, net - allocated)
        : Math.round((net * (currentNet > 0 ? invoice.amountFcfa : 1)) / currentTotal);
    allocated += share;
    if (invoice.status === InvoiceStatus.PAID || invoice.status === InvoiceStatus.PARTIALLY_PAID) {
      await syncPaidConsultationAmount(tx, invoice, share, issuedById);
    } else {
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { amountFcfa: share },
      });
    }
  }

  if (nextDoctorId) {
    await applyDoctorSharesToVisit(tx, visit.id, nextDoctorId);
  }

  return true;
}

router.get("/", async (req, res) => {
  const user = req.user!;
  const role = user.role as AppUserRole;
  const canFullList =
    canAccessModule(role, "reception") || canAccessModule(role, "comptabilite");
  const canSearchDossier = canAccessModule(role, "dossier-patient");
  if (!canFullList && !canSearchDossier) {
    return res.status(403).json({ error: "Accès refusé" });
  }

  const q = String(req.query.q ?? "").trim();
  const category = req.query.category as string | undefined;
  const fromParam = String(req.query.from ?? req.query.date ?? "").trim();
  const toParam = String(req.query.to ?? "").trim();
  const createdById = String(req.query.createdById ?? "").trim();
  const service = String(req.query.service ?? "").trim();
  const serviceWhere = service ? clinicServiceFilterWhere(service) : {};
  const doctorId = String(req.query.doctorId ?? "").trim();
  const requestedIds = [
    ...new Set(
      String(req.query.ids ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].slice(0, 2000);
  const terms = q.split(/\s+/).filter(Boolean);
  if (!canFullList && terms.length === 0) {
    return res.json([]);
  }
  const ownScope = receptionistOwnPatientsWhere(user, createdById);
  const wantsColleagueHistory = String(req.query.othersUntreated ?? "") === "1";
  const canSeeColleagueHistory =
    user.role === UserRole.RECEPTIONNISTE ||
    user.role === UserRole.ADMIN ||
    user.role === UserRole.GESTIONNAIRE ||
    user.role === UserRole.COMPTABLE;
  const othersUntreated = wantsColleagueHistory && canSeeColleagueHistory;
  const listScope = othersUntreated
    ? otherReceptionistsUntreatedPatientsWhere(
        user.role === UserRole.RECEPTIONNISTE ? user.id : null,
        colleagueHistorySince(),
      )
    : ownScope;

  function parseDayStart(value: string): Date | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split("-").map(Number);
    const start = new Date();
    start.setFullYear(year, month - 1, day);
    start.setHours(0, 0, 0, 0);
    return start;
  }

  let createdAtFilter: { gte?: Date; lt?: Date } | undefined;
  const fromDay = parseDayStart(fromParam);
  const toDay = parseDayStart(toParam || fromParam);
  if ((fromDay || toDay) && !othersUntreated) {
    createdAtFilter = {};
    if (fromDay) createdAtFilter.gte = fromDay;
    if (toDay) {
      const end = new Date(toDay);
      end.setDate(end.getDate() + 1);
      createdAtFilter.lt = end;
    }
  }

  const doctorPatientWhere = await patientsRegisteredForDoctorWhere(doctorId);
  const excludeExternalExams = String(req.query.excludeExternalExams ?? "") === "1";
  const andFilters: Prisma.PatientWhereInput[] = [];
  if (excludeExternalExams) {
    andFilters.push({
      visits: {
        some: {
          status: { not: VisitStatus.CANCELLED },
          OR: [
            { notes: null },
            { NOT: { notes: { contains: EXTERNAL_PATIENT_VISIT_NOTE } } },
          ],
        },
      },
    });
  }
  if (createdAtFilter && !requestedIds.length) {
    // Un ancien dossier revu (nouvelle visite, examens, changement de service) apparaît
    // à la date de cette activité, pas seulement à sa date de création.
    andFilters.push(
      patientRegisteredInPeriodWhere(createdAtFilter, receptionistScopeUserId(user, createdById)),
    );
  }
  if (doctorPatientWhere) andFilters.push(doctorPatientWhere);
  if (terms.length > 0) {
    andFilters.push(
      ...terms.map((term) => ({
        OR: [
          { code: { contains: term, mode: "insensitive" as const } },
          { firstName: { contains: term, mode: "insensitive" as const } },
          { lastName: { contains: term, mode: "insensitive" as const } },
          { phone: { contains: term, mode: "insensitive" as const } },
        ],
      })),
    );
  }

  const patients = await prisma.patient.findMany({
    where: requestedIds.length
        ? {
          id: { in: requestedIds },
          ...ownScope,
        }
      : {
          ...listScope,
          ...(category ? { category: category as PatientCategory } : {}),
          ...serviceWhere,
          ...(andFilters.length > 0 ? { AND: andFilters } : {}),
        },
    include: {
      treatingDoctor: { select: treatingDoctorSelect },
      createdBy: { select: { id: true, firstName: true, lastName: true } },
      updatedBy: { select: { id: true, firstName: true, lastName: true } },
      visits: {
        where: { status: { not: VisitStatus.CANCELLED } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          createdBy: { select: { id: true, firstName: true, lastName: true } },
          createdAt: true,
        },
      },
      invoices: {
        where: {
          type: { in: [InvoiceType.CONSULTATION, InvoiceType.LAB_EXAM] },
          status: { not: InvoiceStatus.CANCELLED },
        },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          id: true,
          invoiceNumber: true,
          type: true,
          status: true,
          amountFcfa: true,
          paidAmountFcfa: true,
          visitId: true,
          createdAt: true,
        },
      },
    },
    orderBy: [{ createdAt: "desc" }, { code: "desc" }],
    ...(requestedIds.length || createdAtFilter || terms.length ? {} : { take: othersUntreated ? 500 : 50 }),
  });

  const lockedIds = await findPatientIdsDeletionLocked(patients.map((p) => p.id));

  // Réceptionniste ciblé : la ligne montre ce qu'il a encaissé lui-même sur la période,
  // pas la consultation encaissée par un collègue qui a ouvert le dossier.
  const collectorId = canFullList ? receptionistScopeUserId(user, createdById) : null;
  const collector = collectorId
    ? await prisma.user.findUnique({
        where: { id: collectorId },
        select: { id: true, firstName: true, lastName: true },
      })
    : null;
  const collectorInvoicesByPatient = new Map<
    string,
    Array<{
      id: string;
      invoiceNumber: string;
      status: InvoiceStatus;
      amountFcfa: number;
      paidAmountFcfa: number;
      createdAt: Date;
    }>
  >();
  if (collector && patients.length > 0) {
    const collectorInvoices = await prisma.invoice.findMany({
      where: {
        patientId: { in: patients.map((p) => p.id) },
        type: { in: COLLECTED_INVOICE_TYPES },
        status: { not: InvoiceStatus.CANCELLED },
        OR: [
          {
            payments: {
              some: {
                recordedById: collector.id,
                ...(createdAtFilter ? { paidAt: createdAtFilter } : {}),
              },
            },
          },
          {
            issuedById: collector.id,
            payments: { none: {} },
            ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
          },
        ],
      },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        patientId: true,
        invoiceNumber: true,
        status: true,
        amountFcfa: true,
        paidAmountFcfa: true,
        createdAt: true,
      },
    });
    for (const { patientId, ...invoice } of collectorInvoices) {
      if (!patientId) continue;
      const list = collectorInvoicesByPatient.get(patientId) ?? [];
      list.push(invoice);
      collectorInvoicesByPatient.set(patientId, list);
    }
  }

  return res.json(
    patients.map((patient) => {
      const { invoices, visits, ...rest } = patient;
      const collected = collectorInvoicesByPatient.get(patient.id);
      if (collector && collected?.length) {
        return {
          ...rest,
          registeredBy: collector,
          lastRegisteredAt:
            visits[0] && visits[0].createdAt > rest.createdAt ? visits[0].createdAt : rest.createdAt,
          canDelete: canFullList && !lockedIds.has(patient.id),
          consultationPayment: mapCombinedExamPayment(collected),
        };
      }
      // Même colonne « paiement » : consultation si présente, sinon montant labo (patients externes).
      const consultationInvoice = invoices.find((invoice) => invoice.type === InvoiceType.CONSULTATION);
      const latestLabInvoice = invoices.find((invoice) => invoice.type === InvoiceType.LAB_EXAM);
      const visitLabInvoices = latestLabInvoice
        ? invoices.filter(
            (invoice) =>
              invoice.type === InvoiceType.LAB_EXAM && invoice.visitId === latestLabInvoice.visitId,
          )
        : [];
      const mappedConsultation = mapConsultationPayment(consultationInvoice);
      const payment = consultationInvoice
        ? // ONG / partenaire : pas d'encaissement à la réception (l'admin la marque payée).
          mappedConsultation && rest.category === PatientCategory.ONG
          ? { ...mappedConsultation, payable: false }
          : mappedConsultation
        : mapCombinedExamPayment(visitLabInvoices);
      return {
        ...rest,
        registeredBy: visits[0]?.createdBy ?? rest.createdBy,
        lastRegisteredAt:
          visits[0] && visits[0].createdAt > rest.createdAt ? visits[0].createdAt : rest.createdAt,
        canDelete: canFullList && !lockedIds.has(patient.id),
        consultationPayment: canFullList ? payment : null,
      };
    }),
  );
});

router.get("/receptionists", requireModule("reception"), async (req, res) => {
  const user = req.user!;
  if (user.role === UserRole.RECEPTIONNISTE) {
    return res.json([]);
  }

  const users = await prisma.user.findMany({
    where: { role: UserRole.RECEPTIONNISTE, active: true },
    select: { id: true, firstName: true, lastName: true },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });

  return res.json(
    users.map((item) => ({
      id: item.id,
      name: `${item.firstName} ${item.lastName}`.trim(),
    })),
  );
});

function parseDayStart(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const start = new Date();
  start.setFullYear(year, month - 1, day);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** Patients du médecin : ses visites, ou tout dossier enregistré dans ses services. */
async function patientsRegisteredForDoctorWhere(
  doctorId: string,
): Promise<Prisma.PatientWhereInput | null> {
  const id = doctorId.trim();
  if (!id) return null;
  const services = await resolveDoctorClinicServices(id);
  return patientsInDoctorScopeWhere(
    id,
    services?.all.map((service) => service.name) ?? [],
    services?.ids ?? [],
  );
}

router.get("/reception-stats", requireModule("reception"), async (req, res) => {
  const user = req.user!;
  const createdById = String(req.query.createdById ?? "").trim();
  const service = String(req.query.service ?? "").trim();
  const serviceWhere = service ? clinicServiceFilterWhere(service) : {};
  const doctorId = String(req.query.doctorId ?? "").trim();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const fromParam = String(req.query.from ?? "").trim();
  const toParam = String(req.query.to ?? "").trim();
  const fromDay = parseDayStart(fromParam) ?? startOfToday;
  const toDay = parseDayStart(toParam || fromParam) ?? startOfToday;
  const rangeStart = fromDay <= toDay ? fromDay : toDay;
  const rangeEndExclusive = new Date(fromDay <= toDay ? toDay : fromDay);
  rangeEndExclusive.setDate(rangeEndExclusive.getDate() + 1);
  const createdAtRange = { gte: rangeStart, lt: rangeEndExclusive };
  const ownScope = receptionistOwnPatientsWhere(user, createdById);
  const doctorPatientWhere = await patientsRegisteredForDoctorWhere(doctorId);
  const patientScope = {
    ...ownScope,
    active: true,
    ...serviceWhere,
    ...(doctorPatientWhere ? { AND: [doctorPatientWhere] } : {}),
  };
  const patientCashScope = {
    ...ownScope,
    ...serviceWhere,
    ...(doctorPatientWhere ? { AND: [doctorPatientWhere] } : {}),
  };
  const isReceptionist = user.role === UserRole.RECEPTIONNISTE;
  const scopedReceptionistId = isReceptionist ? user.id : createdById || null;
  const patientPeriodScope: Prisma.PatientWhereInput = {
    ...patientScope,
    AND: [
      ...(doctorPatientWhere ? [doctorPatientWhere] : []),
      patientRegisteredInPeriodWhere(createdAtRange, scopedReceptionistId),
    ],
  };
  const patientCashPeriodScope = patientCashScope;
  const revenueOptions = {
    ...(scopedReceptionistId ? { cashierId: scopedReceptionistId } : {}),
    ...(service || doctorPatientWhere
      ? {
          patientMatch: {
            AND: [
              ...(service ? [serviceWhere] : []),
              ...(doctorPatientWhere ? [doctorPatientWhere] : []),
            ],
          },
        }
      : {}),
  };
  // L'admin voit tous les encaissements de la période, sauf s'il filtre un réceptionniste.
  const personalCashScope =
    user.role !== UserRole.ADMIN && CASH_COLLECTOR_ROLES.includes(user.role);

  const [
    registeredRows,
    femalePatients,
    malePatients,
    visitsToday,
    externalPatientsToday,
    collectedToday,
    registeredConsultationsFcfa,
    registeredEntriesFcfa,
    myExpensesToday,
    registration,
    registeredOperations,
  ] = await Promise.all([
    prisma.patient.findMany({
      where: patientPeriodScope,
      select: { id: true },
      orderBy: [{ createdAt: "desc" }, { code: "desc" }],
    }),
    prisma.patient.count({ where: { ...patientPeriodScope, gender: "F" } }),
    prisma.patient.count({ where: { ...patientPeriodScope, gender: "M" } }),
    scopedReceptionistId
      ? prisma.visit.count({
          where: {
            createdAt: createdAtRange,
            ...(doctorPatientWhere ? { patient: doctorPatientWhere } : {}),
            OR: [
              { patient: { createdById: scopedReceptionistId, ...serviceWhere } },
              {
                invoices: {
                  some: {
                    type: InvoiceType.CONSULTATION,
                    issuedById: scopedReceptionistId,
                    ...(service ? { patient: serviceWhere } : {}),
                  },
                },
              },
            ],
          },
        })
      : prisma.visit.count({
          where: {
            createdAt: createdAtRange,
            ...(doctorPatientWhere || service
              ? {
                  patient: {
                    AND: [
                      ...(service ? [serviceWhere] : []),
                      ...(doctorPatientWhere ? [doctorPatientWhere] : []),
                    ],
                  },
                }
              : {}),
          },
        }),
    prisma.visit.count({
      where: {
        createdAt: createdAtRange,
        notes: { contains: EXTERNAL_PATIENT_VISIT_NOTE },
        patient: { ...patientScope },
      },
    }),
    aggregateCollectedBetween(rangeStart, rangeEndExclusive, revenueOptions),
    sumRegisteredPatientsConsultationsFcfa(
      patientCashPeriodScope,
      rangeStart,
      rangeEndExclusive,
      scopedReceptionistId,
    ),
    sumRegisteredPatientsEntriesFcfa(patientCashPeriodScope, rangeStart, rangeEndExclusive),
    personalCashScope && !service && !doctorId
      ? sumExpensesForCashierBetween(user.id, rangeStart, rangeEndExclusive)
      : Promise.resolve({ totalFcfa: 0, inflowFcfa: 0, count: 0, rows: [] }),
    buildRegistrationReport({
      patientWhere: {
        active: true,
        createdAt: createdAtRange,
        ...serviceWhere,
        ...(doctorPatientWhere ? { AND: [doctorPatientWhere] } : {}),
      },
      receptionistId: receptionistScopeUserId(user, createdById),
      period: { from: rangeStart, to: rangeEndExclusive },
    }),
    loadRegisteredOperations(rangeStart, rangeEndExclusive, patientCashScope),
  ]);

  // Carte Opérations : mêmes règles que la page « Opérations » (date d'enregistrement de l'opération).
  const operationPatientIds = [
    ...new Set(
      registeredOperations.flatMap((operation) => (operation.patientId ? [operation.patientId] : [])),
    ),
  ];
  registration.activityAmountsFcfa.operation = registeredOperations.reduce(
    (sum, operation) => sum + operation.paidFcfa,
    0,
  );

  const netTodayFcfa = Math.max(
    0,
    collectedToday.totalFcfa + myExpensesToday.inflowFcfa - myExpensesToday.totalFcfa,
  );
  // Part des médecins cumulée : consultations, puis opérations de la carte Opérations.
  const operationDoctorShare = await operationDoctorShareFcfa(
    registeredOperations.flatMap((operation) => (operation.invoiceId ? [operation.invoiceId] : [])),
  );
  const activityDoctorShareFcfa = registrationActivityDoctorShares(
    registration.lines,
    operationDoctorShare,
  );
  const doctorShareFcfa =
    activityDoctorShareFcfa.consultation + activityDoctorShareFcfa.operation;
  // Recettes : somme encaissée de toutes les prestations des patients.
  const totalCollectedFcfa = Object.values(registration.activityAmountsFcfa).reduce(
    (sum, amount) => sum + amount,
    0,
  );
  // Carte Recettes : part de la clinique, la part des médecins ayant sa propre carte.
  const clinicShareFcfa = Math.max(0, totalCollectedFcfa - doctorShareFcfa);
  const {
    examPatients: examPatientsCount,
    hospitalizationPatients: hospitalizationPatientsCount,
    consultationPatients: consultationPatientsCount,
    radioPatients: radioPatientsCount,
    echoPatients: echoPatientsCount,
  } = registration.activity;

  return res.json({
    registeredToday: registeredRows.length,
    registeredPatientIds: registeredRows.map((patient) => patient.id),
    femalePatients,
    malePatients,
    examPatientsCount,
    hospitalizationPatientsCount,
    consultationPatientsCount,
    surgeryPatientsCount: registeredOperations.length,
    examPatientIds: registration.activityPatientIds.exam,
    hospitalizationPatientIds: registration.activityPatientIds.hospitalization,
    consultationPatientIds: registration.activityPatientIds.consultation,
    operationPatientIds,
    radioPatientsCount,
    echoPatientsCount,
    radioPatientIds: registration.activityPatientIds.radio,
    echoPatientIds: registration.activityPatientIds.echo,
    activityAmountsFcfa: registration.activityAmountsFcfa,
    activityDoctorShareFcfa,
    totalCollectedFcfa,
    clinicShareFcfa,
    visitsToday,
    externalPatientsToday,
    revenueTodayFcfa: collectedToday.totalFcfa,
    expensesTodayFcfa: myExpensesToday.totalFcfa,
    netTodayFcfa,
    isPersonalScope: personalCashScope,
    consultationsTodayFcfa: registeredConsultationsFcfa,
    entriesTodayFcfa: registeredEntriesFcfa,
    doctorShareFcfa,
    examsTodayFcfa: collectedToday.examsFcfa,
    surgeryTodayFcfa: collectedToday.surgeryFcfa,
    hospitalizationTodayFcfa: collectedToday.hospitalizationFcfa,
    serviceFilter: service || null,
  });
});

/** Cumul par section/service des patients enregistrés — alimente le PDF des enregistrements. */
router.get("/registration-summary", requireModule("reception"), async (req, res) => {
  try {
    const user = req.user!;
    const createdById = String(req.query.createdById ?? "").trim();
    const service = String(req.query.service ?? "").trim();
    const serviceWhere = service ? clinicServiceFilterWhere(service) : {};
    const doctorId = String(req.query.doctorId ?? "").trim();
    const q = String(req.query.q ?? "").trim();
    const fromParam = String(req.query.from ?? "").trim();
    const toParam = String(req.query.to ?? "").trim();

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const fromDay = parseDayStart(fromParam) ?? startOfToday;
    const toDay = parseDayStart(toParam || fromParam) ?? startOfToday;
    const rangeStart = fromDay <= toDay ? fromDay : toDay;
    const rangeEndExclusive = new Date(fromDay <= toDay ? toDay : fromDay);
    rangeEndExclusive.setDate(rangeEndExclusive.getDate() + 1);

    const terms = q.split(/\s+/).filter(Boolean);
    const doctorPatientWhere = await patientsRegisteredForDoctorWhere(doctorId);
    const andFilters: Prisma.PatientWhereInput[] = [];
    if (doctorPatientWhere) andFilters.push(doctorPatientWhere);
    if (terms.length > 0) {
      andFilters.push(
        ...terms.map((term) => ({
          OR: [
            { code: { contains: term, mode: "insensitive" as const } },
            { firstName: { contains: term, mode: "insensitive" as const } },
            { lastName: { contains: term, mode: "insensitive" as const } },
            { phone: { contains: term, mode: "insensitive" as const } },
          ],
        })),
      );
    }
    const patientWhere: Prisma.PatientWhereInput = {
      active: true,
      ...serviceWhere,
      createdAt: { gte: rangeStart, lt: rangeEndExclusive },
      ...(andFilters.length > 0 ? { AND: andFilters } : {}),
    };

    const receptionistId = receptionistScopeUserId(user, createdById);
    const [lines, shiftLabel] = await Promise.all([
      buildRegistrationSummary({
        patientWhere,
        receptionistId,
        period: { from: rangeStart, to: rangeEndExclusive },
      }),
      receptionistId ? receptionistShiftLabel(receptionistId, rangeStart, rangeEndExclusive) : null,
    ]);
    return res.json({ lines, shiftLabel });
  } catch (error) {
    console.error("GET /patients/registration-summary failed:", error);
    return res.status(500).json({ error: "Impossible de calculer le cumul des enregistrements." });
  }
});

const registerConsultationSchema = patientSchema
  .safeExtend({
    doctorId: z.string(),
    consultationAmountFcfa: z.number().int().min(0).optional(),
    reductionFcfa: z.number().int().min(0).optional(),
    sessionsCount: z.number().int().min(1).max(200).optional(),
    sessionPriceFcfa: z.number().int().min(0).optional(),
    phone: z.string().trim().optional(),
  })
  .superRefine((data, ctx) => {
    const phone = data.phone?.trim() ?? "";
    if (phone && !isUsablePatientPhone(phone)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phone"],
        message: "Numéro de téléphone invalide (au moins 6 chiffres).",
      });
    }
  });

router.post(
  "/register-consultation",
  requireModule("reception"),
  requireUiAction("reception.create_patient"),
  async (req, res) => {
  try {
    const body = registerConsultationSchema.parse(req.body);

    const doctor = await prisma.user.findFirst({
      where: selectableDoctorByIdWhere(body.doctorId),
      include: { employee: true },
    });
    if (!doctor) return res.status(400).json({ error: "Médecin invalide" });

    let treatingDoctorId: string | null | undefined;
    try {
      treatingDoctorId = await assertSelectableTreatingDoctor(body.treatingDoctorId);
    } catch {
      return res.status(400).json({ error: "Médecin traitant invalide" });
    }

    const requestedCategory = resolvePatientCategory(body.category);
    if (requestedCategory === PatientCategory.PERSONNEL && !canManageStaffPatients(req.user!.role)) {
      return res.status(403).json({ error: STAFF_PATIENT_FORBIDDEN });
    }

    const duplicate = await findDuplicatePatient({
      firstName: body.firstName,
      lastName: body.lastName,
      phone: body.phone,
      gender: body.gender,
      age: body.age,
      ageUnit: body.ageUnit,
      dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : null,
    });
    const reuseExisting =
      !!duplicate && phonesMatchForDossierReuse(body.phone, duplicate.phone);

    let existingPatientId: string | null = null;
    if (reuseExisting && duplicate) {
      const merged = await mergePatientIntoCanonical(duplicate.id);
      existingPatientId = merged.patientId;
    }

    const existingPatient = existingPatientId
      ? await prisma.patient.findUnique({ where: { id: existingPatientId } })
      : null;
    const category = existingPatient
      ? resolvePatientCategory(existingPatient.category)
      : requestedCategory;

    const requestedService = body.service?.trim() || "";
    const clinicService = requestedService
      ? await resolveActiveClinicServiceByName(prisma, requestedService)
      : null;
    const serviceName = clinicService?.name ?? (requestedService || null);
    const sessionBilling =
      body.sessionsCount != null && isKinesitherapieServiceName(serviceName)
        ? {
            sessionsCount: body.sessionsCount,
            sessionPriceFcfa: Math.max(0, body.sessionPriceFcfa ?? 0),
          }
        : null;
    const sessionFields = sessionBilling ?? { sessionsCount: null, sessionPriceFcfa: null };

    let consultationAmountFcfa = sessionBilling
      ? sessionBilling.sessionsCount * sessionBilling.sessionPriceFcfa
      : resolveDoctorConsultationAmount(doctor, body.consultationAmountFcfa ?? null);
    if (existingPatient && !sessionBilling) {
      try {
        const renewal = await resolveConsultationFeeForPatientDoctor({
          patientId: existingPatient.id,
          doctorId: body.doctorId,
          requestedAmount: body.consultationAmountFcfa,
        });
        consultationAmountFcfa = renewal.amountFcfa;
      } catch {
        return res.status(400).json({ error: "Impossible de calculer le tarif de consultation." });
      }
    }

    const registrationReduction = body.reductionFcfa ?? 0;
    if (registrationReduction > 0 && !canReduceExamPrices(req.user!.role as AppUserRole)) {
      return res.status(403).json({ error: REDUCTION_ADMIN_ONLY });
    }
    if (registrationReduction > (consultationAmountFcfa ?? 0)) {
      return res.status(400).json({ error: "La réduction ne peut pas dépasser le montant." });
    }
    if (
      isReceptionExamReductionCapped(req.user!.role as AppUserRole) &&
      registrationReduction > 0 &&
      !isAllowedReceptionReduction(consultationAmountFcfa ?? 0, registrationReduction)
    ) {
      return res.status(400).json({
        error: "Les réceptionnistes ne peuvent appliquer qu'une réduction de 10 %, 15 % ou 20 %.",
      });
    }
    const billing = resolveConsultationBilling(
      category,
      consultationAmountFcfa,
      registrationReduction,
      existingPatient ? existingPatient.discountPercent : (body.discountPercent ?? null),
    );

    const reconsultPlan = existingPatient
      ? await planReconsultation(existingPatient.id)
      : null;

    const doctorServiceId = clinicService
      ? null
      : await resolveVisitClinicServiceId(body.doctorId, existingPatient?.service ?? serviceName);

    const result = await prisma.$transaction(async (tx) => {
      if (existingPatient && reconsultPlan) {
        if (reconsultPlan.action === "create" && reconsultPlan.archiveVisitIds.length) {
          await archiveVisitsForReconsultation(tx, reconsultPlan.archiveVisitIds);
        }

        const patient = await tx.patient.update({
          where: { id: existingPatient.id },
          data: {
            ...(existingPatient.phone
              ? {}
              : body.phone?.trim()
                ? { phone: body.phone.trim() }
                : {}),
            ...(existingPatient.gender ? {} : body.gender ? { gender: body.gender } : {}),
            ...(existingPatient.age != null
              ? {}
              : body.age != null
                ? { age: body.age, ageUnit: body.ageUnit }
                : {}),
            ...(existingPatient.address
              ? {}
              : body.address
                ? { address: body.address }
                : {}),
            ...(serviceName ? { service: serviceName } : {}),
            ...(treatingDoctorId !== undefined && treatingDoctorId !== null
              ? { treatingDoctorId }
              : {}),
          },
          include: { treatingDoctor: { select: treatingDoctorSelect } },
        });

        const visit =
          reconsultPlan.action === "update"
            ? await tx.visit.update({
                where: { id: reconsultPlan.visitId },
                data: {
                  status: VisitStatus.WAITING_CONSULTATION,
                  assignedDoctorId: body.doctorId,
                  ...(clinicService ? { assignedClinicServiceId: clinicService.id } : {}),
                  consultationFeeFcfa: billing.consultationAmountFcfa || undefined,
                  reductionFcfa: billing.reductionFcfa,
                  ...sessionFields,
                },
              })
            : await tx.visit.create({
                data: {
                  patientId: patient.id,
                  status: VisitStatus.WAITING_CONSULTATION,
                  createdById: req.user!.id,
                  assignedDoctorId: body.doctorId,
                  ...(clinicService
                    ? { assignedClinicServiceId: clinicService.id }
                    : doctorServiceId
                      ? { assignedClinicServiceId: doctorServiceId }
                      : {}),
                  consultationFeeFcfa: billing.consultationAmountFcfa || undefined,
                  reductionFcfa: billing.reductionFcfa,
                  ...sessionFields,
                },
              });

        let invoiceNumber: string | null = null;
        if (billing.billableAmountFcfa > 0) {
          const existingInvoice = await tx.invoice.findFirst({
            where: { visitId: visit.id, type: InvoiceType.CONSULTATION },
          });
          if (existingInvoice?.status === InvoiceStatus.PAID) {
            invoiceNumber = existingInvoice.invoiceNumber;
          } else if (existingInvoice) {
            const invoice = await tx.invoice.update({
              where: { id: existingInvoice.id },
              data: consultationInvoiceUpdateData(category, billing.billableAmountFcfa),
            });
            invoiceNumber = invoice.invoiceNumber;
          } else {
            const invoice = await tx.invoice.create({
              data: consultationInvoiceCreateData(category, {
                invoiceNumber: await generateInvoiceNumber(tx),
                patientId: patient.id,
                visitId: visit.id,
                amountFcfa: billing.billableAmountFcfa,
                issuedById: req.user!.id,
              }),
            });
            invoiceNumber = invoice.invoiceNumber;
          }
        }

        return {
          patient,
          visit,
          invoiceNumber,
          totalFcfa: billing.billableAmountFcfa,
          billingDeferred: !shouldCreateImmediateInvoice(category),
          linkedExistingDossier: true as const,
        };
      }

      const patient = await tx.patient.create({
        data: {
          code: await generatePatientCode(tx),
          firstName: body.firstName,
          lastName: body.lastName,
          age: body.age,
          ageUnit: body.ageUnit,
          phone: body.phone?.trim() || null,
          service: serviceName,
          gender: body.gender,
          address: body.address,
          category: resolvePatientCategory(requestedCategory),
          ongName: requestedCategory === PatientCategory.ONG ? normalizeRecommendedByName(body.ongName) : null,
          discountPercent: staffDiscountPercentField(requestedCategory, body.discountPercent),
          recommendedByName: normalizeRecommendedByName(body.recommendedByName),
          treatingDoctorId: treatingDoctorId ?? null,
          createdById: req.user!.id,
          dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : undefined,
        },
        include: { treatingDoctor: { select: treatingDoctorSelect } },
      });

      const visit = await tx.visit.create({
        data: {
          patientId: patient.id,
          status: VisitStatus.WAITING_CONSULTATION,
          createdById: req.user!.id,
          assignedDoctorId: body.doctorId,
          ...(clinicService ? { assignedClinicServiceId: clinicService.id } : {}),
          consultationFeeFcfa: billing.consultationAmountFcfa || undefined,
          reductionFcfa: billing.reductionFcfa,
          ...sessionFields,
        },
      });

      let invoiceNumber: string | null = null;
      if (billing.billableAmountFcfa > 0) {
        const invoice = await tx.invoice.create({
          data: consultationInvoiceCreateData(category, {
            invoiceNumber: await generateInvoiceNumber(tx),
            patientId: patient.id,
            visitId: visit.id,
            amountFcfa: billing.billableAmountFcfa,
            issuedById: req.user!.id,
          }),
        });
        invoiceNumber = invoice.invoiceNumber;
      }

      return {
        patient,
        visit,
        invoiceNumber,
        totalFcfa: billing.billableAmountFcfa,
        billingDeferred: !shouldCreateImmediateInvoice(category),
        linkedExistingDossier: false as const,
      };
    });

    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const phoneIssue = error.issues.find((issue) => issue.path.includes("phone"));
      if (phoneIssue) {
        return res.status(400).json({ error: phoneIssue.message });
      }
    }
    return res.status(400).json({ error: "Données invalides" });
  }
});

router.get("/:id/consultation-fee", requireModule("reception"), async (req, res) => {
  const patientId = String(req.params.id);
  const doctorId = String(req.query.doctorId ?? "");

  if (!doctorId) {
    return res.status(400).json({ error: "Médecin requis." });
  }

  const scopedPatient = await prisma.patient.findFirst({
    where: { id: patientId, ...receptionistOwnPatientsWhere(req.user!) },
    select: { id: true },
  });
  if (!scopedPatient) return res.status(404).json({ error: "Patient introuvable" });

  try {
    const fee = await resolveConsultationFeeForPatientDoctor({
      patientId,
      doctorId,
      requestedAmount: req.query.amount ? Number(req.query.amount) : undefined,
    });
    return res.json(fee);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "PATIENT_NOT_FOUND") {
        return res.status(404).json({ error: "Patient introuvable." });
      }
      if (error.message === "DOCTOR_NOT_FOUND") {
        return res.status(400).json({ error: "Médecin invalide." });
      }
    }
    return res.status(500).json({ error: "Impossible de calculer le tarif." });
  }
});

router.get("/:id", requireModule("reception"), async (req, res) => {
  const patientId = String(req.params.id);
  const patient = await prisma.patient.findFirst({
    where: { id: patientId, ...receptionistOwnPatientsWhere(req.user!) },
    include: { treatingDoctor: { select: treatingDoctorSelect } },
  });
  if (!patient) return res.status(404).json({ error: "Patient introuvable" });

  const printableVisit = await findPrintableConsultationVisit(patient.id);
  const waitingVisit = printableVisit ? mapConsultationVisitForReception(printableVisit) : null;

  return res.json({
    ...patient,
    waitingVisit,
    consultationPayment: waitingVisit?.consultationPayment ?? null,
  });
});

router.post("/", requireModule("reception"), requireUiAction("reception.create_patient"), async (req, res) => {
  try {
    const body = patientSchema.parse(req.body);
    if (
      resolvePatientCategory(body.category) === PatientCategory.PERSONNEL &&
      !canManageStaffPatients(req.user!.role)
    ) {
      return res.status(403).json({ error: STAFF_PATIENT_FORBIDDEN });
    }

    let treatingDoctorId: string | null | undefined;
    try {
      treatingDoctorId = await assertSelectableTreatingDoctor(body.treatingDoctorId);
    } catch {
      return res.status(400).json({ error: "Médecin traitant invalide" });
    }

    const duplicatePatient = await findDuplicatePatient({
      firstName: body.firstName,
      lastName: body.lastName,
      phone: body.phone,
      gender: body.gender,
      age: body.age,
      ageUnit: body.ageUnit,
      dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : null,
    });
    if (duplicatePatient) {
      return res.status(409).json(
        duplicateErrorResponse(
          "patient",
          "Un patient avec ces informations est déjà enregistré.",
          serializePatientForDuplicate(duplicatePatient),
        ),
      );
    }

    const patient = await prisma.$transaction(async (tx) => {
      const code = await generatePatientCode(tx);
      return tx.patient.create({
        data: {
          code,
          firstName: body.firstName,
          lastName: body.lastName,
          age: body.age,
          ageUnit: body.ageUnit,
          phone: body.phone,
          service: body.service?.trim() || null,
          gender: body.gender,
          address: body.address,
          category: resolvePatientCategory(body.category),
          ongName:
            resolvePatientCategory(body.category) === PatientCategory.ONG
              ? normalizeRecommendedByName(body.ongName)
              : null,
          discountPercent: staffDiscountPercentField(
            resolvePatientCategory(body.category),
            body.discountPercent,
          ),
          recommendedByName: normalizeRecommendedByName(body.recommendedByName),
          treatingDoctorId: treatingDoctorId ?? null,
          createdById: req.user!.id,
          dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : undefined,
        },
        include: { treatingDoctor: { select: treatingDoctorSelect } },
      });
    });
    return res.status(201).json(patient);
  } catch {
    return res.status(400).json({ error: "Données invalides" });
  }
});

router.patch("/:id", requireModule("reception"), requireUiAction("reception.edit_patient"), async (req, res) => {
  try {
    const patientId = String(req.params.id);
    const existing = await prisma.patient.findFirst({
      where: { id: patientId, ...receptionistOwnPatientsWhere(req.user!) },
    });
    if (!existing) return res.status(404).json({ error: "Patient introuvable" });

    if (req.user!.role === UserRole.RECEPTIONNISTE) {
      const body = receptionistPatientEditSchema.parse(req.body);
      const sameText = (left?: string | null, right?: string | null) =>
        (left ?? "").trim().toLowerCase().replace(/\s+/g, " ") ===
        (right ?? "").trim().toLowerCase().replace(/\s+/g, " ");
      const samePhone = (left?: string | null, right?: string | null) =>
        (left ?? "").replace(/\D/g, "") === (right ?? "").replace(/\D/g, "");
      const identityUnchanged =
        sameText(existing.firstName, body.firstName) &&
        sameText(existing.lastName, body.lastName) &&
        samePhone(existing.phone, body.phone ?? existing.phone);
      const duplicatePatient = identityUnchanged
        ? null
        : await findPatientForDossierFusion({
            firstName: body.firstName,
            lastName: body.lastName,
            phone: body.phone ?? existing.phone,
            gender: existing.gender,
            excludeId: patientId,
          });
      if (duplicatePatient) {
        return res.status(409).json(
          duplicateErrorResponse(
            "patient",
            "Un autre patient avec ces informations est déjà enregistré.",
            serializePatientForDuplicate(duplicatePatient),
          ),
        );
      }

      if (body.doctorId) {
        const doctor = await prisma.user.findFirst({
          where: selectableDoctorByIdWhere(body.doctorId),
        });
        if (!doctor) return res.status(400).json({ error: "Médecin invalide" });
      }

      const latestVisit = await prisma.visit.findFirst({
        where: { patientId, status: { not: VisitStatus.CANCELLED } },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          status: true,
          notes: true,
          assignedDoctorId: true,
          consultation: {
            select: { clinicalNotes: true, completedAt: true, labSentToLabAt: true },
          },
        },
      });
      const mustReopenVisit = reregistrationRequired({
        visit: latestVisit,
        previousService: existing.service,
        nextService: body.service,
        nextDoctorId: body.doctorId,
      });

      const patient = await prisma.$transaction(async (tx) => {
        const updated = await tx.patient.update({
          where: { id: patientId },
          data: {
            firstName: body.firstName,
            lastName: body.lastName,
            age: body.age,
            ageUnit: body.ageUnit,
            phone: body.phone === undefined ? undefined : body.phone.trim() || null,
            service: body.service === undefined ? undefined : body.service.trim() || null,
            ...(body.ongName !== undefined && existing.category === PatientCategory.ONG
              ? { ongName: normalizeRecommendedByName(body.ongName) }
              : {}),
            updatedById: req.user!.id,
          },
          include: { treatingDoctor: { select: treatingDoctorSelect } },
        });

        await syncExamRegistrationLine(
          tx,
          updated.id,
          body.doctorId,
          undefined,
          undefined,
          body.service,
          req.user!.id,
          req.user!.role as AppUserRole,
        ).then(async (handled) => {
          if (!handled) {
            await syncWaitingVisit(tx, updated.id, body.doctorId, undefined, undefined, req.user!.id);
          }
        });
        if (body.service !== undefined) {
          await syncVisitClinicService(tx, updated.id, body.service, existing.service);
          const canonical = await resolveActiveClinicServiceByName(tx, body.service);
          if (canonical) updated.service = canonical.name;
        }
        if (mustReopenVisit && latestVisit) {
          await reopenVisitForNewConsultation(tx, {
            visitId: latestVisit.id,
            userId: req.user!.id,
          });
        }
        return updated;
      });
      return res.json(patient);
    }

    const body = receptionUpdateSchema.parse(req.body);
    let treatingDoctorId: string | null | undefined;
    try {
      treatingDoctorId = await assertSelectableTreatingDoctor(body.treatingDoctorId);
    } catch {
      return res.status(400).json({ error: "Médecin traitant invalide" });
    }

    const sameText = (left?: string | null, right?: string | null) =>
      (left ?? "").trim().toLowerCase().replace(/\s+/g, " ") ===
      (right ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const samePhone = (left?: string | null, right?: string | null) =>
      (left ?? "").replace(/\D/g, "") === (right ?? "").replace(/\D/g, "");
    const identityUnchanged =
      sameText(existing.firstName, body.firstName) &&
      sameText(existing.lastName, body.lastName) &&
      samePhone(existing.phone, body.phone) &&
      sameText(existing.gender, body.gender);

    // Changer le service ou le médecin ne doit pas être refusé à cause d'un homonyme.
    const duplicatePatient = identityUnchanged
      ? null
      : await findPatientForDossierFusion({
          firstName: body.firstName,
          lastName: body.lastName,
          phone: body.phone,
          gender: body.gender,
          excludeId: patientId,
        });
    if (duplicatePatient) {
      return res.status(409).json(
        duplicateErrorResponse(
          "patient",
          "Un autre patient avec ces informations est déjà enregistré.",
          serializePatientForDuplicate(duplicatePatient),
        ),
      );
    }

    const nextCategory = resolvePatientCategory(body.category ?? existing.category);
    const staffChange =
      (nextCategory === PatientCategory.PERSONNEL) !== (existing.category === PatientCategory.PERSONNEL) ||
      (body.discountPercent !== undefined &&
        body.discountPercent !== existing.discountPercent &&
        nextCategory === PatientCategory.PERSONNEL);
    if (staffChange && !canManageStaffPatients(req.user!.role)) {
      return res.status(403).json({ error: STAFF_PATIENT_FORBIDDEN });
    }

    if (body.doctorId) {
      const doctor = await prisma.user.findFirst({
        where: selectableDoctorByIdWhere(body.doctorId),
      });
      if (!doctor) return res.status(400).json({ error: "Médecin invalide" });
    }

    if (body.reductionFcfa != null && body.reductionFcfa > 0) {
      // Hors administrateur : la réduction déjà enregistrée peut être conservée, pas augmentée.
      const activeVisit = await prisma.visit.findFirst({
        where: {
          patientId,
          status: { in: [VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION] },
        },
        orderBy: { createdAt: "desc" },
        select: { reductionFcfa: true },
      });
      if (
        body.reductionFcfa > (activeVisit?.reductionFcfa ?? 0) &&
        !canReduceExamPrices(req.user!.role as AppUserRole)
      ) {
        return res.status(403).json({ error: REDUCTION_ADMIN_ONLY });
      }
      const fee =
        body.consultationAmountFcfa ??
        (
          await prisma.visit.findFirst({
            where: {
              patientId,
              status: { in: [VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION] },
            },
            orderBy: { createdAt: "desc" },
            select: { consultationFeeFcfa: true },
          })
        )?.consultationFeeFcfa ??
        0;
      if (
        isReceptionExamReductionCapped(req.user!.role as AppUserRole) &&
        !isAllowedReceptionReduction(fee, body.reductionFcfa)
      ) {
        return res.status(400).json({
          error: "Les réceptionnistes ne peuvent appliquer qu'une réduction de 10 %, 15 % ou 20 %.",
        });
      }
    }

    const latestVisit = await prisma.visit.findFirst({
      where: { patientId, status: { not: VisitStatus.CANCELLED } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        notes: true,
        assignedDoctorId: true,
        consultation: {
          select: { clinicalNotes: true, completedAt: true, labSentToLabAt: true },
        },
      },
    });
    const mustReopenVisit = reregistrationRequired({
      visit: latestVisit,
      previousService: existing.service,
      nextService: body.service,
      nextDoctorId: body.doctorId,
    });

    const patient = await prisma.$transaction(async (tx) => {
      const updated = await tx.patient.update({
        where: { id: String(req.params.id) },
        data: {
          firstName: body.firstName,
          lastName: body.lastName,
          age: body.age,
          ageUnit: body.ageUnit,
          phone: body.phone,
          service: body.service === undefined ? undefined : body.service.trim() || null,
          gender: body.gender,
          address: body.address,
          category: nextCategory,
          ongName:
            nextCategory !== PatientCategory.ONG
              ? null
              : body.ongName !== undefined
                ? normalizeRecommendedByName(body.ongName)
                : existing.ongName,
          ...(nextCategory !== PatientCategory.PERSONNEL
            ? { discountPercent: null }
            : body.discountPercent !== undefined || existing.category !== PatientCategory.PERSONNEL
              ? { discountPercent: staffDiscountPercentField(nextCategory, body.discountPercent) }
              : {}),
          recommendedByName: normalizeRecommendedByName(body.recommendedByName),
          dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : undefined,
          ...(treatingDoctorId !== undefined ? { treatingDoctorId } : {}),
          updatedById: req.user!.id,
        },
        include: { treatingDoctor: { select: treatingDoctorSelect } },
      });

      await syncExamRegistrationLine(
        tx,
        updated.id,
        body.doctorId,
        body.consultationAmountFcfa,
        body.reductionFcfa,
        body.service,
        req.user!.id,
        req.user!.role as AppUserRole,
      ).then(async (handled) => {
        if (!handled) {
          await syncWaitingVisit(
            tx,
            updated.id,
            body.doctorId,
            body.consultationAmountFcfa,
            body.reductionFcfa,
            req.user!.id,
          );
        }
      });
      if (body.service !== undefined) {
        await syncVisitClinicService(tx, updated.id, body.service, existing.service);
        const canonical = await resolveActiveClinicServiceByName(tx, body.service);
        if (canonical) updated.service = canonical.name;
      }
      if (mustReopenVisit && latestVisit) {
        await reopenVisitForNewConsultation(tx, {
          visitId: latestVisit.id,
          userId: req.user!.id,
        });
      }

      return updated;
    });

    return res.json(patient);
  } catch (error) {
    if (error instanceof Error && error.message === "REDUCTION_TOO_HIGH") {
      return res.status(400).json({ error: "La réduction ne peut pas dépasser le montant." });
    }
    if (error instanceof Error && error.message === "REDUCTION_PERCENT_INVALID") {
      return res.status(400).json({
        error: "Les réceptionnistes ne peuvent appliquer qu'une réduction de 10 %, 15 % ou 20 %.",
      });
    }
    if (error instanceof Error && error.message === "REDUCTION_FORBIDDEN") {
      return res.status(403).json({
        error: "Vous n'êtes pas autorisé à réduire le prix des examens.",
      });
    }
    if (
      error instanceof Error &&
      (error.message === "SURGERY_LOCKED" || error.message === "HOSPITALIZATION_LOCKED")
    ) {
      return res.status(409).json({
        error:
          "Impossible de changer le service : une opération ou une hospitalisation est déjà en cours pour cette visite.",
      });
    }
    if (error instanceof Error && error.message === PATIENT_HAS_PAYMENTS_CODE) {
      return res.status(409).json({
        error:
          "Impossible de modifier la facturation : la consultation a déjà été encaissée.",
      });
    }
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        error: error.issues[0]?.message ?? "Données invalides",
      });
    }
    console.error("PATCH /patients/:id failed:", error);
    return res.status(400).json({ error: "Données invalides" });
  }
});

/** Patient personnel : modifie son % de réduction (admin / gestionnaire). */
router.patch("/:id/discount", requireModule("reception"), async (req, res) => {
  if (!canManageStaffPatients(req.user!.role)) {
    return res.status(403).json({ error: STAFF_PATIENT_FORBIDDEN });
  }
  const parsed = z
    .object({ discountPercent: z.number().int().min(0).max(100) })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Réduction invalide (0 à 100 %)." });
  }
  const patient = await prisma.patient.findUnique({
    where: { id: String(req.params.id) },
    select: { id: true, category: true },
  });
  if (!patient) return res.status(404).json({ error: "Patient introuvable" });
  if (patient.category !== PatientCategory.PERSONNEL) {
    return res.status(400).json({ error: "La réduction ne concerne que les patients personnel." });
  }
  const updated = await prisma.patient.update({
    where: { id: patient.id },
    data: { discountPercent: parsed.data.discountPercent, updatedById: req.user!.id },
    select: { id: true, discountPercent: true },
  });
  return res.json(updated);
});

router.patch("/:id/active", requireModule("reception"), async (req, res) => {
    const role = req.user!.role;
    const canDeactivate =
      role === "RECEPTIONNISTE" || (await isUiActionPermitted(req, "reception.delete_patient"));
    if (!canDeactivate) {
      return res.status(403).json({
        error: "Action masquée pour ce compte",
        code: "UI_ACTION_HIDDEN",
        action: "reception.delete_patient",
      });
    }

    const parsed = z.object({ active: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Données invalides" });

    const patientId = String(req.params.id);
    const existing = await prisma.patient.findFirst({
      where: { id: patientId, ...receptionistOwnPatientsWhere(req.user!) },
      select: { id: true },
    });
    if (!existing) return res.status(404).json({ error: "Patient introuvable" });

    const patient = await prisma.patient.update({
      where: { id: patientId },
      data: { active: parsed.data.active },
      select: { id: true, code: true, active: true },
    });
    return res.json(patient);
});

router.delete("/:id", requireModule("reception"), requireUiAction("reception.delete_patient"), async (req, res) => {
  try {
    const patientId = String(req.params.id);
    const existing = await prisma.patient.findFirst({
      where: { id: patientId, ...receptionistOwnPatientsWhere(req.user!) },
    });
    if (!existing) return res.status(404).json({ error: "Patient introuvable" });

    if (!isDirectionOrGestionnaire(req.user!.role as AppUserRole)) {
      await assertPatientDeletable(patientId);
    }
    await forceDeletePatientCascade(patientId);

    return res.json({ success: true });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === PATIENT_HAS_PAYMENTS_CODE) {
        return res.status(409).json({ error: PATIENT_HAS_PAYMENTS_MESSAGE });
      }
      if (error.message === PATIENT_ALREADY_CONSULTED_CODE) {
        return res.status(409).json({ error: PATIENT_ALREADY_CONSULTED_MESSAGE });
      }
      if (error.message === PATIENT_HAS_DATA_CODE) {
        return res.status(409).json({ error: PATIENT_HAS_DATA_MESSAGE });
      }
    }
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

export default router;
