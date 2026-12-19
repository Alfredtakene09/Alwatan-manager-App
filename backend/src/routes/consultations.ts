import { Router } from "express";
import { z } from "zod";
import {
  HospitalizationStatus,
  SurgeryStatus,
  VisitStatus,
  PatientCategory,
  InvoiceType,
  InterventionCategory,
} from "@prisma/client";
import { prisma } from "../lib/db.js";
import { syncPartnerExamInvoices } from "../lib/partner-exam-invoices.js";
import {
  EXAMS_PRESCRIBED_PREFIX,
  LAB_RESULTS_PREFIX,
  buildPrescribedExamsNotes,
  buildPrescribedExamsNotesByKind,
  flattenPrescribedExams,
  hasExamsPrescribed,
  hasLabResults,
  labsResultsWhere,
  labsWaitingWhere,
  mergeExamsByKind,
  clearExamBillingMarkers,
  countNewExamsInAppend,
  prescribedExamSetIncludes,
  prescribedExamSetsEqual,
  syncBillingForDoctorLineChange,
  parseLatestLabResultAt,
  parsePrescribedExamsByKind,
  mergeHospitalisationDaysInNotes,
  parsePrescribedExamCommentsByKind,
  mergePharmacyOrdonnanceInNotes,
  parsePharmacyOrdonnanceLines,
  prescriptionRequiresLabWork,
  isDirectClinicalConsultationPrescription,
  type ExamKindSlug,
  type PharmacyOrdonnanceLine,
} from "../lib/lab-notes.js";
import { getLabExamPriceFcfa, refreshExamPriceCache } from "../lib/lab-exam-prices.js";
import {
  ensureHospitalizationFromReferral,
  HOSPITALISATION_PRESCRIPTION_LABEL,
} from "../lib/hospitalization-referral.js";
import {
  isLabPanelSlug,
  parseLabPanelDoctorComments,
  parseLabPanelResults,
  parseLabPanelReceivedAt,
  upsertLabPanelDoctorComment,
} from "../lib/lab-panel-results.js";
import {
  doctorUsesQuota,
  serializeDoctorFields,
  computeConsultationShares,
  selectableDoctorByIdWhere,
} from "../lib/doctor-compensation.js";
import {
  medecinDejaConsulteVisitWhere,
  medecinMatchWhere,
  medecinPendingConsultationVisitWhere,
  medecinPrescribedTodayVisitWhere,
  resolveDoctorQueueContext,
  visitBelongsToDoctor,
} from "../lib/medecin-queues.js";
import { computeLabExamsGrossFcfa } from "../lib/lab-exam-prices.js";
import { isExemptPatient, shouldCreateImmediateInvoice } from "../lib/patient-billing.js";
import { getMedecinDossierPatients } from "../lib/patient-medical-record.js";
import {
  interventionVisibleForServicesWhere,
  resolveDoctorClinicServices,
} from "../lib/clinic-service-exam.js";
import {
  isRememberedManualOperationCode,
  manualOperationCode,
  rememberManualServiceOperation,
} from "../lib/manual-service-operation.js";
import { computeInterventionCostShares } from "../lib/surgery-cost-shares.js";
import { ensureVisitPatientMergedByPhone } from "../lib/merge-patients.js";
import { voidReplacedExamPayments } from "../lib/void-replaced-exam-payment.js";
import { stripOphthalmologyCatalogAnesthetist } from "../lib/ophthalmology-anesthetist.js";
import { requireAuth, requireModule } from "../middleware/auth.js";

const DEFAULT_SURGEON_PERCENT = 70;

const router = Router();
router.use(requireAuth, requireModule("consultation"));

const consultationSchema = z.object({
  visitId: z.string(),
  diagnosis: z.string().optional(),
  clinicalNotes: z.string().optional(),
  needsSurgery: z.boolean().default(false),
  needsHospitalization: z.boolean().default(false),
});

const examsByKindSchema = z.object({
  specialty: z.array(z.string().min(1)).default([]),
  examen: z.array(z.string().min(1)).default([]),
  radio: z.array(z.string().min(1)).default([]),
  echo: z.array(z.string().min(1)).default([]),
  odonto: z.array(z.string().min(1)).default([]),
  operation: z.array(z.string().min(1)).default([]),
  hospitalisation: z.array(z.string().min(1)).default([]),
});

const examCommentsByKindSchema = z.object({
  specialty: z.string().max(2000).optional(),
  examen: z.string().max(2000).optional(),
  radio: z.string().max(2000).optional(),
  echo: z.string().max(2000).optional(),
  odonto: z.string().max(2000).optional(),
  operation: z.string().max(2000).optional(),
  hospitalisation: z.string().max(2000).optional(),
});

const prescribeExamsSchema = z
  .object({
    visitId: z.string(),
    exams: z.array(z.string().min(1)).optional(),
    examsByKind: examsByKindSchema.optional(),
    examCommentsByKind: examCommentsByKindSchema.optional(),
    doctorComment: z.string().max(5000).optional(),
    hospitalisationDays: z.number().int().min(1).max(365).optional(),
    /** Montant opération saisi (applique les % chirurgien / clinique du type). */
    operationAmountFcfa: z.number().int().min(0).optional(),
    /** Service clinique de l’opération saisie (pour la mémoriser et la reproposer). */
    operationServiceId: z.string().min(1).optional(),
    /** % médecin saisi à la sélection (prérempli depuis la fiche). */
    operationSurgeonPercent: z.number().int().min(1).max(99).optional(),
    /** Assistant chirurgie choisi à l’envoi (appliqué au type / dossier). */
    operationAssistant: z
      .object({
        anesthesiologistId: z.string().min(1).nullable().optional(),
        anesthesiologistName: z.string().min(2).max(120).nullable().optional(),
        anesthesiologistPercent: z.number().int().min(0).max(99).optional(),
      })
      .optional(),
    notes: z.string().optional(),
    append: z.boolean().optional().default(false),
    pharmacyOrdonnance: z
      .array(
        z.object({
          productId: z.string().min(1).nullable().optional(),
          name: z.string().min(1),
          dosage: z.string().max(120).nullable().optional(),
          quantity: z.number().int().positive().max(999),
          instructions: z.string().max(500).optional(),
        }),
      )
      .max(80)
      .optional(),
  })
  .refine(
    (data) => {
      if (data.append) {
        if (data.examsByKind) {
          return flattenPrescribedExams(data.examsByKind as Record<ExamKindSlug, string[]>).length > 0;
        }
        return (data.exams?.length ?? 0) > 0;
      }
      const hasExams = data.examsByKind
        ? flattenPrescribedExams(data.examsByKind as Record<ExamKindSlug, string[]>).length > 0
        : (data.exams?.length ?? 0) > 0;
      const hasComment = (data.doctorComment?.trim().length ?? 0) >= 2;
      const hasOrdonnance = (data.pharmacyOrdonnance?.length ?? 0) > 0;
      return hasExams || hasComment || hasOrdonnance;
    },
    { message: "Sélectionnez au moins un examen, un commentaire ou une ordonnance." },
  )
  .superRefine((data, ctx) => {
    const hasOperation = (data.examsByKind?.operation?.length ?? 0) > 0;
    if (!hasOperation || data.operationSurgeonPercent != null) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["operationSurgeonPercent"],
      message: "Indiquez le % du médecin pour cette opération (1 à 99).",
    });
  });

async function syncPrescribedProcedures(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  visitId: string,
  examsByKind: Partial<Record<ExamKindSlug, string[]>>,
  doctorId: string,
  operationAmountFcfa?: number | null,
  operationAssistant?: {
    anesthesiologistId?: string | null;
    anesthesiologistName?: string | null;
    anesthesiologistPercent?: number;
  } | null,
  surgeonPercent?: number | null,
  operationServiceId?: string | null,
) {
  const operationLabel = examsByKind.operation?.find(Boolean)?.trim();
  if (operationLabel) {
    const doctorServices = await resolveDoctorClinicServices(doctorId);
    const serviceIds = doctorServices?.ids ?? [];
    const requestedServiceId =
      operationServiceId?.trim() || doctorServices?.default?.id || serviceIds[0] || "";
    const resolvedAmount =
      operationAmountFcfa != null && Number.isFinite(operationAmountFcfa)
        ? Math.max(0, Math.round(operationAmountFcfa))
        : null;
    const appliedCreatePercent =
      surgeonPercent != null && surgeonPercent > 0
        ? Math.min(99, Math.round(surgeonPercent))
        : DEFAULT_SURGEON_PERCENT;

    let intervention = requestedServiceId
      ? await rememberManualServiceOperation(tx, {
          label: operationLabel,
          clinicServiceId: requestedServiceId,
          amountFcfa: resolvedAmount ?? 0,
          surgeonPercent: appliedCreatePercent,
          surgeonId: doctorId,
        })
      : null;

    if (!intervention) {
      intervention = await tx.interventionType.findFirst({
        where: {
          label: operationLabel,
          active: true,
          ...interventionVisibleForServicesWhere(serviceIds, { doctorUserId: doctorId }),
        },
      });
    }

    if (!intervention) {
      if (resolvedAmount == null || resolvedAmount <= 0) {
        throw new Error("CUSTOM_OPERATION_AMOUNT_REQUIRED");
      }
      const primaryServiceId = doctorServices?.default?.id ?? serviceIds[0] ?? null;
      if (!primaryServiceId) {
        throw new Error("DOCTOR_SERVICE_REQUIRED");
      }
      intervention = await tx.interventionType.create({
        data: {
          code: manualOperationCode(operationLabel),
          label: operationLabel,
          category: InterventionCategory.MOYENNE_B,
          totalCostFcfa: resolvedAmount,
          surgeonPercent:
            surgeonPercent != null && surgeonPercent > 0
              ? Math.min(99, Math.round(surgeonPercent))
              : DEFAULT_SURGEON_PERCENT,
          anesthesiologistPercent: 0,
          clinicServiceId: primaryServiceId,
          surgeonId: doctorId,
          surgeonName: null,
          anesthesiologistId: null,
          anesthesiologistName: null,
          active: true,
        },
      });
    }

    // Ophtalmologie : jamais l'anesthésiste du catalogue par défaut.
    if (await stripOphthalmologyCatalogAnesthetist(tx, intervention.id)) {
      intervention = await tx.interventionType.findUniqueOrThrow({ where: { id: intervention.id } });
    }

    let assistantPercent = intervention.anesthesiologistPercent;
    let assistantId = intervention.anesthesiologistId;
    let assistantName = intervention.anesthesiologistName;

    if (operationAssistant) {
      const pct = operationAssistant.anesthesiologistPercent;
      if (pct != null && Number.isFinite(pct) && pct > 0) {
        assistantPercent = Math.min(99, Math.max(1, Math.round(pct)));
        const id = operationAssistant.anesthesiologistId?.trim() || null;
        const name = operationAssistant.anesthesiologistName?.trim() || null;
        if (id) {
          const doctor = await tx.user.findFirst({
            where: selectableDoctorByIdWhere(id),
            select: { id: true },
          });
          if (!doctor) throw new Error("ASSISTANT_INVALID");
          assistantId = doctor.id;
          assistantName = null;
        } else if (name && name.length >= 2) {
          assistantId = null;
          assistantName = name;
        } else {
          throw new Error("ASSISTANT_REQUIRED");
        }
      } else if (pct === 0) {
        assistantPercent = 0;
        assistantId = null;
        assistantName = null;
      }
    }

    const rememberPrice =
      resolvedAmount != null &&
      resolvedAmount > 0 &&
      resolvedAmount !== intervention.totalCostFcfa &&
      isRememberedManualOperationCode(intervention.code);
    if (
      assistantPercent !== intervention.anesthesiologistPercent ||
      assistantId !== intervention.anesthesiologistId ||
      assistantName !== intervention.anesthesiologistName ||
      rememberPrice
    ) {
      intervention = await tx.interventionType.update({
        where: { id: intervention.id },
        data: {
          ...(rememberPrice ? { totalCostFcfa: resolvedAmount } : {}),
          anesthesiologistPercent: assistantPercent,
          anesthesiologistId: assistantId,
          anesthesiologistName: assistantName,
        },
      });
    }

    const totalCostFcfa =
      resolvedAmount != null ? resolvedAmount : intervention.totalCostFcfa;
    const surgeonUser = await tx.user.findUnique({
      where: { id: doctorId },
      select: { employee: { select: { surgeryQuotaPercent: true } } },
    });
    const fichePercent = surgeonUser?.employee?.surgeryQuotaPercent;
    const appliedSurgeonPercent =
      surgeonPercent != null && surgeonPercent > 0
        ? Math.min(99, Math.round(surgeonPercent))
        : fichePercent != null && fichePercent > 0
          ? fichePercent
          : intervention.surgeonPercent;
    const shares = computeInterventionCostShares(
      totalCostFcfa,
      appliedSurgeonPercent,
      assistantPercent,
    );
    const existing = await tx.surgeryCase.findUnique({ where: { visitId } });
    const keepPaidStatuses = new Set<SurgeryStatus>([
      SurgeryStatus.PAID,
      SurgeryStatus.AUTHORIZED,
      SurgeryStatus.IN_PROGRESS,
      SurgeryStatus.COMPLETED,
    ]);
    const nextStatus =
      existing && keepPaidStatuses.has(existing.status)
        ? existing.status
        : SurgeryStatus.NOTIFIED;
    await tx.surgeryCase.upsert({
      where: { visitId },
      update: {
        interventionTypeId: intervention.id,
        surgeonId: doctorId,
        totalCostFcfa: shares.totalCostFcfa,
        surgeonShareFcfa: shares.surgeonShareFcfa,
        surgeonPercent: appliedSurgeonPercent,
        clinicShareFcfa: shares.clinicShareFcfa,
        status: nextStatus,
      },
      create: {
        visitId,
        interventionTypeId: intervention.id,
        surgeonId: doctorId,
        totalCostFcfa: shares.totalCostFcfa,
        surgeonShareFcfa: shares.surgeonShareFcfa,
        surgeonPercent: appliedSurgeonPercent,
        clinicShareFcfa: shares.clinicShareFcfa,
        status: SurgeryStatus.NOTIFIED,
      },
    });
    await tx.consultation.update({
      where: { visitId },
      data: { needsSurgery: true },
    });
  }

  const hospitalisationLabel = examsByKind.hospitalisation?.find(Boolean);
  if (hospitalisationLabel || (examsByKind.hospitalisation?.length ?? 0) > 0) {
    await ensureHospitalizationFromReferral(tx, visitId, hospitalisationLabel);
    await tx.consultation.update({
      where: { visitId },
      data: { needsHospitalization: true },
    });
  }
}

router.get("/medecin-stats", async (req, res) => {
  const doctorId = req.user!.id;
  const queueCtx = await resolveDoctorQueueContext(doctorId);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const prescribedTodayWhere = medecinPrescribedTodayVisitWhere(doctorId, startOfToday);

  const [
    consultationToday,
    dejaConsulteToday,
    labsWaitingToday,
    labsResultsToday,
    myPatientsToday,
    userWithEmployee,
    associePatientsToday,
    consultationsTotalToday,
    dossierPatientsCount,
  ] = await Promise.all([
    prisma.visit.count({
      where: {
        createdAt: { gte: startOfToday },
        ...medecinPendingConsultationVisitWhere(doctorId, queueCtx.clinicServiceIds),
      },
    }),
    prisma.visit.count({
      where: medecinDejaConsulteVisitWhere(doctorId),
    }),
    prisma.consultation.count({
      where: labsWaitingWhere(doctorId),
    }),
    prisma.consultation.count({
      where: {
        doctorId,
        updatedAt: { gte: startOfToday },
        clinicalNotes: { contains: LAB_RESULTS_PREFIX },
      },
    }),
    prisma.visit.count({
      where: {
        createdAt: { gte: startOfToday },
        status: { in: [VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION] },
        OR: [
          { assignedDoctorId: doctorId },
          { consultation: { is: { doctorId } } },
          ...(queueCtx.clinicServiceIds.length
            ? [
                {
                  assignedDoctorId: null,
                  assignedClinicServiceId: { in: queueCtx.clinicServiceIds },
                  status: VisitStatus.WAITING_CONSULTATION,
                },
              ]
            : []),
        ],
      },
    }),
    prisma.user.findUnique({
      where: { id: doctorId },
      select: {
        role: true,
        employee: {
          select: {
            isMedecin: true,
            doctorCompensationType: true,
            consultationTotalFcfa: true,
            consultationQuotaMode: true,
            consultationQuotaPercent: true,
            consultationQuotaFcfa: true,
          },
        },
      },
    }),
    prisma.visit.count({
      where: {
        ...prescribedTodayWhere,
        patient: { category: PatientCategory.ASSOCIE },
      },
    }),
    prisma.visit.count({ where: prescribedTodayWhere }),
    getMedecinDossierPatients(doctorId).then((rows) => rows.length),
  ]);

  const doctorProfile = {
    role: userWithEmployee!.role,
    employee: userWithEmployee!.employee,
  };
  const quotaFields = serializeDoctorFields(doctorProfile);
  const hasQuota = doctorUsesQuota(doctorProfile);
  const consultationFee = quotaFields.consultationTotalFcfa ?? 0;
  const consultationsGrossFcfa =
    hasQuota && consultationFee > 0
      ? consultationsTotalToday * consultationFee
      : null;
  const consultationsDoctorShareFcfa =
    hasQuota && consultationsGrossFcfa != null
      ? computeConsultationShares(
          consultationsGrossFcfa,
          quotaFields.consultationQuotaPercent ?? 0,
          quotaFields.consultationQuotaFcfa,
          quotaFields.consultationQuotaMode,
          doctorProfile,
        ).doctorShareFcfa
      : null;

  return res.json({
    consultationToday,
    dejaConsulteToday,
    labsWaitingToday,
    labsResultsToday,
    myPatientsToday,
    associePatientsToday,
    hasQuota,
    consultationsTotalToday: hasQuota ? consultationsTotalToday : null,
    consultationsGrossFcfa,
    consultationsDoctorShareFcfa,
    consultationTotalFcfa: quotaFields.consultationTotalFcfa,
    consultationQuotaMode: quotaFields.consultationQuotaMode,
    consultationQuotaPercent: quotaFields.consultationQuotaPercent,
    consultationQuotaFcfa: quotaFields.consultationQuotaFcfa,
    dossierPatientsCount,
  });
});

router.get("/labs-en-attente", async (req, res) => {
  const doctorId = req.user!.id;

  const visits = await prisma.visit.findMany({
    where: {
      AND: [medecinMatchWhere(doctorId), { consultation: { is: labsWaitingWhere() } }],
    },
    include: {
      patient: true,
      assignedDoctor: { select: { id: true, firstName: true, lastName: true } },
      vitalSigns: { orderBy: { recordedAt: "desc" }, take: 1 },
      consultation: {
        include: {
          labApprovedBy: { select: { firstName: true, lastName: true } },
        },
      },
    },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });

  return res.json(visits);
});

const labPersonSelect = {
  id: true,
  firstName: true,
  lastName: true,
  employee: { select: { firstName: true, lastName: true } },
} as const;

const labResultsVisitInclude = {
  patient: {
    include: {
      createdBy: { select: labPersonSelect },
    },
  },
  assignedDoctor: { select: labPersonSelect },
  invoices: {
    where: { type: InvoiceType.LAB_EXAM },
    select: {
      issuedBy: { select: labPersonSelect },
    },
    orderBy: { createdAt: "asc" as const },
  },
  vitalSigns: { orderBy: { recordedAt: "desc" as const }, take: 1 },
  consultation: {
    include: {
      doctor: { select: labPersonSelect },
      labApprovedBy: { select: labPersonSelect },
    },
  },
} as const;

router.get("/labs-resultats", async (req, res) => {
  const doctorId = req.user!.id;

  const visits = await prisma.visit.findMany({
    where: {
      AND: [medecinMatchWhere(doctorId), { consultation: { is: labsResultsWhere() } }],
    },
    include: labResultsVisitInclude,
    orderBy: { updatedAt: "desc" },
    take: 100,
  });

  return res.json(visits);
});

router.get("/labs-resultats/:visitId", async (req, res) => {
  const doctorId = req.user!.id;

  const visit = await prisma.visit.findFirst({
    where: {
      id: String(req.params.visitId),
      AND: [medecinMatchWhere(doctorId), { consultation: { is: labsResultsWhere() } }],
    },
    include: labResultsVisitInclude,
  });

  if (!visit?.consultation) {
    return res.status(404).json({ error: "Résultats laboratoire introuvables" });
  }

  return res.json({
    visit,
    panelResults: parseLabPanelResults(visit.consultation.clinicalNotes),
    panelReceivedAt: parseLabPanelReceivedAt(visit.consultation.clinicalNotes),
    panelDoctorComments: parseLabPanelDoctorComments(visit.consultation.clinicalNotes),
    latestResultAt: parseLatestLabResultAt(visit.consultation.clinicalNotes)?.toISOString() ?? null,
    completed: hasLabResults(visit.consultation.clinicalNotes),
  });
});

const panelDoctorCommentSchema = z.object({
  comment: z.string().max(5000),
});

router.patch("/labs-resultats/:visitId/panels/:panelSlug/comment", async (req, res) => {
  try {
    const doctorId = req.user!.id;
    const visitId = String(req.params.visitId);
    const panelSlug = String(req.params.panelSlug);

    if (!isLabPanelSlug(panelSlug)) {
      return res.status(400).json({ error: "Formulaire laboratoire invalide" });
    }

    const body = panelDoctorCommentSchema.parse(req.body);

    const visit = await prisma.visit.findFirst({
      where: {
        id: visitId,
        AND: [medecinMatchWhere(doctorId), { consultation: { is: labsResultsWhere() } }],
      },
      include: { consultation: true },
    });

    if (!visit?.consultation) {
      return res.status(404).json({ error: "Résultats laboratoire introuvables" });
    }

    const panelResults = parseLabPanelResults(visit.consultation.clinicalNotes);
    if (!panelResults[panelSlug]) {
      return res.status(400).json({ error: "Aucun résultat enregistré pour ce formulaire" });
    }

    const clinicalNotes = upsertLabPanelDoctorComment(
      visit.consultation.clinicalNotes,
      panelSlug,
      body.comment,
      doctorId,
    );

    const consultation = await prisma.consultation.update({
      where: { visitId },
      data: { clinicalNotes },
    });

    return res.json({
      panelSlug,
      panelDoctorComments: parseLabPanelDoctorComments(consultation.clinicalNotes),
    });
  } catch {
    return res.status(400).json({ error: "Données invalides" });
  }
});

router.get("/pharmacy-products", async (_req, res) => {
  const items = await prisma.product.findMany({
    where: { active: true },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      sku: true,
      barcode: true,
      dosage: true,
      pharmaceuticalForm: true,
      quantity: true,
      unitPriceFcfa: true,
    },
  });
  return res.json(items);
});

router.post("/prescribe-exams", async (req, res) => {
  try {
    const body = prescribeExamsSchema.parse(req.body);
    const user = req.user!;
    await refreshExamPriceCache();
    await ensureVisitPatientMergedByPhone(body.visitId);
    const queueCtx = await resolveDoctorQueueContext(user.id);

    const result = await prisma.$transaction(async (tx) => {
      const visit = await tx.visit.findUnique({
        where: { id: body.visitId },
        include: { consultation: true, patient: true },
      });
      if (!visit) throw new Error("VISIT_NOT_FOUND");

      if (!visitBelongsToDoctor(visit, user.id, queueCtx.clinicServiceIds)) {
        throw new Error("NOT_AUTHORIZED");
      }

      if (
        visit.consultation &&
        hasExamsPrescribed(visit.consultation.clinicalNotes) &&
        visit.consultation.doctorId !== user.id
      ) {
        throw new Error("NOT_AUTHORIZED");
      }

      if (
        visit.status === VisitStatus.WAITING_CONSULTATION ||
        visit.assignedDoctorId !== user.id
      ) {
        await tx.visit.update({
          where: { id: body.visitId },
          data: {
            status: VisitStatus.IN_CONSULTATION,
            assignedDoctorId: user.id,
          },
        });
      }

      let existingNotes = visit.consultation?.clinicalNotes;
      const hasResults = hasLabResults(existingNotes);
      /** Ancien verrou « déjà au labo » : on autorise la modification des examens
       *  tant qu’aucun résultat n’est saisi. */
      const labLocked = hasResults;

      let examsByKind = body.examsByKind;
      let examCommentsByKind = body.examCommentsByKind;
      let legacyExams = body.exams;

      if (body.append && body.examsByKind) {
        const existingByKind = parsePrescribedExamsByKind(existingNotes);
        const existingComments = parsePrescribedExamCommentsByKind(existingNotes);
        const newCount = countNewExamsInAppend(existingNotes, body.examsByKind);
        if (newCount === 0) {
          throw new Error("NO_NEW_EXAMS");
        }
        examsByKind = mergeExamsByKind(existingByKind, body.examsByKind);
        examCommentsByKind = {
          ...existingComments,
          ...Object.fromEntries(
            Object.entries(body.examCommentsByKind ?? {}).filter(([, value]) => value?.trim()),
          ),
        };
      }

      const doctorComment = body.doctorComment?.trim() || null;
      const diagnosisFromComment = doctorComment
        ? doctorComment.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 240) || null
        : null;
      if ((examsByKind?.hospitalisation?.length ?? 0) > 0) {
        examsByKind = {
          ...examsByKind!,
          hospitalisation: [HOSPITALISATION_PRESCRIPTION_LABEL],
        };
      }
      const hasHospitalisation = (examsByKind?.hospitalisation?.length ?? 0) > 0;
      if (hasHospitalisation && body.hospitalisationDays != null && body.hospitalisationDays < 1) {
        throw new Error("INVALID_HOSPITALISATION_DAYS");
      }

      let hasExams = examsByKind
        ? flattenPrescribedExams(examsByKind).length > 0
        : (legacyExams?.length ?? 0) > 0;

      // Résultats labo déjà saisis :
      // - réécriture d’examens interdite hors « Ajouter des examens »
      // - ordonnance / notes autorisées même si le client renvoie encore les examens
      const wantsPharmacyOrNotes =
        body.pharmacyOrdonnance !== undefined || (doctorComment?.length ?? 0) >= 2;
      if (
        !body.append &&
        labLocked &&
        existingNotes &&
        hasExamsPrescribed(existingNotes) &&
        hasExams
      ) {
        if (wantsPharmacyOrNotes) {
          examsByKind = undefined;
          examCommentsByKind = undefined;
          legacyExams = undefined;
          hasExams = false;
        } else {
          throw new Error("ALREADY_SENT_TO_LAB");
        }
      }

      const requiresLabWork = prescriptionRequiresLabWork(
        examsByKind ?? (legacyExams?.length ? { examen: legacyExams } : null),
      );

      const nextExamSet =
        examsByKind ?? (legacyExams?.length ? { examen: legacyExams } : null);
      const previousExamSet = parsePrescribedExamsByKind(existingNotes);
      /** Ajout d'examens à une prescription existante : les lignes déjà payées /
       *  envoyées au labo restent acquises, seule la différence revient à la caisse. */
      const examsOnlyAdded =
        body.append ||
        (hasExamsPrescribed(existingNotes) && prescribedExamSetIncludes(nextExamSet, previousExamSet));
      const prescriptionReplaced =
        hasExams &&
        !hasResults &&
        !examsOnlyAdded &&
        hasExamsPrescribed(existingNotes) &&
        !prescribedExamSetsEqual(previousExamSet, nextExamSet);

      if (prescriptionReplaced) {
        await voidReplacedExamPayments(tx, { visitId: body.visitId, userId: user.id });
        existingNotes = clearExamBillingMarkers(existingNotes);
      } else if (hasExams && examsByKind) {
        existingNotes = syncBillingForDoctorLineChange(
          existingNotes,
          examsByKind,
          getLabExamPriceFcfa,
        );
      }

      let notes = hasExams
        ? examsByKind
          ? buildPrescribedExamsNotesByKind(
              examsByKind,
              existingNotes,
              body.notes,
              examCommentsByKind,
            )
          : buildPrescribedExamsNotes(legacyExams ?? [], existingNotes, body.notes)
        : existingNotes;

      const pharmacyLines: PharmacyOrdonnanceLine[] = body.pharmacyOrdonnance?.length
        ? body.pharmacyOrdonnance.map((line) => ({
            productId: line.productId?.trim() || null,
            name: line.name,
            dosage: line.dosage ?? null,
            quantity: line.quantity,
            instructions: line.instructions?.trim() || undefined,
          }))
        : body.append
          ? parsePharmacyOrdonnanceLines(existingNotes)
          : [];

      if (body.pharmacyOrdonnance) {
        notes = mergePharmacyOrdonnanceInNotes(notes ?? "", pharmacyLines);
      }

      const clinicalNotes =
        hasHospitalisation && body.hospitalisationDays
          ? mergeHospitalisationDaysInNotes(notes ?? "", body.hospitalisationDays)
          : notes;

      const consultation = await tx.consultation.upsert({
        where: { visitId: body.visitId },
        update: {
          doctorId: user.id,
          ...(hasExams || body.pharmacyOrdonnance ? { clinicalNotes } : {}),
          ...(doctorComment
            ? {
                doctorComment,
                ...(diagnosisFromComment ? { diagnosis: diagnosisFromComment } : {}),
              }
            : {}),
          ...((prescriptionReplaced ||
            (shouldCreateImmediateInvoice(visit.patient.category) &&
              hasExams &&
              requiresLabWork &&
              !examsOnlyAdded))
            ? {
                labSentToLabAt: null,
                labApprovedById: null,
                ...(prescriptionReplaced ? { labExamReductionFcfa: 0 } : {}),
              }
            : {}),
        },
        create: {
          visitId: body.visitId,
          doctorId: user.id,
          clinicalNotes: clinicalNotes ?? notes,
          doctorComment,
          diagnosis: diagnosisFromComment,
          needsSurgery: false,
          needsHospitalization: false,
        },
      });

      if (hasExams && examsByKind) {
        await syncPrescribedProcedures(
          tx,
          body.visitId,
          examsByKind,
          user.id,
          body.operationAmountFcfa,
          body.operationAssistant,
          body.operationSurgeonPercent,
          body.operationServiceId,
        );
      }

      if (prescriptionReplaced && !(examsByKind?.operation?.length ?? 0)) {
        await tx.surgeryCase.updateMany({
          where: {
            visitId: body.visitId,
            status: {
              in: [
                SurgeryStatus.NOTIFIED,
                SurgeryStatus.QUOTED,
                SurgeryStatus.PAID,
                SurgeryStatus.AUTHORIZED,
              ],
            },
          },
          data: {
            status: SurgeryStatus.CANCELLED,
            paidAt: null,
            authorizedAt: null,
            accountantId: null,
          },
        });
      }

      if (prescriptionReplaced && !(examsByKind?.hospitalisation?.length ?? 0)) {
        await tx.hospitalization.updateMany({
          where: {
            visitId: body.visitId,
            status: { in: [HospitalizationStatus.REQUESTED, HospitalizationStatus.RESERVED] },
          },
          data: { status: HospitalizationStatus.CANCELLED, paidAt: null },
        });
      }

      const directClinical =
        !!examsByKind && isDirectClinicalConsultationPrescription(examsByKind);

      // Ordonnance / notes après envoi labo : mettre à jour sans clôturer le dossier.
      if (
        !hasExams &&
        (doctorComment || pharmacyLines.length || body.pharmacyOrdonnance) &&
        (labLocked || hasExamsPrescribed(existingNotes))
      ) {
        return tx.consultation.update({
          where: { id: consultation.id },
          data: {
            ...(body.pharmacyOrdonnance ? { clinicalNotes } : {}),
            ...(doctorComment
              ? {
                  doctorComment,
                  ...(diagnosisFromComment ? { diagnosis: diagnosisFromComment } : {}),
                }
              : {}),
          },
        });
      }

      if ((!hasExams && (doctorComment || pharmacyLines.length)) || directClinical) {
        const completed = await tx.consultation.update({
          where: { id: consultation.id },
          data: {
            ...(hasExams || body.pharmacyOrdonnance ? { clinicalNotes } : {}),
            ...(doctorComment
              ? {
                  doctorComment,
                  ...(diagnosisFromComment ? { diagnosis: diagnosisFromComment } : {}),
                }
              : {}),
            completedAt: new Date(),
          },
        });
        await tx.visit.update({
          where: { id: body.visitId },
          data: { status: VisitStatus.COMPLETED },
        });
        return completed;
      }

      // Réouverture si le médecin remplace la prescription ou ajoute après une clôture « Consultation ».
      if (
        visit.status !== VisitStatus.CANCELLED &&
        (visit.status === VisitStatus.COMPLETED || prescriptionReplaced)
      ) {
        const hasOperation = (examsByKind?.operation?.length ?? 0) > 0;
        let nextStatus: VisitStatus = VisitStatus.IN_CONSULTATION;
        if (hasOperation) nextStatus = VisitStatus.NEEDS_SURGERY;
        else if (hasHospitalisation) nextStatus = VisitStatus.NEEDS_HOSPITALIZATION;
        await tx.consultation.update({
          where: { id: consultation.id },
          data: { completedAt: null },
        });
        await tx.visit.update({
          where: { id: body.visitId },
          data: { status: nextStatus },
        });
      }

      if (
        !shouldCreateImmediateInvoice(visit.patient.category) &&
        hasExams &&
        requiresLabWork
      ) {
        const grossFcfa = computeLabExamsGrossFcfa(notes);
        const consultationAfterLab = await tx.consultation.update({
          where: { id: consultation.id },
          data: {
            labSentToLabAt: new Date(),
            labApprovedById: user.id,
            labExamReductionFcfa: isExemptPatient(visit.patient.category) ? grossFcfa : 0,
          },
        });
        return consultationAfterLab;
      }

      // ONG / partenaire : examens envoyés directement au labo, facturés en attente au partenaire.
      if (visit.patient.category === PatientCategory.ONG && hasExams && requiresLabWork) {
        await syncPartnerExamInvoices(tx, {
          visitId: visit.id,
          patientId: visit.patientId,
          notes: notes ?? null,
          issuedById: user.id,
        });
        return tx.consultation.update({
          where: { id: consultation.id },
          data: {
            labSentToLabAt: consultation.labSentToLabAt ?? new Date(),
            labApprovedById: consultation.labApprovedById ?? user.id,
          },
        });
      }

      return consultation;
    });

    return res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "VISIT_NOT_FOUND") {
      return res.status(404).json({ error: "Visite introuvable" });
    }
    if (error instanceof Error && error.message === "NOT_AUTHORIZED") {
      return res.status(403).json({ error: "Vous ne pouvez pas modifier cette consultation." });
    }
    if (error instanceof Error && error.message === "NO_NEW_EXAMS") {
      return res.status(400).json({
        error: "Sélectionnez au moins un nouvel examen à ajouter.",
      });
    }
    if (error instanceof Error && error.message === "SURGERY_LOCKED") {
      return res.status(409).json({
        error: "Impossible de modifier : l'opération est déjà en cours ou effectuée.",
      });
    }
    if (error instanceof Error && error.message === "HOSPITALIZATION_LOCKED") {
      return res.status(409).json({
        error: "Impossible de modifier : l'hospitalisation est déjà en cours ou terminée.",
      });
    }
    if (error instanceof Error && error.message === "ALREADY_SENT_TO_LAB") {
      return res.status(409).json({
        error:
          "Des résultats labo sont déjà enregistrés — utilisez « Ajouter des examens » pour compléter la prescription.",
      });
    }
    if (error instanceof Error && error.message === "INVALID_HOSPITALISATION_DAYS") {
      return res.status(400).json({
        error: "Indiquez le nombre de jours d'hospitalisation.",
      });
    }
    if (error instanceof Error && error.message === "CUSTOM_OPERATION_AMOUNT_REQUIRED") {
      return res.status(400).json({
        error: "Indiquez le prix de l'opération saisie.",
      });
    }
    if (error instanceof Error && error.message === "DOCTOR_SERVICE_REQUIRED") {
      return res.status(400).json({
        error: "Aucun service clinique n'est lié à votre compte médecin.",
      });
    }
    if (error instanceof Error && error.message === "ASSISTANT_INVALID") {
      return res.status(400).json({ error: "Anesthésiste introuvable." });
    }
    if (error instanceof Error && error.message === "ASSISTANT_REQUIRED") {
      return res.status(400).json({
        error: "Choisissez un anesthésiste ou saisissez son nom (2 caractères min.).",
      });
    }
    return res.status(400).json({ error: "Données invalides" });
  }
});

router.post("/", async (req, res) => {
  try {
    const body = consultationSchema.parse(req.body);
    const user = req.user!;
    await ensureVisitPatientMergedByPhone(body.visitId);

    const result = await prisma.$transaction(async (tx) => {
      const visit = await tx.visit.findUnique({ where: { id: body.visitId } });
      if (!visit) throw new Error("VISIT_NOT_FOUND");

      const consultation = await tx.consultation.upsert({
        where: { visitId: body.visitId },
        update: {
          diagnosis: body.diagnosis,
          clinicalNotes: body.clinicalNotes,
          needsSurgery: body.needsSurgery,
          needsHospitalization: body.needsHospitalization,
          completedAt: new Date(),
        },
        create: {
          visitId: body.visitId,
          doctorId: user.id,
          diagnosis: body.diagnosis,
          clinicalNotes: body.clinicalNotes,
          needsSurgery: body.needsSurgery,
          needsHospitalization: body.needsHospitalization,
          completedAt: new Date(),
        },
      });

      let nextStatus: VisitStatus = VisitStatus.COMPLETED;
      if (body.needsSurgery) nextStatus = VisitStatus.NEEDS_SURGERY;
      else if (body.needsHospitalization) nextStatus = VisitStatus.NEEDS_HOSPITALIZATION;

      await tx.visit.update({ where: { id: body.visitId }, data: { status: nextStatus } });

      if (body.needsSurgery) {
        const doctorServices = await resolveDoctorClinicServices(user.id);
        const defaultIntervention = await tx.interventionType.findFirst({
          where: {
            active: true,
            ...interventionVisibleForServicesWhere(doctorServices?.ids ?? [], {
              doctorUserId: user.id,
            }),
          },
          orderBy: { category: "asc" },
        });
        if (defaultIntervention) {
          const defaultShares = computeInterventionCostShares(
            defaultIntervention.totalCostFcfa,
            defaultIntervention.surgeonPercent,
            defaultIntervention.anesthesiologistPercent,
          );
          await tx.surgeryCase.upsert({
            where: { visitId: body.visitId },
            update: {
              interventionTypeId: defaultIntervention.id,
              surgeonId: user.id,
              totalCostFcfa: defaultShares.totalCostFcfa,
              surgeonShareFcfa: defaultShares.surgeonShareFcfa,
              clinicShareFcfa: defaultShares.clinicShareFcfa,
              status: SurgeryStatus.NOTIFIED,
            },
            create: {
              visitId: body.visitId,
              interventionTypeId: defaultIntervention.id,
              surgeonId: user.id,
              totalCostFcfa: defaultShares.totalCostFcfa,
              surgeonShareFcfa: defaultShares.surgeonShareFcfa,
              clinicShareFcfa: defaultShares.clinicShareFcfa,
              status: SurgeryStatus.NOTIFIED,
            },
          });
        }
      }

      if (body.needsHospitalization) {
        await ensureHospitalizationFromReferral(tx, body.visitId);
      }

      return consultation;
    });

    return res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "VISIT_NOT_FOUND") {
      return res.status(404).json({ error: "Visite introuvable" });
    }
    return res.status(400).json({ error: "Données invalides" });
  }
});

export default router;
