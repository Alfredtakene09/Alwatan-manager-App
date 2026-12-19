import { Router } from "express";
import { isAnesthetistExemptOperation, operationAnesthetistError } from "../lib/operation-anesthetist.js";
import { stripOphthalmologyCatalogAnesthetist } from "../lib/ophthalmology-anesthetist.js";
import { z } from "zod";
import { ConsultationQuotaMode, InterventionCategory, InvoiceStatus, InvoiceType, PatientCategory, Prisma, SurgeryStatus, UserRole, VisitStatus } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { ensureDefaultClinicServices } from "../lib/clinic-services-seed.js";
import { backfillClinicServiceDoctorLinks, findSelectableDoctorInClinicService, listTransferDoctorsForClinicService } from "../lib/clinic-service-doctors.js";
import {
  EXAMS_PRESCRIBED_PREFIX,
  hasExamsPrescribed,
  hasLabResults,
  appendPaidExamKindMarker,
  buildPrescribedExamsNotes,
  buildPrescribedExamsNotesByKind,
  clearExamBillingMarkers,
  parsePrescribedExamCommentsByKind,
  flattenPrescribedExams,
  isExamKindPaid,
  isOperationOnlyPrescription,
  visitNotExternalWhere,
  parsePaidExamKindsByKind,
  parsePrescribedExamsByKind,
  summarizePrescribedExamFieldNames,
  getUnpaidPrescribedExamKinds,
  EXAM_KIND_ORDER,
  type ExamKindSlug,
} from "../lib/lab-notes.js";
import {
  interventionVisibleForServicesWhere,
  resolveActiveClinicServiceByName,
  resolveVisitClinicServiceId,
  resolveDoctorClinicServices,
} from "../lib/clinic-service-exam.js";
import { computeInterventionCostShares } from "../lib/surgery-cost-shares.js";
import {
  manualOperationCode,
  rememberManualServiceOperation,
} from "../lib/manual-service-operation.js";
import {
  medecinDejaConsulteListVisitWhere,
  medecinPendingConsultationVisitWhere,
  resolveDoctorQueueContext,
  visitBelongsToDoctor,
} from "../lib/medecin-queues.js";
import { ensureVisitPatientMergedByPhone } from "../lib/merge-patients.js";
import { isAllowedReceptionReduction } from "../lib/reception-reduction.js";
import {
  canAccessModule,
  canReduceExamPrices,
  isReceptionExamReductionCapped,
  type AppUserRole,
} from "../lib/roles.js";
import { generateInvoiceNumber, generatePatientCode } from "../lib/patient-code.js";
import { collectExternalLabOrderPayment } from "../lib/external-lab-payment.js";
import { computeGrossFcfaFromExamLabels, computeLabExamsGrossFcfa, buildLabExamLines, refreshExamPriceCache } from "../lib/lab-exam-prices.js";
import { buildExamSheetsByKind } from "../lib/exam-billing.js";
import {
  EXTERNAL_PATIENT_VISIT_NOTE,
  EXTERNAL_EXAMS_PENDING_NOTE,
  buildExternalPatientVisitNote,
  extractExternalPatientService,
} from "../lib/visit-external.js";
import {
  keepLatestVisitPerPatient,
} from "../lib/visit-dedupe.js";
import {
  PATIENT_HAS_PAYMENTS_MESSAGE,
  PATIENT_HAS_PAYMENTS_CODE,
} from "../lib/patient-payment-guard.js";
import { computeConsultationAmounts } from "../lib/consultation-amounts.js";
import {
  computeConsultationShares,
  doctorUsesQuota,
  serializeDoctorFields,
  selectableDoctorIncludingPausedWhere,
  selectableDoctorByIdWhere,
  type DoctorProfile,
} from "../lib/doctor-compensation.js";
import { isOperationAssistantStaff } from "../lib/doctor-profile.js";
import { resolveConsultationFeeForPatientDoctor } from "../lib/consultation-validity.js";
import {
  resolveConsultationBilling,
  isComptabiliteBillablePatient,
  comptabilitePatientWhere,
  shouldCreateImmediateInvoice,
} from "../lib/patient-billing.js";
import { consultationInvoiceCreateData, consultationInvoiceUpdateData } from "../lib/consultation-invoice.js";
import { planReconsultation, archiveVisitsForReconsultation } from "../lib/reconsultation.js";
import {
  findPatientForDossierFusion,
} from "../lib/duplicate-detection.js";
import {
  collectedInvoicesWhere,
  INVOICE_TYPE_LABELS,
  invoiceCollectedAt,
} from "../lib/revenue-stats.js";
import { ageUnitSchema, patientAgeShape, refinePatientAge } from "../lib/patient-age.js";
import { requireAuth, requireAdmin, requireModule, requireUiAction } from "../middleware/auth.js";
import {
  applyExamReclamationRefund,
  ReclamationRefundError,
  voidAllPaidLabExams,
} from "../lib/exam-reclamation-refund.js";
import {
  receptionistOwnsPatient,
  receptionistOwnVisitsWhere,
} from "../lib/reception-scope.js";

const visitInclude = {
  patient: true,
  assignedDoctor: { select: { id: true, firstName: true, lastName: true } },
  assignedClinicService: { select: { id: true, name: true } },
  vitalSigns: { orderBy: { recordedAt: "desc" as const }, take: 1 },
  consultation: true,
  invoices: {
    where: { type: InvoiceType.CONSULTATION },
    orderBy: { createdAt: "desc" as const },
    take: 1,
  },
  surgeryCase: { include: { interventionType: true, surgeon: true } },
  hospitalization: { include: { room: true } },
};

function mapVisitWithBilling<T extends {
  consultationFeeFcfa: number | null;
  reductionFcfa: number | null;
  invoices: {
    id: string;
    invoiceNumber: string;
    amountFcfa: number;
    paidAmountFcfa: number;
    status: string;
  }[];
}>(visit: T, doctor?: DoctorProfile | null) {
  const invoice = visit.invoices[0];
  const amounts = computeConsultationAmounts(
    visit.consultationFeeFcfa,
    visit.reductionFcfa,
    invoice?.amountFcfa,
  );
  const paidFcfa =
    invoice && invoice.status !== InvoiceStatus.CANCELLED
      ? Math.max(0, invoice.paidAmountFcfa)
      : 0;
  const employee = doctor?.employee;
  const doctorShare =
    doctor && employee && paidFcfa > 0
      ? computeConsultationShares(
          paidFcfa,
          employee.consultationQuotaPercent ?? 0,
          employee.consultationQuotaFcfa,
          employee.consultationQuotaMode ?? ConsultationQuotaMode.PERCENT,
          doctor,
        ).doctorShareFcfa
      : null;

  return {
    ...visit,
    billing: {
      ...amounts,
      invoiceId: invoice?.id ?? null,
      invoiceNumber: invoice?.invoiceNumber ?? null,
      invoiceStatus: invoice?.status ?? null,
      paidFcfa,
      doctorShareFcfa: doctorShare,
      doctorQuotaPercent:
        doctor && employee && employee.consultationQuotaMode !== ConsultationQuotaMode.FIXED_AMOUNT
          ? (employee.consultationQuotaPercent ?? null)
          : null,
    },
  };
}

/** Nombre maximal de visites renvoyées par une file (les plus récentes sont gardées). */
const VISIT_QUEUE_LIMIT = 300;

const router = Router();
router.use(requireAuth);

const visitSchema = z.object({
  patientId: z.string(),
  doctorId: z.string().optional(),
  service: z.string().trim().min(1).max(120).optional(),
  consultationAmountFcfa: z.number().int().min(0).optional(),
  reductionFcfa: z.number().int().min(0).optional(),
  weightKg: z.number().optional(),
  bloodPressure: z.string().optional(),
  temperatureC: z.number().optional(),
  pulseBpm: z.number().int().optional(),
  notes: z.string().optional(),
});

router.get("/doctors", async (req, res) => {
  const user = req.user!;
  if (
    !canAccessModule(user.role, "reception") &&
    !canAccessModule(user.role, "consultation") &&
    !canAccessModule(user.role, "bloc-salles")
  ) {
    return res.status(403).json({ error: "Accès refusé" });
  }

  await backfillClinicServiceDoctorLinks();

  // Inclure les médecins « en pause » : la réception doit voir tous les liés au service.
  const doctors = await prisma.user.findMany({
    where: selectableDoctorIncludingPausedWhere,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      role: true,
      acceptingPatients: true,
      employee: {
        select: {
          isMedecin: true,
          specialty: true,
          availabilitySlots: true,
          doctorCompensationType: true,
          consultationTotalFcfa: true,
          consultationQuotaMode: true,
          consultationQuotaPercent: true,
          consultationQuotaFcfa: true,
          consultationValidityDays: true,
          consultationRenewalPolicy: true,
          surgeryQuotaPercent: true,
          jobTitle: true,
          service: true,
          clinicServiceId: true,
          clinicService: { select: { id: true, name: true } },
          clinicServiceLinks: {
            select: {
              isDefault: true,
              clinicService: { select: { id: true, name: true, active: true } },
            },
          },
        },
      },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
  return res.json(
    doctors.map((doctor) => {
      const clinicService = doctor.employee?.clinicService ?? null;
      const serviceName = clinicService?.name ?? doctor.employee?.service ?? null;
      const clinicServices = (doctor.employee?.clinicServiceLinks ?? [])
        .filter((link) => link.clinicService.active)
        .map((link) => ({
          id: link.clinicService.id,
          name: link.clinicService.name,
          isDefault: link.isDefault,
        }))
        .sort((a, b) => {
          if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
          return a.name.localeCompare(b.name, "fr");
        });
      const resolvedServices =
        clinicServices.length > 0
          ? clinicServices
          : clinicService
            ? [{ id: clinicService.id, name: clinicService.name, isDefault: true }]
            : [];
      return {
        id: doctor.id,
        firstName: doctor.firstName,
        lastName: doctor.lastName,
        acceptingPatients: doctor.acceptingPatients,
        specialty: doctor.employee?.specialty ?? null,
        jobTitle: doctor.employee?.jobTitle ?? null,
        availabilitySlots: doctor.employee?.availabilitySlots ?? null,
        clinicServiceId: clinicService?.id ?? doctor.employee?.clinicServiceId ?? null,
        service: serviceName,
        clinicService,
        clinicServiceIds: resolvedServices.map((s) => s.id),
        clinicServices: resolvedServices,
        ...serializeDoctorFields({ role: doctor.role, employee: doctor.employee }),
      };
    }),
  );
});

router.get("/operation-assistants", async (req, res) => {
  const user = req.user!;
  if (
    !canAccessModule(user.role, "reception") &&
    !canAccessModule(user.role, "consultation")
  ) {
    return res.status(403).json({ error: "Accès refusé" });
  }

  const employees = await prisma.employee.findMany({
    where: { active: true },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      jobTitle: true,
      specialty: true,
      isMedecin: true,
      surgeryQuotaPercent: true,
      user: {
        select: { id: true, active: true, firstName: true, lastName: true },
      },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });

  const assistants = employees
    .filter(
      (employee) =>
        isOperationAssistantStaff(employee) &&
        (employee.user == null || employee.user.active),
    )
    .map((employee) => ({
      id: employee.user?.id ?? null,
      employeeId: employee.id,
      firstName: employee.user?.firstName ?? employee.firstName,
      lastName: employee.user?.lastName ?? employee.lastName,
      isMedecin: employee.isMedecin,
      jobTitle: employee.jobTitle,
      specialty: employee.specialty,
      surgeryQuotaPercent: employee.surgeryQuotaPercent,
    }));

  return res.json(assistants);
});

router.get("/external-services", requireModule("reception"), async (_req, res) => {
  await ensureDefaultClinicServices(prisma);

  const items = await prisma.clinicService.findMany({
    where: { active: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true },
  });
  return res.json(items);
});

router.get("/", async (req, res) => {
  const user = req.user!;
  const queue = req.query.queue as string | undefined;
  const statusFilter: VisitStatus[] = [];
  if (canAccessModule(user.role, "consultation")) {
    statusFilter.push(VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION);
  }
  if (canAccessModule(user.role, "comptabilite")) {
    statusFilter.push(
      VisitStatus.NEEDS_SURGERY,
      VisitStatus.NEEDS_HOSPITALIZATION,
      VisitStatus.AWAITING_ACCOUNTING,
    );
  }
  if (canAccessModule(user.role, "reception")) {
    statusFilter.push(VisitStatus.WAITING_CONSULTATION);
  }

  if (!statusFilter.length) {
    return res.status(403).json({ error: "Accès refusé" });
  }

  const where: Prisma.VisitWhereInput = { status: { in: statusFilter } };

  if (
    queue === "supervision" &&
    (user.role === UserRole.ADMIN ||
      user.role === UserRole.COMPTABLE ||
      user.role === UserRole.GESTIONNAIRE)
  ) {
    where.status = { in: [VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION] };
  } else if (queue === "pending" && canAccessModule(user.role, "consultation")) {
    const queueCtx = await resolveDoctorQueueContext(user.id);
    Object.assign(
      where,
      medecinPendingConsultationVisitWhere(user.id, queueCtx.clinicServiceIds),
    );
  }

  if (queue === "consulted" && canAccessModule(user.role, "consultation")) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    Object.assign(where, medecinDejaConsulteListVisitWhere(user.id, startOfToday));
  }

  if (queue === "my-patients" && canAccessModule(user.role, "consultation")) {
    where.status = { in: [VisitStatus.WAITING_CONSULTATION, VisitStatus.IN_CONSULTATION] };
    where.OR = [
      { assignedDoctorId: user.id },
      { consultation: { is: { doctorId: user.id } } },
    ];
  }

  const ownVisits = receptionistOwnVisitsWhere(user);
  const consultationWhere: Prisma.VisitWhereInput = {
    AND: [
      where,
      visitNotExternalWhere(),
      ...(Object.keys(ownVisits).length ? [ownVisits] : []),
    ],
  };
  const recentFirst = queue === "consulted" || queue === "my-patients";
  // Les files d'attente s'affichent de la plus ancienne à la plus récente, mais la limite doit
  // garder les visites les PLUS RÉCENTES : sinon, dès que la file dépasse la limite, les
  // patients du jour disparaissent derrière d'anciennes visites jamais clôturées.
  const fetched = await prisma.visit.findMany({
    where: consultationWhere,
    include: visitInclude,
    orderBy: recentFirst ? { updatedAt: "desc" } : [{ createdAt: "desc" }, { id: "desc" }],
    take: VISIT_QUEUE_LIMIT,
  });
  const visits = recentFirst ? fetched : fetched.reverse();

  let viewerDoctor: DoctorProfile | null = null;
  if (canAccessModule(user.role, "consultation") && queue !== "supervision") {
    const viewer = await prisma.user.findUnique({
      where: { id: user.id },
      select: { role: true, employee: true },
    });
    if (viewer && doctorUsesQuota(viewer)) viewerDoctor = viewer;
  }
  return res.json(
    visits.map((visit) => {
      const ownsVisit =
        visit.assignedDoctorId === user.id || visit.consultation?.doctorId === user.id;
      return mapVisitWithBilling(visit, ownsVisit ? viewerDoctor : null);
    }),
  );
});

router.get("/transfer-services", requireModule("consultation"), async (_req, res) => {
  try {
    await ensureDefaultClinicServices(prisma);
    await backfillClinicServiceDoctorLinks();

    const services = await prisma.clinicService.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true },
    });

    const withDoctors = await Promise.all(
      services.map(async (service) => {
        const doctors = await listTransferDoctorsForClinicService(service.id);
        return {
          id: service.id,
          name: service.name,
          doctorCount: doctors.length,
          doctors,
        };
      }),
    );

    return res.json(withDoctors);
  } catch (error) {
    console.error("[transfer-services]", error);
    return res.status(500).json({ error: "Impossible de charger les services." });
  }
});

router.patch("/:id/start-consultation", requireModule("consultation"), async (req, res) => {
  const visitId = String(req.params.id);
  const user = req.user!;
  await ensureVisitPatientMergedByPhone(visitId);
  const existing = await prisma.visit.findUnique({
    where: { id: visitId },
    include: { consultation: { select: { doctorId: true } } },
  });
  if (!existing) return res.status(404).json({ error: "Visite introuvable" });

  const queueCtx = await resolveDoctorQueueContext(user.id);
  if (!visitBelongsToDoctor(existing, user.id, queueCtx.clinicServiceIds)) {
    return res.status(403).json({ error: "Ce patient n'est pas assigné à votre compte." });
  }

  // Un autre médecin a déjà démarré la consultation.
  if (
    existing.status === VisitStatus.IN_CONSULTATION &&
    existing.assignedDoctorId &&
    existing.assignedDoctorId !== user.id
  ) {
    return res.status(409).json({
      error: "Ce patient est déjà en consultation avec un autre médecin.",
    });
  }

  if (
    existing.status !== VisitStatus.WAITING_CONSULTATION &&
    existing.status !== VisitStatus.IN_CONSULTATION
  ) {
    return res.status(409).json({ error: "Cette visite n'est plus en attente de consultation." });
  }

  const claimed = await prisma.visit.updateMany({
    where: {
      id: visitId,
      status: VisitStatus.WAITING_CONSULTATION,
    },
    data: {
      status: VisitStatus.IN_CONSULTATION,
      assignedDoctorId: user.id,
    },
  });

  if (claimed.count !== 1) {
    const latest = await prisma.visit.findUnique({
      where: { id: visitId },
      select: { status: true, assignedDoctorId: true },
    });
    if (
      latest?.status === VisitStatus.IN_CONSULTATION &&
      latest.assignedDoctorId === user.id
    ) {
      const visit = await prisma.visit.findUniqueOrThrow({
        where: { id: visitId },
        include: visitInclude,
      });
      return res.json(mapVisitWithBilling(visit));
    }
    return res.status(409).json({
      error: "Ce patient est déjà en consultation avec un autre médecin.",
    });
  }

  const visit = await prisma.visit.findUniqueOrThrow({
    where: { id: visitId },
    include: visitInclude,
  });

  return res.json(mapVisitWithBilling(visit));
});

const transferSchema = z.object({
  clinicServiceId: z.string().min(1),
  doctorId: z.string().min(1),
});

router.patch("/:id/transfer", requireModule("consultation"), async (req, res) => {
  try {
    const visitId = String(req.params.id);
    const user = req.user!;
    const body = transferSchema.parse(req.body);

    const service = await prisma.clinicService.findFirst({
      where: { id: body.clinicServiceId, active: true },
      select: {
        id: true,
        name: true,
      },
    });
    if (!service) return res.status(400).json({ error: "Service invalide" });

    const targetDoctor = await findSelectableDoctorInClinicService(body.doctorId, service.id);
    if (!targetDoctor) {
      return res.status(400).json({ error: "Médecin invalide pour ce service" });
    }

    const existing = await prisma.visit.findUnique({
      where: { id: visitId },
      include: { consultation: true },
    });
    if (!existing) return res.status(404).json({ error: "Visite introuvable" });

    const queueCtx = await resolveDoctorQueueContext(user.id);
    if (!visitBelongsToDoctor(existing, user.id, queueCtx.clinicServiceIds)) {
      return res.status(403).json({ error: "Vous ne pouvez transférer que vos propres patients." });
    }

    if (existing.status === VisitStatus.CANCELLED) {
      return res.status(409).json({ error: "Cette visite est annulée." });
    }

    const alreadyConsulted = hasExamsPrescribed(existing.consultation?.clinicalNotes ?? null);
    const hasClinicalContent = Boolean(
      existing.consultation &&
        (alreadyConsulted ||
          existing.consultation.doctorComment?.trim() ||
          existing.consultation.diagnosis?.trim() ||
          existing.consultation.completedAt),
    );

    if (
      targetDoctor.id === existing.assignedDoctorId &&
      service.id === existing.assignedClinicServiceId
    ) {
      return res.status(400).json({ error: "Choisissez un autre médecin ou un autre service." });
    }

    const transferNote = `Transféré vers ${service.name} — Dr ${targetDoctor.firstName} ${targetDoctor.lastName}`;

    // Après consultation : nouvelle visite en attente chez le médecin cible (historique conservé).
    if (hasClinicalContent || existing.status === VisitStatus.COMPLETED) {
      const visit = await prisma.$transaction(async (tx) => {
        await tx.visit.update({
          where: { id: existing.id },
          data: {
            assignedDoctorId: null,
            ...(!alreadyConsulted &&
            (existing.status === VisitStatus.WAITING_CONSULTATION ||
              existing.status === VisitStatus.IN_CONSULTATION)
              ? { status: VisitStatus.COMPLETED }
              : {}),
          },
        });
        return tx.visit.create({
          data: {
            patientId: existing.patientId,
            status: VisitStatus.WAITING_CONSULTATION,
            assignedDoctorId: targetDoctor.id,
            assignedClinicServiceId: service.id,
            notes: transferNote,
            createdById: existing.createdById,
          },
          include: visitInclude,
        });
      });
      return res.json(mapVisitWithBilling(visit));
    }

    if (
      existing.status !== VisitStatus.WAITING_CONSULTATION &&
      existing.status !== VisitStatus.IN_CONSULTATION
    ) {
      return res.status(409).json({ error: "Ce patient n'est plus en file de consultation." });
    }

    const visit = await prisma.$transaction(async (tx) => {
      if (existing.consultation) {
        await tx.consultation.delete({ where: { visitId } });
      }

      return tx.visit.update({
        where: { id: visitId },
        data: {
          assignedDoctorId: targetDoctor.id,
          assignedClinicServiceId: service.id,
          status: VisitStatus.WAITING_CONSULTATION,
          notes: transferNote,
        },
        include: visitInclude,
      });
    });

    return res.json(mapVisitWithBilling(visit));
  } catch {
    return res.status(400).json({ error: "Données invalides" });
  }
});

router.get("/consultations-comptabilite", async (req, res) => {
  const user = req.user!;
  if (!canAccessModule(user.role, "comptabilite")) {
    return res.status(403).json({ error: "Accès refusé" });
  }

  const statusFilter = req.query.status as string | undefined;

  const visits = await prisma.visit.findMany({
    where: {
      patient: comptabilitePatientWhere(),
      OR: [
        { consultationFeeFcfa: { not: null } },
        { invoices: { some: { type: InvoiceType.CONSULTATION } } },
      ],
    },
    include: {
      patient: { select: { code: true, firstName: true, lastName: true, service: true } },
      assignedDoctor: { select: { firstName: true, lastName: true } },
      invoices: {
        where: {
          type: InvoiceType.CONSULTATION,
        },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  const rows = visits
    .map((visit) => {
      const invoice = visit.invoices[0];
      const amounts = computeConsultationAmounts(
        visit.consultationFeeFcfa,
        visit.reductionFcfa,
        invoice?.amountFcfa,
      );

      return {
        visitId: visit.id,
        patient: visit.patient,
        doctor: visit.assignedDoctor,
        ...amounts,
        invoiceId: invoice?.id ?? null,
        invoiceNumber: invoice?.invoiceNumber ?? null,
        invoiceStatus: invoice?.status ?? null,
        visitStatus: visit.status,
        createdAt: visit.createdAt,
      };
    })
    .filter((row) => !statusFilter || row.invoiceStatus === statusFilter);

  return res.json(rows);
});

router.get("/encaissements-comptabilite", async (req, res) => {
  const user = req.user!;
  if (!canAccessModule(user.role, "comptabilite")) {
    return res.status(403).json({ error: "Accès refusé" });
  }

  const typeFilter = req.query.type as string | undefined;
  const limit = Math.min(Number(req.query.limit ?? 500), 1000);

  const invoices = await prisma.invoice.findMany({
    where: {
      ...collectedInvoicesWhere(new Date(0)),
      ...(typeFilter ? { type: typeFilter as InvoiceType } : {}),
    },
    include: {
      patient: { select: { code: true, firstName: true, lastName: true, service: true } },
      visit: {
        select: {
          assignedDoctor: { select: { firstName: true, lastName: true } },
        },
      },
      issuedBy: { select: { firstName: true, lastName: true } },
    },
    orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
    take: limit,
  });

  const rows = invoices
    .map((invoice) => {
      const collectedAt = invoiceCollectedAt(invoice);
      if (!collectedAt) return null;

      return {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        type: invoice.type,
        typeLabel: INVOICE_TYPE_LABELS[invoice.type],
        amountFcfa: invoice.amountFcfa,
        status: invoice.status,
        patient: invoice.patient,
        doctor: invoice.visit?.assignedDoctor ?? null,
        issuedBy: invoice.issuedBy,
        collectedAt: collectedAt.toISOString(),
        createdAt: invoice.createdAt.toISOString(),
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  return res.json(rows);
});

router.get("/compte-rendu-receptions", async (req, res) => {
  const user = req.user!;
  if (!canAccessModule(user.role, "comptabilite")) {
    return res.status(403).json({ error: "Accès refusé" });
  }

  const visits = await prisma.visit.findMany({
    where: {
      patient: comptabilitePatientWhere(),
      OR: [
        { consultationFeeFcfa: { not: null } },
        { invoices: { some: { type: InvoiceType.CONSULTATION } } },
      ],
    },
    include: {
      patient: { select: { code: true, firstName: true, lastName: true, service: true } },
      assignedDoctor: { select: { firstName: true, lastName: true } },
      invoices: {
        where: {
          type: InvoiceType.CONSULTATION,
        },
        orderBy: { createdAt: "desc" },
        take: 1,
        include: {
          issuedBy: { select: { id: true, firstName: true, lastName: true, role: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  const grouped = new Map<
    string,
    {
      receptionist: { id: string; firstName: string; lastName: string };
      rows: Array<{
        visitId: string;
        patient: { code: string; firstName: string; lastName: string };
        doctor: { firstName: string; lastName: string } | null;
        consultationFeeFcfa: number;
        reductionFcfa: number;
        totalFcfa: number;
        invoiceId: string | null;
        invoiceNumber: string | null;
        invoiceStatus: string | null;
        visitStatus: string;
        createdAt: string;
      }>;
      totalNet: number;
      totalReduction: number;
      count: number;
    }
  >();

  for (const visit of visits) {
    const invoice = visit.invoices[0];
    const receptionist = invoice?.issuedBy;
    if (!receptionist) continue;

    const amounts = computeConsultationAmounts(
      visit.consultationFeeFcfa,
      visit.reductionFcfa,
      invoice?.amountFcfa,
    );

    const row = {
      visitId: visit.id,
      patient: visit.patient,
      doctor: visit.assignedDoctor,
      ...amounts,
      invoiceId: invoice?.id ?? null,
      invoiceNumber: invoice?.invoiceNumber ?? null,
      invoiceStatus: invoice?.status ?? null,
      visitStatus: visit.status,
      createdAt: visit.createdAt.toISOString(),
    };

    const existing = grouped.get(receptionist.id);
    if (existing) {
      existing.rows.push(row);
      existing.totalNet += amounts.totalFcfa;
      existing.totalReduction += amounts.reductionFcfa;
      existing.count += 1;
    } else {
      grouped.set(receptionist.id, {
        receptionist: {
          id: receptionist.id,
          firstName: receptionist.firstName,
          lastName: receptionist.lastName,
        },
        rows: [row],
        totalNet: amounts.totalFcfa,
        totalReduction: amounts.reductionFcfa,
        count: 1,
      });
    }
  }

  const receptionists = Array.from(grouped.values()).sort((a, b) =>
    `${a.receptionist.lastName} ${a.receptionist.firstName}`.localeCompare(
      `${b.receptionist.lastName} ${b.receptionist.firstName}`,
    ),
  );

  return res.json({ receptionists });
});

router.get("/etat-patients", requireModule("reception"), async (req, res) => {
  const visits = await prisma.visit.findMany({
    where: {
      status: { notIn: [VisitStatus.CANCELLED] },
      ...receptionistOwnVisitsWhere(req.user!),
    },
    select: {
      id: true,
      patientId: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      patient: {
        select: {
          id: true,
          code: true,
          firstName: true,
          lastName: true,
          phone: true,
          createdAt: true,
        },
      },
      assignedDoctor: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 300,
  });

  const result = keepLatestVisitPerPatient(visits);
  result.sort((a, b) => {
    const byDate = b.patient.createdAt.getTime() - a.patient.createdAt.getTime();
    if (byDate !== 0) return byDate;
    const num = (code: string) => {
      const m = code.match(/(\d+)$/);
      return m ? Number(m[1]) : 0;
    };
    return num(b.patient.code) - num(a.patient.code);
  });
  return res.json(result);
});

router.post("/", requireModule("reception"), requireUiAction("reception.reconsult"), async (req, res) => {
  try {
    const body = visitSchema.parse(req.body);
    const plan = await planReconsultation(body.patientId);

    if (body.doctorId) {
      const doctor = await prisma.user.findFirst({
        where: selectableDoctorByIdWhere(body.doctorId),
      });
      if (!doctor) {
        return res.status(400).json({ error: "Médecin invalide" });
      }
    }

    if ((body.reductionFcfa ?? 0) > 0 && !canReduceExamPrices(req.user!.role as AppUserRole)) {
      return res.status(403).json({ error: "Seul l'administrateur peut appliquer une réduction." });
    }
    if (body.consultationAmountFcfa && (body.reductionFcfa ?? 0) > body.consultationAmountFcfa) {
      return res.status(400).json({ error: "La réduction ne peut pas dépasser le montant." });
    }

    const patient = await prisma.patient.findUnique({ where: { id: body.patientId } });
    if (!patient || !receptionistOwnsPatient(req.user!, patient)) {
      return res.status(404).json({ error: "Patient introuvable" });
    }

    let consultationAmountFcfa = body.consultationAmountFcfa;
    let renewalHint: string | undefined;

    if (body.doctorId) {
      try {
        const renewal = await resolveConsultationFeeForPatientDoctor({
          patientId: body.patientId,
          doctorId: body.doctorId,
          requestedAmount: body.consultationAmountFcfa,
        });
        consultationAmountFcfa = renewal.amountFcfa;
        renewalHint = renewal.message;
      } catch {
        return res.status(400).json({ error: "Impossible de calculer le tarif de consultation." });
      }
    }

    const billing = resolveConsultationBilling(
      patient.category,
      consultationAmountFcfa,
      body.reductionFcfa ?? 0,
      patient.discountPercent,
    );
    const requestedService = body.service?.trim();
    const clinicService = await resolveActiveClinicServiceByName(
      prisma,
      requestedService || patient.service,
    );
    const serviceName = clinicService?.name ?? requestedService ?? patient.service;
    const doctorServiceId = body.doctorId
      ? await resolveVisitClinicServiceId(body.doctorId, serviceName)
      : null;

    const visit = await prisma.$transaction(async (tx) => {
      await tx.patient.update({
        where: { id: patient.id },
        data: {
          active: true,
          updatedById: req.user!.id,
          ...(serviceName ? { service: serviceName } : {}),
        },
      });

      if (plan.action === "create" && plan.archiveVisitIds.length) {
        await archiveVisitsForReconsultation(tx, plan.archiveVisitIds);
      }

      if (plan.action === "update") {
        const updatedVisit = await tx.visit.update({
          where: { id: plan.visitId },
          data: {
            status: VisitStatus.WAITING_CONSULTATION,
            assignedDoctorId: body.doctorId,
            ...(body.doctorId ? { assignedClinicServiceId: doctorServiceId } : {}),
            consultationFeeFcfa: billing.consultationAmountFcfa || undefined,
            reductionFcfa: billing.reductionFcfa,
            notes: body.notes,
          },
        });

        if (body.weightKg || body.bloodPressure || body.temperatureC || body.pulseBpm) {
          await tx.vitalSign.create({
            data: {
              visitId: updatedVisit.id,
              patientId: body.patientId,
              weightKg: body.weightKg,
              bloodPressure: body.bloodPressure,
              temperatureC: body.temperatureC,
              pulseBpm: body.pulseBpm,
              recordedById: req.user!.id,
            },
          });
        }

        let invoiceNumber: string | undefined;
        if (billing.billableAmountFcfa > 0) {
          const existingInvoice = await tx.invoice.findFirst({
            where: { visitId: updatedVisit.id, type: InvoiceType.CONSULTATION },
          });

          if (existingInvoice?.status === InvoiceStatus.PAID) {
            invoiceNumber = existingInvoice.invoiceNumber;
          } else if (existingInvoice) {
            const invoice = await tx.invoice.update({
              where: { id: existingInvoice.id },
              data: consultationInvoiceUpdateData(patient.category, billing.billableAmountFcfa),
            });
            invoiceNumber = invoice.invoiceNumber;
          } else {
            const invoice = await tx.invoice.create({
              data: consultationInvoiceCreateData(patient.category, {
                invoiceNumber: await generateInvoiceNumber(tx),
                patientId: body.patientId,
                visitId: updatedVisit.id,
                amountFcfa: billing.billableAmountFcfa,
                issuedById: req.user!.id,
              }),
            });
            invoiceNumber = invoice.invoiceNumber;
          }
        }

        return {
          ...updatedVisit,
          invoiceNumber,
          totalFcfa: billing.billableAmountFcfa,
          patientCategory: patient.category,
          billingDeferred: !shouldCreateImmediateInvoice(patient.category),
          renewalHint,
        };
      }

      const createdVisit = await tx.visit.create({
        data: {
          patientId: body.patientId,
          status: VisitStatus.WAITING_CONSULTATION,
          createdById: req.user!.id,
          assignedDoctorId: body.doctorId,
          ...(body.doctorId ? { assignedClinicServiceId: doctorServiceId } : {}),
          consultationFeeFcfa: billing.consultationAmountFcfa || undefined,
          reductionFcfa: billing.reductionFcfa,
          notes: body.notes,
        },
      });

      if (body.weightKg || body.bloodPressure || body.temperatureC || body.pulseBpm) {
        await tx.vitalSign.create({
          data: {
            visitId: createdVisit.id,
            patientId: body.patientId,
            weightKg: body.weightKg,
            bloodPressure: body.bloodPressure,
            temperatureC: body.temperatureC,
            pulseBpm: body.pulseBpm,
            recordedById: req.user!.id,
          },
        });
      }

      if (billing.billableAmountFcfa > 0) {
        const invoice = await tx.invoice.create({
          data: consultationInvoiceCreateData(patient.category, {
            invoiceNumber: await generateInvoiceNumber(tx),
            patientId: body.patientId,
            visitId: createdVisit.id,
            amountFcfa: billing.billableAmountFcfa,
            issuedById: req.user!.id,
          }),
        });

        return {
          ...createdVisit,
          invoiceNumber: invoice.invoiceNumber,
          totalFcfa: billing.billableAmountFcfa,
          patientCategory: patient.category,
          billingDeferred: !shouldCreateImmediateInvoice(patient.category),
          renewalHint,
        };
      }

      return {
        ...createdVisit,
        totalFcfa: billing.billableAmountFcfa,
        patientCategory: patient.category,
        billingDeferred: !shouldCreateImmediateInvoice(patient.category),
        renewalHint,
      };
    });

    return res.status(201).json(visit);
  } catch (error) {
    if (error instanceof Error && error.message === PATIENT_HAS_PAYMENTS_CODE) {
      return res.status(409).json({ error: PATIENT_HAS_PAYMENTS_MESSAGE });
    }
    return res.status(400).json({ error: "Données invalides" });
  }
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

const operationAssistantSchema = z
  .object({
    anesthesiologistId: z.string().min(1).nullable().optional(),
    anesthesiologistName: z.string().min(2).max(120).nullable().optional(),
    anesthesiologistPercent: z.number().int().min(0).max(99).optional(),
  })
  .optional();

const trimmedString = (minLength = 1) =>
  z.preprocess(
    (value) => (typeof value === "string" ? value.trim() : value),
    z.string().min(minLength),
  );

const externalLabOrderSchema = z
  .object({
    patientId: z.string().optional(),
    firstName: trimmedString(2).optional(),
    lastName: trimmedString(2).optional(),
    phone: z.preprocess((value) => (typeof value === "string" ? value.trim() : value), z.string().optional()),
    gender: z.preprocess((value) => (typeof value === "string" ? value.trim() : value), z.string().optional()),
    service: z.string().max(120).optional(),
    /** Médecin / prescripteur optionnel (ordonnance externe) */
    doctorId: z.string().optional(),
    prescriberDoctorId: z.string().optional(),
    ...patientAgeShape,
    exams: z.array(z.string().min(1)).optional(),
    examsByKind: examsByKindSchema.optional(),
    reductionFcfa: z.coerce.number().int().min(0).default(0),
    /** Montant net facturé (surcharge le calcul catalogue − réduction). */
    amountFcfa: z.number().int().min(0).optional(),
    /** Montant dédié à l’opération (parts % appliquées sur le SurgeryCase). */
    operationAmountFcfa: z.number().int().min(0).optional(),
    /** % médecin saisi à la sélection (prérempli depuis la fiche). */
    operationSurgeonPercent: z.number().int().min(1).max(99).optional(),
    operationAssistant: operationAssistantSchema,
    /** Service choisi pour l’opération (patient externe : prix saisi, pas le catalogue). */
    operationServiceId: z.string().min(1).optional(),
    /** Enregistre le dossier sans encaisser : le paiement se fait ensuite (partiel ou total). */
    deferCollection: z.boolean().optional(),
  })
  .refine((data) => data.patientId || (data.firstName && data.lastName), {
    message: "Patient requis",
  })
  .refine(
    (data) => {
      if (data.examsByKind) {
        return flattenPrescribedExams(data.examsByKind as Record<ExamKindSlug, string[]>).length > 0;
      }
      return (data.exams?.length ?? 0) > 0;
    },
    { message: "Au moins un examen est requis." },
  )
  .superRefine(refinePatientAge)
  .superRefine((data, ctx) => {
    const hasOperation = (data.examsByKind?.operation?.length ?? 0) > 0;
    if (!hasOperation || data.operationSurgeonPercent != null) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["operationSurgeonPercent"],
      message: "Indiquez le % du médecin pour cette opération (1 à 99).",
    });
  });

const externalPatientSchema = z
  .object({
    patientId: z.string().optional(),
    firstName: trimmedString(2).optional(),
    lastName: trimmedString(2).optional(),
    phone: z.preprocess((value) => (typeof value === "string" ? value.trim() : value), z.string().optional()),
    gender: z.preprocess((value) => (typeof value === "string" ? value.trim() : value), z.string().optional()),
    service: z.string().max(120).optional(),
    /** Médecin / prescripteur optionnel pour le patient externe */
    doctorId: z.string().optional(),
    prescriberDoctorId: z.string().optional(),
    ...patientAgeShape,
  })
  .refine((data) => data.patientId || (data.firstName && data.lastName), {
    message: "Patient requis",
  })
  .superRefine(refinePatientAge);

/** Jour local AAAA-MM-JJ → Date (début de journée, + `dayOffset` jours). */
function localDayStart(value: unknown, dayOffset = 0): Date | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split("-").map(Number);
  const date = new Date(y, m - 1, d + dayOffset);
  return Number.isNaN(date.getTime()) ? null : date;
}

router.get("/external-queue", requireModule("reception"), async (req, res) => {
  // Filtre facultatif par date d'enregistrement (?from=AAAA-MM-JJ&to=AAAA-MM-JJ).
  const from = localDayStart(req.query.from);
  const toExclusive = localDayStart(req.query.to, 1);
  const hasPeriod = !!(from || toExclusive);
  const consultations = await prisma.consultation.findMany({
    where: {
      ...(hasPeriod
        ? {
            createdAt: {
              ...(from ? { gte: from } : {}),
              ...(toExclusive ? { lt: toExclusive } : {}),
            },
          }
        : {}),
      visit: {
        notes: { contains: EXTERNAL_PATIENT_VISIT_NOTE },
        status: { not: VisitStatus.CANCELLED },
        patient: { category: PatientCategory.STANDARD },
        ...receptionistOwnVisitsWhere(req.user!),
      },
    },
    include: {
      doctor: { select: { id: true, firstName: true, lastName: true } },
      visit: {
        include: {
          patient: true,
          assignedDoctor: { select: { id: true, firstName: true, lastName: true } },
          surgeryCase: { select: { surgeonPercent: true } },
          invoices: {
            where: { type: InvoiceType.LAB_EXAM, status: { not: InvoiceStatus.CANCELLED } },
            orderBy: { createdAt: "asc" },
          },
        },
      },
    },
    orderBy: { updatedAt: "desc" },
    take: hasPeriod ? 2000 : 100,
  });

  const rows = consultations
    .filter((row) => !isOperationOnlyPrescription(row.clinicalNotes))
    .map((row) => {
      const hasExams = hasExamsPrescribed(row.clinicalNotes);
      const invoices = row.visit.invoices;
      const invoicedNetFcfa = invoices.reduce((sum, invoice) => sum + invoice.amountFcfa, 0);
      const catalogGrossFcfa = hasExams ? computeLabExamsGrossFcfa(row.clinicalNotes) : 0;
      const reductionFcfa = row.labExamReductionFcfa ?? 0;
      // Examens ajoutés après la facture (ex. par le médecin) : encore à encaisser, comptés dans le total.
      const unpaidKinds = invoices.length ? getUnpaidPrescribedExamKinds(row.clinicalNotes) : [];
      const remainingFcfa = buildExamSheetsByKind(row.clinicalNotes)
        .filter((sheet) => unpaidKinds.includes(sheet.kind))
        .reduce((sum, sheet) => {
          const invoicedForKind = invoices
            .filter((invoice) => invoice.billingExamKind === sheet.kind)
            .reduce((total, invoice) => total + invoice.amountFcfa, 0);
          return sum + Math.max(0, sheet.grossFcfa - invoicedForKind);
        }, 0);
      return {
        id: row.id,
        visitId: row.visitId,
        patientId: row.visit.patientId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        labSentToLabAt: row.labSentToLabAt,
        patient: row.visit.patient,
        service: extractExternalPatientService(row.visit.notes),
        clinicalNotes: row.clinicalNotes,
        hasExams,
        examsSummary: hasExams
          ? summarizePrescribedExamFieldNames(buildLabExamLines(row.clinicalNotes).map((l) => l.label))
          : "Examens en attente",
        // Déjà facturé : montants réels des factures (labo + écho…), pas le catalogue du jour.
        grossFcfa: invoices.length ? invoicedNetFcfa + remainingFcfa + reductionFcfa : catalogGrossFcfa,
        netFcfa: invoices.length
          ? invoicedNetFcfa + remainingFcfa
          : hasExams
            ? Math.max(0, catalogGrossFcfa - reductionFcfa)
            : 0,
        remainingFcfa,
        invoiced: invoices.length > 0,
        invoiceNumber: invoices.map((invoice) => invoice.invoiceNumber).join(" + ") || null,
        doctorId: row.doctor?.id ?? row.visit.assignedDoctor?.id ?? null,
        doctor: row.doctor ?? row.visit.assignedDoctor ?? null,
        operationSurgeonPercent: row.visit.surgeryCase?.surgeonPercent ?? null,
      };
    });

  return res.json(rows);
});

/** Une visite pour le modal « Modifier le dossier » (médecin). */
router.get("/:id", requireModule("consultation"), async (req, res) => {
  const visitId = String(req.params.id ?? "").trim();
  if (!visitId) return res.status(400).json({ error: "Visite introuvable" });

  const visit = await prisma.visit.findUnique({
    where: { id: visitId },
    include: visitInclude,
  });
  if (!visit) return res.status(404).json({ error: "Visite introuvable" });

  const user = req.user!;
  if (user.role === UserRole.MEDECIN) {
    const queueCtx = await resolveDoctorQueueContext(user.id);
    if (!visitBelongsToDoctor(visit, user.id, queueCtx.clinicServiceIds)) {
      return res.status(403).json({ error: "Ce dossier n'est pas lié à votre compte." });
    }
  }

  return res.json(mapVisitWithBilling(visit));
});

router.delete(
  "/external-queue/:consultationId",
  requireModule("reception"),
  requireAdmin,
  async (req, res) => {
    const consultationId = String(req.params.consultationId ?? "").trim();
    if (!consultationId) {
      return res.status(400).json({ error: "Consultation introuvable" });
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const consultation = await tx.consultation.findUnique({
          where: { id: consultationId },
          include: {
            visit: {
              select: {
                notes: true,
                invoices: {
                  where: { type: InvoiceType.LAB_EXAM },
                  select: {
                    id: true,
                    type: true,
                    amountFcfa: true,
                    paidAmountFcfa: true,
                    billingExamKind: true,
                    surgeryCaseId: true,
                    hospitalizationId: true,
                    createdAt: true,
                  },
                },
              },
            },
          },
        });
        if (!consultation?.visit) {
          throw new ReclamationRefundError("NOT_FOUND", "Consultation introuvable");
        }
        if (!consultation.visit.notes?.includes(EXTERNAL_PATIENT_VISIT_NOTE)) {
          throw new ReclamationRefundError("NOT_FOUND", "Dossier patient externe introuvable");
        }
        return voidAllPaidLabExams({ tx, consultation });
      });
      return res.json({
        ok: true,
        totalRefundedFcfa: result.totalRefundedFcfa,
      });
    } catch (error) {
      if (error instanceof ReclamationRefundError) {
        const status =
          error.code === "NOT_FOUND"
            ? 404
            : error.code === "LAB_RESULTS_LOCKED" || error.code === "SURGERY_LOCKED"
              ? 409
              : 400;
        return res.status(status).json({ error: error.message, code: error.code });
      }
      return res.status(400).json({ error: "Impossible de supprimer le dossier externe." });
    }
  },
);

const externalQueueUpdateSchema = z
  .object({
    firstName: trimmedString(2),
    lastName: trimmedString(2),
    phone: z.preprocess((value) => (typeof value === "string" ? value.trim() : value), z.string().optional()),
    gender: z.preprocess((value) => (typeof value === "string" ? value.trim() : value), z.string().optional()),
    service: z.string().max(120).optional(),
    doctorId: z.string().optional(),
    prescriberDoctorId: z.string().optional(),
    examsByKind: examsByKindSchema.optional(),
    reductionFcfa: z.coerce.number().int().min(0).default(0),
    operationAmountFcfa: z.number().int().min(0).optional(),
    operationSurgeonPercent: z.number().int().min(1).max(99).optional(),
    operationAssistant: operationAssistantSchema,
    operationServiceId: z.string().min(1).optional(),
    ...patientAgeShape,
  })
  .superRefine(refinePatientAge);

async function assertRegisteredOperationAssistant(
  tx: Prisma.TransactionClient,
  input: { userId?: string | null; name?: string | null },
) {
  const userId = input.userId?.trim() || "";
  if (userId) {
    const linked = await tx.user.findUnique({
      where: { id: userId },
      select: {
        active: true,
        employee: { select: { jobTitle: true, specialty: true, active: true } },
      },
    });
    if (
      !linked?.active ||
      !linked.employee?.active ||
      !isOperationAssistantStaff(linked.employee)
    ) {
      throw new Error("ASSISTANT_NOT_ALLOWED");
    }
    return;
  }

  const name = input.name?.trim().toLowerCase() ?? "";
  if (name.length < 2) throw new Error("ASSISTANT_NOT_ALLOWED");
  const employees = await tx.employee.findMany({
    where: { active: true },
    select: { firstName: true, lastName: true, jobTitle: true, specialty: true },
  });
  const known = employees.some((employee) => {
    if (!isOperationAssistantStaff(employee)) return false;
    const full = `${employee.firstName} ${employee.lastName}`.trim().toLowerCase();
    return full === name;
  });
  if (!known) throw new Error("ASSISTANT_NOT_ALLOWED");
}

type ReceptionOperationAssistant = {
  anesthesiologistId?: string | null;
  anesthesiologistName?: string | null;
  anesthesiologistPercent?: number;
};

/** Enregistre le service choisi tel quel : Gynécologie reste Gynécologie, sans prendre un autre service. */
async function bindRecordedClinicService(
  tx: Prisma.TransactionClient,
  patientId: string,
  visitId: string,
  serviceName: string | null,
) {
  const typed = serviceName?.trim() || "";
  if (!typed) return;
  const service = await resolveActiveClinicServiceByName(tx, typed);
  const canonical = service?.name ?? typed;
  await tx.patient.update({
    where: { id: patientId },
    data: { service: canonical },
  });
  await tx.visit.update({
    where: { id: visitId },
    data: {
      ...(service ? { assignedClinicServiceId: service.id } : {}),
      notes: buildExternalPatientVisitNote(canonical),
    },
  });
}

/** Crée ou met à jour le dossier d’opération avec le médecin et le % assistant. */
async function syncReceptionOperationCase(
  tx: Prisma.TransactionClient,
  params: {
    visitId: string;
    consultationId: string;
    operationLabel: string;
    assignedDoctorId: string;
    totalCostFcfa: number;
    operationAssistant?: ReceptionOperationAssistant | null;
    surgeonPercent?: number | null;
    clinicServiceId?: string | null;
  },
): Promise<string> {
  const doctorServices = await resolveDoctorClinicServices(params.assignedDoctorId);
  const serviceIds = doctorServices?.ids ?? [];
  const requestedServiceId = params.clinicServiceId?.trim() || "";
  const surgeonUserForCreate = await tx.user.findUnique({
    where: { id: params.assignedDoctorId },
    select: { employee: { select: { surgeryQuotaPercent: true } } },
  });
  const requestedPercent =
    params.surgeonPercent != null && params.surgeonPercent > 0
      ? Math.min(99, Math.round(params.surgeonPercent))
      : null;
  const createPercent =
    requestedPercent ??
    (surgeonUserForCreate?.employee?.surgeryQuotaPercent != null &&
    surgeonUserForCreate.employee.surgeryQuotaPercent > 0
      ? surgeonUserForCreate.employee.surgeryQuotaPercent
      : 70);
  let intervention = requestedServiceId
    ? await rememberManualServiceOperation(tx, {
        label: params.operationLabel,
        clinicServiceId: requestedServiceId,
        amountFcfa: params.totalCostFcfa,
        surgeonPercent: createPercent,
        surgeonId: params.assignedDoctorId,
      })
    : null;
  if (!intervention && !requestedServiceId) {
    intervention = await tx.interventionType.findFirst({
      where: {
        label: params.operationLabel,
        active: true,
        ...(serviceIds.length
          ? interventionVisibleForServicesWhere(serviceIds, {
              doctorUserId: params.assignedDoctorId,
            })
          : { id: { in: [] } }),
      },
    });
  }
  if (!intervention && requestedServiceId) {
    intervention = await tx.interventionType.findFirst({
      where: {
        label: params.operationLabel,
        active: true,
        clinicServiceId: requestedServiceId,
      },
    });
  }
  if (!intervention) {
    if (params.totalCostFcfa <= 0) {
      throw new Error("OPERATION_AMOUNT_REQUIRED");
    }
    const requestedServiceId = params.clinicServiceId?.trim() || "";
    const clinicService = requestedServiceId
      ? await tx.clinicService.findFirst({
          where: { id: requestedServiceId, active: true },
          select: { id: true },
        })
      : await tx.clinicService.findFirst({
          where: { name: params.operationLabel, active: true },
          select: { id: true },
        });
    if (!clinicService) {
      throw new Error("OPERATION_SERVICE_NOT_FOUND");
    }
    intervention = await tx.interventionType.create({
      data: {
        code: manualOperationCode(params.operationLabel),
        label: params.operationLabel,
        category: InterventionCategory.MOYENNE_B,
        totalCostFcfa: params.totalCostFcfa,
        surgeonPercent: createPercent,
        anesthesiologistPercent: 0,
        clinicServiceId: clinicService.id,
        surgeonId: params.assignedDoctorId,
        active: true,
      },
    });
  }

  // Ophtalmologie : jamais l'anesthésiste du catalogue par défaut.
  if (await stripOphthalmologyCatalogAnesthetist(tx, intervention.id)) {
    intervention = await tx.interventionType.findUniqueOrThrow({ where: { id: intervention.id } });
  }

  const surgeonUser = await tx.user.findUnique({
    where: { id: params.assignedDoctorId },
    select: { employee: { select: { surgeryQuotaPercent: true } } },
  });
  const quota = surgeonUser?.employee?.surgeryQuotaPercent;
  const requested = params.surgeonPercent;
  const surgeonPercent =
    requested != null && requested > 0
      ? Math.min(99, Math.round(requested))
      : quota != null && quota > 0
        ? quota
        : intervention.surgeonPercent;

  // Accouchement : jamais d'anesthésiste, même si la fiche du catalogue en porte un.
  const assistant = isAnesthetistExemptOperation(intervention.label)
    ? { anesthesiologistPercent: 0 }
    : params.operationAssistant;
  let assistantPercent = Math.min(
    99,
    Math.max(
      0,
      Math.round(
        assistant?.anesthesiologistPercent ??
          intervention.anesthesiologistPercent ??
          0,
      ),
    ),
  );
  if (surgeonPercent + assistantPercent > 100) {
    assistantPercent = Math.max(0, 100 - surgeonPercent);
  }
  const assistantId =
    assistant?.anesthesiologistId?.trim() ||
    (assistant ? null : intervention.anesthesiologistId);
  const assistantName =
    assistant?.anesthesiologistName?.trim() ||
    (assistant ? null : intervention.anesthesiologistName);
  if (assistantId || (assistantName && assistantPercent > 0)) {
    await assertRegisteredOperationAssistant(tx, {
      userId: assistantId,
      name: assistantName,
    });
  }

  if (assistant && assistantPercent > 0) {
    intervention = await tx.interventionType.update({
      where: { id: intervention.id },
      data: {
        anesthesiologistPercent: assistantPercent,
        anesthesiologistId: assistantPercent > 0 ? assistantId : null,
        anesthesiologistName:
          assistantPercent > 0 && !assistantId ? assistantName : null,
      },
    });
  }

  const shares = computeInterventionCostShares(
    params.totalCostFcfa,
    surgeonPercent,
    assistantPercent,
  );

  const surgery = await tx.surgeryCase.upsert({
    where: { visitId: params.visitId },
    update: {
      interventionTypeId: intervention.id,
      surgeonId: params.assignedDoctorId,
      totalCostFcfa: shares.totalCostFcfa,
      surgeonShareFcfa: shares.surgeonShareFcfa,
      surgeonPercent,
      anesthesiologistId: assistantPercent > 0 ? assistantId : null,
      anesthesiologistPercent: assistantPercent,
      clinicShareFcfa: shares.clinicShareFcfa,
      status: SurgeryStatus.NOTIFIED,
    },
    create: {
      visitId: params.visitId,
      interventionTypeId: intervention.id,
      surgeonId: params.assignedDoctorId,
      totalCostFcfa: shares.totalCostFcfa,
      surgeonShareFcfa: shares.surgeonShareFcfa,
      surgeonPercent,
      anesthesiologistId: assistantPercent > 0 ? assistantId : null,
      anesthesiologistPercent: assistantPercent,
      clinicShareFcfa: shares.clinicShareFcfa,
      status: SurgeryStatus.NOTIFIED,
    },
  });
  await tx.consultation.update({
    where: { id: params.consultationId },
    data: { needsSurgery: true },
  });
  return surgery.id;
}

function catalogGrossWithOperationAmount(
  examsByKind: Record<ExamKindSlug, string[]>,
  operationAmountFcfa?: number | null,
) {
  const labels = flattenPrescribedExams(examsByKind);
  const catalogGross = computeGrossFcfaFromExamLabels(labels);
  const operationLabels = examsByKind.operation ?? [];
  if (!operationLabels.length || operationAmountFcfa == null) return catalogGross;
  const catalogOps = computeGrossFcfaFromExamLabels(operationLabels);
  return Math.max(0, catalogGross - catalogOps) + operationAmountFcfa * operationLabels.length;
}

router.patch(
  "/external-queue/:consultationId",
  requireModule("reception"),
  async (req, res) => {
    const consultationId = String(req.params.consultationId ?? "").trim();
    if (!consultationId) {
      return res.status(400).json({ error: "Consultation introuvable" });
    }

    let body: z.infer<typeof externalQueueUpdateSchema>;
    try {
      body = externalQueueUpdateSchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const first = error.issues[0];
        return res.status(400).json({
          error: first?.message
            ? `Données invalides : ${first.path.join(".") || "formulaire"} — ${first.message}`
            : "Données invalides",
        });
      }
      return res.status(400).json({ error: "Données invalides" });
    }

    const user = req.user!;
    await refreshExamPriceCache();
    const requestedDoctorId = body.doctorId?.trim() || body.prescriberDoctorId?.trim() || "";
    const examsByKind = body.examsByKind;
    const examLabels = examsByKind ? flattenPrescribedExams(examsByKind) : [];
    const wantsExamUpdate = examLabels.length > 0;

    try {
      const existing = await prisma.consultation.findFirst({
        where: {
          id: consultationId,
          visit: {
            notes: { contains: EXTERNAL_PATIENT_VISIT_NOTE },
            status: { not: VisitStatus.CANCELLED },
            ...receptionistOwnVisitsWhere(user),
          },
        },
        include: {
          visit: {
            include: {
              patient: true,
              invoices: {
                where: { type: InvoiceType.LAB_EXAM },
                select: {
                  id: true,
                  type: true,
                  amountFcfa: true,
                  paidAmountFcfa: true,
                  billingExamKind: true,
                  surgeryCaseId: true,
                  hospitalizationId: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      });
      if (!existing?.visit) {
        return res.status(404).json({ error: "Dossier patient externe introuvable" });
      }
      if (!receptionistOwnsPatient(user, existing.visit.patient)) {
        return res.status(404).json({ error: "Dossier patient externe introuvable" });
      }

      const notesLocked = hasLabResults(existing.clinicalNotes);
      if (wantsExamUpdate && notesLocked) {
        return res.status(409).json({
          error:
            "Impossible de modifier les examens : des résultats laboratoire sont déjà validés. Seule l’identité peut être mise à jour.",
          code: "LAB_RESULTS_LOCKED",
        });
      }

      let assignedDoctorId: string | null = null;
      if (requestedDoctorId) {
        const doctor = await prisma.user.findFirst({
          where: selectableDoctorByIdWhere(requestedDoctorId),
        });
        if (!doctor) return res.status(400).json({ error: "Médecin invalide" });
        assignedDoctorId = doctor.id;
      }
      if ((examsByKind?.operation?.filter(Boolean).length ?? 0) > 0 && !assignedDoctorId) {
        return res.status(400).json({ error: "Le médecin est obligatoire pour une opération." });
      }
      if (
        (examsByKind?.operation?.filter(Boolean).length ?? 0) > 0 &&
        (body.operationAmountFcfa == null || body.operationAmountFcfa <= 0)
      ) {
        return res.status(400).json({ error: "Indiquez le prix de l’opération." });
      }
      let operationSurgeonPercent = body.operationSurgeonPercent ?? null;
      if ((examsByKind?.operation?.filter(Boolean).length ?? 0) > 0 && operationSurgeonPercent == null) {
        const storedCase = await prisma.surgeryCase.findUnique({
          where: { visitId: existing.visitId },
          select: { surgeonPercent: true },
        });
        operationSurgeonPercent =
          storedCase?.surgeonPercent != null && storedCase.surgeonPercent > 0
            ? storedCase.surgeonPercent
            : null;
      }
      if ((examsByKind?.operation?.filter(Boolean).length ?? 0) > 0 && operationSurgeonPercent == null) {
        return res.status(400).json({
          error: "Indiquez le % du médecin pour cette opération (1 à 99).",
        });
      }

      let catalogGrossFcfa = 0;
      let examReduction = 0;
      let netFcfa = 0;
      let grossFcfa = 0;
      let clinicalNotes = "";
      if (wantsExamUpdate && examsByKind) {
        catalogGrossFcfa = catalogGrossWithOperationAmount(
          examsByKind as Record<ExamKindSlug, string[]>,
          body.operationAmountFcfa,
        );
        if (catalogGrossFcfa <= 0) {
          return res.status(400).json({ error: "Aucun examen facturable. Vérifiez le montant." });
        }
        if (body.reductionFcfa > catalogGrossFcfa) {
          return res.status(400).json({
            error: "La réduction ne peut pas dépasser le montant total.",
          });
        }
        examReduction = body.reductionFcfa;
        const role = user.role as AppUserRole;
        if (
          examReduction > (existing.labExamReductionFcfa ?? 0) &&
          !canReduceExamPrices(role)
        ) {
          return res.status(403).json({
            error: "Vous n'êtes pas autorisé à réduire le prix des examens.",
          });
        }
        if (
          isReceptionExamReductionCapped(role) &&
          examReduction > (existing.labExamReductionFcfa ?? 0) &&
          !isAllowedReceptionReduction(catalogGrossFcfa, examReduction)
        ) {
          return res.status(400).json({
            error: "Les réceptionnistes ne peuvent appliquer qu'une réduction de 10 %, 15 % ou 20 %.",
          });
        }
        netFcfa = Math.max(0, catalogGrossFcfa - examReduction);
        if (netFcfa <= 0) {
          return res.status(400).json({ error: "Le montant à facturer doit être supérieur à 0." });
        }
        grossFcfa = catalogGrossFcfa;
        // Garder les saisies labo en cours et les commentaires ; les marqueurs payés sont recalculés plus bas.
        clinicalNotes = buildPrescribedExamsNotesByKind(
          examsByKind,
          clearExamBillingMarkers(existing.clinicalNotes),
          undefined,
          parsePrescribedExamCommentsByKind(existing.clinicalNotes),
        );
      }

      const service = body.service?.trim() || null;

      const result = await prisma.$transaction(async (tx) => {
        await tx.patient.update({
          where: { id: existing.visit.patientId },
          data: {
            firstName: body.firstName,
            lastName: body.lastName,
            age: body.age,
            ageUnit: body.ageUnit,
            phone: body.phone,
            gender: body.gender,
          },
        });

        if (!wantsExamUpdate) {
          if (assignedDoctorId) {
            await tx.visit.update({
              where: { id: existing.visitId },
              data: { assignedDoctorId },
            });
            await tx.consultation.update({
              where: { id: existing.id },
              data: { doctorId: assignedDoctorId },
            });
          }
          const visit = await tx.visit.findUnique({
            where: { id: existing.visitId },
            include: { patient: true },
          });
          return { visit, consultation: existing, invoice: null as { invoiceNumber: string } | null, grossFcfa: 0, netFcfa: 0 };
        }

        const originalNotes = existing.clinicalNotes ?? "";
        const originalPaid = parsePaidExamKindsByKind(originalNotes);
        const originalPrescribed = parsePrescribedExamsByKind(originalNotes);
        const nextPrescribed = parsePrescribedExamsByKind(clinicalNotes);
        const alreadyBilled =
          hasExamsPrescribed(originalNotes) || existing.visit.invoices.length > 0;
        const anythingPaid =
          existing.visit.invoices.some((invoice) => invoice.paidAmountFcfa > 0) ||
          EXAM_KIND_ORDER.some((kind) => Boolean(originalPaid[kind]));
        /** Dossier enregistré sans encaisser (paiement différé) : la modification reste à encaisser en caisse. */
        const deferredUnpaid = hasExamsPrescribed(originalNotes) && !anythingPaid;

        if (alreadyBilled) {
          const priceByKey = new Map<string, number>();
          for (const sheet of buildExamSheetsByKind(originalNotes, { billableOnly: false })) {
            for (const line of sheet.lines) {
              priceByKey.set(`${sheet.kind}::${line.label.trim()}`, line.unitPriceFcfa);
            }
          }
          const removed: { examKind: ExamKindSlug; examLabel: string; unitPriceFcfa: number }[] = [];
          for (const kind of EXAM_KIND_ORDER) {
            if (!isExamKindPaid(originalNotes, kind)) continue;
            const kept = new Set((nextPrescribed[kind] ?? []).map((label) => label.trim()));
            for (const label of originalPrescribed[kind] ?? []) {
              const trimmed = label.trim();
              if (!trimmed || kept.has(trimmed)) continue;
              const unitPriceFcfa = priceByKey.get(`${kind}::${trimmed}`) ?? 0;
              if (unitPriceFcfa <= 0) continue;
              removed.push({ examKind: kind, examLabel: trimmed, unitPriceFcfa });
            }
          }
          if (removed.length) {
            await applyExamReclamationRefund({
              tx,
              consultation: {
                id: existing.id,
                visitId: existing.visitId,
                clinicalNotes: originalNotes,
                labSentToLabAt: existing.labSentToLabAt,
                visit: { invoices: existing.visit.invoices },
              },
              examLines: removed,
            });
          }
        }

        await tx.visit.update({
          where: { id: existing.visitId },
          data: {
            ...(service ? { notes: buildExternalPatientVisitNote(service) } : {}),
            assignedDoctorId: assignedDoctorId,
          },
        });
        if (service) {
          await bindRecordedClinicService(tx, existing.visit.patientId, existing.visitId, service);
        }

        let consultation = await tx.consultation.update({
          where: { id: existing.id },
          data: {
            clinicalNotes,
            labExamReductionFcfa: examReduction,
            doctorId: assignedDoctorId,
          },
        });

        const operationLabel = examsByKind?.operation?.find(Boolean);
        let surgeryCaseId: string | null = null;
        if (operationLabel && assignedDoctorId) {
          const operationLabels = examsByKind?.operation ?? [];
          const operationOnly =
            examLabels.length > 0 && operationLabels.length === examLabels.length;
          const catalogIntervention = await tx.interventionType.findFirst({
            where: {
              label: operationLabel,
              active: true,
              ...(body.operationServiceId ? { clinicServiceId: body.operationServiceId } : {}),
            },
            select: { totalCostFcfa: true },
          });
          const totalCostFcfa =
            body.operationAmountFcfa != null
              ? body.operationAmountFcfa
              : operationOnly
                ? netFcfa
                : (catalogIntervention?.totalCostFcfa ?? netFcfa);
          surgeryCaseId = await syncReceptionOperationCase(tx, {
            visitId: existing.visitId,
            consultationId: consultation.id,
            operationLabel,
            assignedDoctorId,
            totalCostFcfa,
            operationAssistant: body.operationAssistant,
            surgeonPercent: operationSurgeonPercent,
            clinicServiceId: body.operationServiceId,
          });
        }

        const addedByKind = {} as Record<ExamKindSlug, string[]>;
        for (const kind of EXAM_KIND_ORDER) {
          const previous = new Set((originalPrescribed[kind] ?? []).map((label) => label.trim()));
          addedByKind[kind] = (nextPrescribed[kind] ?? [])
            .map((label) => label.trim())
            .filter((label) => label.length > 0 && !previous.has(label));
        }
        const addedLabels = EXAM_KIND_ORDER.flatMap((kind) => addedByKind[kind] ?? []);
        const chargeNotes = alreadyBilled
          ? buildPrescribedExamsNotesByKind(addedByKind)
          : clinicalNotes;
        const payment =
          !deferredUnpaid && (!alreadyBilled || addedLabels.length > 0)
            ? await collectExternalLabOrderPayment(tx, {
                visitId: existing.visitId,
                patientId: existing.visit.patientId,
                recordedById: user.id,
                clinicalNotes: chargeNotes,
                examReduction: alreadyBilled ? 0 : examReduction,
                surgeryCaseId,
                operationAmountFcfa: body.operationAmountFcfa,
              })
            : null;
        const paidAt = new Date();
        let finalNotes = clinicalNotes;
        const keptPaidKinds = new Set<ExamKindSlug>();
        for (const kind of EXAM_KIND_ORDER) {
          if ((nextPrescribed[kind] ?? []).filter((label) => label.trim()).length === 0) continue;
          const keptOriginal = (originalPrescribed[kind] ?? []).some((label) =>
            (nextPrescribed[kind] ?? []).some((next) => next.trim() === label.trim()),
          );
          if (alreadyBilled && keptOriginal && originalPaid[kind]) {
            finalNotes = appendPaidExamKindMarker(finalNotes, kind, originalPaid[kind]);
            keptPaidKinds.add(kind);
          }
        }
        // Examens remplacés puis encaissés : le type redevient payé (sinon la caisse le réclame une 2e fois).
        for (const kind of payment?.paidKinds ?? []) {
          if (keptPaidKinds.has(kind)) continue;
          finalNotes = appendPaidExamKindMarker(finalNotes, kind, paidAt);
        }
        if (finalNotes !== clinicalNotes || payment?.sendToLab) {
          consultation = await tx.consultation.update({
            where: { id: consultation.id },
            data: {
              clinicalNotes: finalNotes,
              ...(payment?.sendToLab
                ? { labSentToLabAt: paidAt, labApprovedById: user.id }
                : {}),
            },
          });
        }

        const visit = await tx.visit.findUnique({
          where: { id: existing.visitId },
          include: { patient: true },
        });
        return { visit, consultation, invoice: payment?.invoice ?? null, grossFcfa, netFcfa };
      });

      return res.json(result);
    } catch (error) {
      if (error instanceof ReclamationRefundError) {
        const status =
          error.code === "NOT_FOUND"
            ? 404
            : error.code === "LAB_RESULTS_LOCKED" || error.code === "SURGERY_LOCKED"
              ? 409
              : 400;
        return res.status(status).json({ error: error.message, code: error.code });
      }
      if (error instanceof Error && error.message === "PATIENT_NOT_FOUND") {
        return res.status(404).json({ error: "Patient introuvable" });
      }
      if (error instanceof Error && error.message === "OPERATION_TYPE_NOT_FOUND") {
        return res.status(400).json({ error: "Type d’opération introuvable." });
      }
      if (error instanceof Error && error.message === "OPERATION_SERVICE_NOT_FOUND") {
        return res.status(400).json({ error: "Service de l’opération introuvable." });
      }
      if (error instanceof Error && error.message === "OPERATION_AMOUNT_REQUIRED") {
        return res.status(400).json({ error: "Indiquez le prix de l’opération." });
      }
      if (error instanceof Error && error.message === "ASSISTANT_NOT_ALLOWED") {
        return res.status(400).json({
          error: "L’anesthésiste doit être un médecin ou un employé enregistré comme anesthésiste.",
        });
      }
      console.error("[visits] patch external-queue:", error);
      return res.status(500).json({
        error:
          error instanceof Error
            ? `Impossible de modifier le dossier externe : ${error.message}`
            : "Impossible de modifier le dossier externe.",
      });
    }
  },
);

router.post("/external-patient", requireModule("reception"), async (req, res) => {
  try {
    const body = externalPatientSchema.parse(req.body);
    const service = body.service?.trim() || null;
    const requestedDoctorId = body.doctorId?.trim() || body.prescriberDoctorId?.trim() || null;

    let assignedDoctorId: string | null = null;
    if (requestedDoctorId) {
      const doctor = await prisma.user.findFirst({
        where: selectableDoctorByIdWhere(requestedDoctorId),
      });
      if (!doctor) return res.status(400).json({ error: "Médecin invalide" });
      assignedDoctorId = doctor.id;
    }

    let resolvedPatientId = body.patientId;

    if (!resolvedPatientId) {
      const duplicate = await findPatientForDossierFusion({
        firstName: body.firstName!,
        lastName: body.lastName!,
        phone: body.phone,
        gender: body.gender,
      });
      if (duplicate && receptionistOwnsPatient(req.user!, duplicate)) {
        resolvedPatientId = duplicate.id;
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      let patientId = resolvedPatientId;

      if (!patientId) {
        const patient = await tx.patient.create({
          data: {
            code: await generatePatientCode(tx),
            firstName: body.firstName!,
            lastName: body.lastName!,
            phone: body.phone,
            gender: body.gender,
            age: body.age,
            ageUnit: body.ageUnit,
            category: PatientCategory.STANDARD,
            createdById: req.user!.id,
          },
        });
        patientId = patient.id;
      } else {
        const patient = await tx.patient.findUnique({ where: { id: patientId } });
        if (!patient) throw new Error("PATIENT_NOT_FOUND");
        if (!receptionistOwnsPatient(req.user!, patient)) throw new Error("PATIENT_NOT_FOUND");
        if (!isComptabiliteBillablePatient(patient.category)) {
          throw new Error("PATIENT_NOT_BILLABLE");
        }
      }

      const pendingVisit = await tx.visit.findFirst({
        where: {
          patientId,
          notes: { contains: EXTERNAL_PATIENT_VISIT_NOTE },
          status: { notIn: [VisitStatus.COMPLETED, VisitStatus.CANCELLED] },
          consultation: {
            OR: [
              { clinicalNotes: null },
              { clinicalNotes: EXTERNAL_EXAMS_PENDING_NOTE },
              { NOT: { clinicalNotes: { contains: EXAMS_PRESCRIBED_PREFIX } } },
            ],
          },
        },
        include: { patient: true, consultation: true },
      });

      if (pendingVisit) {
        return { visit: pendingVisit, consultation: pendingVisit.consultation, alreadyRegistered: true };
      }

      const blockingVisit = await tx.visit.findFirst({
        where: {
          patientId,
          status: { notIn: [VisitStatus.COMPLETED, VisitStatus.CANCELLED] },
          NOT: { notes: { contains: EXTERNAL_PATIENT_VISIT_NOTE } },
        },
      });
      if (blockingVisit) throw new Error("ACTIVE_VISIT_EXISTS");

      const visit = await tx.visit.create({
        data: {
          patientId,
          status: VisitStatus.IN_TREATMENT,
          notes: buildExternalPatientVisitNote(service),
          assignedDoctorId: assignedDoctorId ?? undefined,
          createdById: req.user!.id,
        },
        include: { patient: true },
      });

      const consultation = await tx.consultation.create({
        data: {
          visitId: visit.id,
          clinicalNotes: EXTERNAL_EXAMS_PENDING_NOTE,
          doctorId: assignedDoctorId ?? undefined,
        },
      });

      if (service) await bindRecordedClinicService(tx, patientId, visit.id, service);

      return { visit, consultation, alreadyRegistered: false };
    });

    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: "Données invalides" });
    if (error instanceof Error) {
      if (error.message === "PATIENT_NOT_FOUND") {
        return res.status(404).json({ error: "Patient introuvable" });
      }
      if (error.message === "ACTIVE_VISIT_EXISTS") {
        return res.status(409).json({
          error: "Ce patient a déjà une visite en cours dans le parcours clinique.",
        });
      }
      if (error.message === "PATIENT_NOT_BILLABLE") {
        return res.status(400).json({
          error: "Ce patient associé doit être enregistré via le parcours adapté.",
        });
      }
    }
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

router.post("/external-lab-order", requireModule("reception"), async (req, res) => {
  try {
    const body = externalLabOrderSchema.parse(req.body);
    const user = req.user!;
    await refreshExamPriceCache();
    const service = body.service?.trim() || null;
    const requestedDoctorId = body.doctorId?.trim() || body.prescriberDoctorId?.trim() || null;
    const examLabels = body.examsByKind
      ? flattenPrescribedExams(body.examsByKind as Record<ExamKindSlug, string[]>)
      : body.exams ?? [];
    const catalogGrossFcfa = body.examsByKind
      ? catalogGrossWithOperationAmount(
          body.examsByKind as Record<ExamKindSlug, string[]>,
          body.operationAmountFcfa,
        )
      : computeGrossFcfaFromExamLabels(examLabels);

    if (catalogGrossFcfa <= 0 && body.amountFcfa == null) {
      return res.status(400).json({ error: "Aucun examen facturable." });
    }
    if (body.amountFcfa == null && body.reductionFcfa > catalogGrossFcfa) {
      return res.status(400).json({ error: "La réduction ne peut pas dépasser le montant total." });
    }

    const netFcfa =
      body.amountFcfa != null
        ? body.amountFcfa
        : Math.max(0, catalogGrossFcfa - body.reductionFcfa);
    if (netFcfa <= 0) {
      return res.status(400).json({ error: "Le montant à facturer doit être supérieur à 0." });
    }
    const examReduction =
      body.amountFcfa != null
        ? Math.max(0, catalogGrossFcfa - body.amountFcfa)
        : body.reductionFcfa;
    const role = user.role as AppUserRole;
    if (examReduction > 0 && !canReduceExamPrices(role)) {
      return res.status(403).json({
        error: "Vous n'êtes pas autorisé à réduire le prix des examens.",
      });
    }
    if (
      isReceptionExamReductionCapped(role) &&
      examReduction > 0 &&
      !isAllowedReceptionReduction(catalogGrossFcfa, examReduction)
    ) {
      return res.status(400).json({
        error: "Les réceptionnistes ne peuvent appliquer qu'une réduction de 10 %, 15 % ou 20 %.",
      });
    }
    const grossFcfa = Math.max(catalogGrossFcfa, netFcfa);

    let assignedDoctorId: string | null = null;
    let assignedDoctor: { firstName: string; lastName: string } | null = null;
    if (requestedDoctorId) {
      const doctor = await prisma.user.findFirst({
        where: selectableDoctorByIdWhere(requestedDoctorId),
        select: { id: true, firstName: true, lastName: true },
      });
      if (!doctor) return res.status(400).json({ error: "Médecin invalide" });
      assignedDoctorId = doctor.id;
      assignedDoctor = { firstName: doctor.firstName, lastName: doctor.lastName };
    }
    const postedOperationLabels = (
      body.examsByKind?.operation ??
      []
    ).filter(Boolean);
    if (postedOperationLabels.length > 0 && !assignedDoctorId) {
      return res.status(400).json({ error: "Le médecin est obligatoire pour une opération." });
    }
    if (
      postedOperationLabels.length > 0 &&
      (body.operationAmountFcfa == null || body.operationAmountFcfa <= 0)
    ) {
      return res.status(400).json({ error: "Indiquez le prix de l’opération." });
    }
    if (postedOperationLabels.length > 0) {
      // Service de l'opération : celui choisi, sinon le libellé envoyé.
      const operationService = body.operationServiceId
        ? await prisma.clinicService.findUnique({
            where: { id: body.operationServiceId },
            select: { name: true },
          })
        : null;
      // Opération du catalogue : son service (ex. « Cataracte » → Ophtalmologie).
      const catalogOperation = operationService
        ? null
        : await prisma.interventionType.findFirst({
            where: { label: { equals: postedOperationLabels[0]!, mode: "insensitive" } },
            select: { clinicService: { select: { name: true } } },
          });
      const serviceName =
        operationService?.name ??
        catalogOperation?.clinicService?.name ??
        body.service ??
        postedOperationLabels[0] ??
        null;
      const anesthetistError = operationAnesthetistError(
        serviceName,
        body.operationAssistant,
        postedOperationLabels[0],
      );
      if (anesthetistError) return res.status(400).json({ error: anesthetistError });
    }

    const clinicalNotes = body.examsByKind
      ? buildPrescribedExamsNotesByKind(body.examsByKind)
      : buildPrescribedExamsNotes(examLabels);

    let resolvedLabPatientId = body.patientId;

    if (!resolvedLabPatientId) {
      const duplicate = await findPatientForDossierFusion({
        firstName: body.firstName!,
        lastName: body.lastName!,
        phone: body.phone,
        gender: body.gender,
      });
      if (duplicate && receptionistOwnsPatient(user, duplicate)) {
        resolvedLabPatientId = duplicate.id;
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      let patientId = resolvedLabPatientId;
      const existingLabPatient = patientId
        ? await tx.patient.findUnique({ where: { id: patientId } })
        : null;
      if (patientId && (!existingLabPatient || !receptionistOwnsPatient(user, existingLabPatient))) {
        throw new Error("PATIENT_NOT_FOUND");
      }
      let patientCategory = existingLabPatient?.category;

      if (!patientId) {
        const patient = await tx.patient.create({
          data: {
            code: await generatePatientCode(tx),
            firstName: body.firstName!,
            lastName: body.lastName!,
            phone: body.phone,
            gender: body.gender,
            age: body.age,
            ageUnit: body.ageUnit,
            category: PatientCategory.STANDARD,
            createdById: req.user!.id,
          },
        });
        patientId = patient.id;
        patientCategory = patient.category;
      } else if (!patientCategory) {
        throw new Error("PATIENT_NOT_FOUND");
      } else if (!isComptabiliteBillablePatient(patientCategory)) {
        throw new Error("PATIENT_NOT_BILLABLE");
      }

      const activeVisits = await tx.visit.findMany({
        where: {
          patientId,
          status: { notIn: [VisitStatus.COMPLETED, VisitStatus.CANCELLED] },
        },
        include: { consultation: true, patient: true },
        orderBy: { createdAt: "desc" },
      });

      if (activeVisits.some((visit) => !visit.notes?.includes(EXTERNAL_PATIENT_VISIT_NOTE))) {
        throw new Error("ACTIVE_VISIT_EXISTS");
      }

      const pendingExternal =
        activeVisits.find(
          (visit) =>
            visit.notes?.includes(EXTERNAL_PATIENT_VISIT_NOTE) &&
            visit.consultation &&
            !visit.consultation.clinicalNotes?.includes(EXAMS_PRESCRIBED_PREFIX),
        ) ?? null;

      // Même examens déjà encaissés aujourd'hui : ne pas recréer une deuxième facture.
      const alreadyBilled = pendingExternal
        ? null
        : activeVisits.find((visit) => {
            const notes = visit.consultation?.clinicalNotes ?? "";
            return (
              visit.notes?.includes(EXTERNAL_PATIENT_VISIT_NOTE) &&
              clinicalNotes.trim().length > 0 &&
              notes.includes(clinicalNotes.trim())
            );
          });
      if (alreadyBilled?.consultation) {
        const existingInvoice = await tx.invoice.findFirst({
          where: {
            visitId: alreadyBilled.id,
            type: InvoiceType.LAB_EXAM,
            status: { not: InvoiceStatus.CANCELLED },
            amountFcfa: { gt: 0 },
          },
          orderBy: { createdAt: "desc" },
        });
        if (existingInvoice) {
          return {
            visit: alreadyBilled,
            consultation: alreadyBilled.consultation,
            invoice: existingInvoice,
            doctor: assignedDoctor,
            grossFcfa,
            netFcfa: existingInvoice.amountFcfa,
            deferred: false,
          };
        }
      }

      let visitId: string;
      let consultation;

      if (pendingExternal?.consultation) {
        visitId = pendingExternal.id;
        if (service || assignedDoctorId) {
          await tx.visit.update({
            where: { id: visitId },
            data: {
              ...(service
                ? { notes: buildExternalPatientVisitNote(service) }
                : {}),
              ...(assignedDoctorId ? { assignedDoctorId } : {}),
            },
          });
        }
        consultation = await tx.consultation.update({
          where: { id: pendingExternal.consultation.id },
          data: {
            clinicalNotes: clinicalNotes,
            labExamReductionFcfa: examReduction,
            ...(assignedDoctorId ? { doctorId: assignedDoctorId } : {}),
          },
        });
      } else {
        const newVisit = await tx.visit.create({
          data: {
            patientId,
            status: VisitStatus.IN_TREATMENT,
            notes: buildExternalPatientVisitNote(service),
            assignedDoctorId: assignedDoctorId ?? undefined,
            createdById: req.user!.id,
          },
          include: { patient: true },
        });
        visitId = newVisit.id;

        consultation = await tx.consultation.create({
          data: {
            visitId: newVisit.id,
            clinicalNotes: clinicalNotes,
            labExamReductionFcfa: examReduction,
            doctorId: assignedDoctorId ?? undefined,
          },
        });
      }

      if (service) await bindRecordedClinicService(tx, patientId, visitId, service);

      // Opération prescrite : créer le dossier bloc si un médecin est assigné
      const operationLabel = body.examsByKind?.operation?.find(Boolean);
      let surgeryCaseId: string | null = null;
      if (operationLabel && assignedDoctorId) {
        const operationLabels = body.examsByKind?.operation ?? [];
        const operationOnly =
          examLabels.length > 0 && operationLabels.length === examLabels.length;
        const catalogIntervention = await tx.interventionType.findFirst({
          where: {
            label: operationLabel,
            active: true,
            ...(body.operationServiceId ? { clinicServiceId: body.operationServiceId } : {}),
          },
          select: { totalCostFcfa: true },
        });
        const totalCostFcfa =
          body.operationAmountFcfa != null
            ? body.operationAmountFcfa
            : operationOnly && body.amountFcfa != null
              ? body.amountFcfa
              : (catalogIntervention?.totalCostFcfa ?? netFcfa);
        surgeryCaseId = await syncReceptionOperationCase(tx, {
          visitId,
          consultationId: consultation.id,
          operationLabel,
          assignedDoctorId,
          totalCostFcfa,
          operationAssistant: body.operationAssistant,
          surgeonPercent: body.operationSurgeonPercent,
          clinicServiceId: body.operationServiceId,
        });
      }

      const payment = body.deferCollection
        ? {
            invoice: null as { invoiceNumber: string; amountFcfa: number } | null,
            notes: clinicalNotes,
            sendToLab: false,
          }
        : await collectExternalLabOrderPayment(tx, {
            visitId,
            patientId,
            recordedById: user.id,
            clinicalNotes,
            examReduction,
            surgeryCaseId,
            operationAmountFcfa: body.operationAmountFcfa,
          });
      const paidAt = new Date();
      if (payment.notes !== clinicalNotes || payment.sendToLab) {
        consultation = await tx.consultation.update({
          where: { id: consultation.id },
          data: {
            clinicalNotes: payment.notes,
            ...(payment.sendToLab
              ? { labSentToLabAt: paidAt, labApprovedById: user.id }
              : {}),
          },
        });
      }

      const visit =
        pendingExternal ??
        (await tx.visit.findUnique({
          where: { id: visitId },
          include: { patient: true },
        }));

      return {
        visit,
        consultation,
        invoice: payment.invoice,
        doctor: assignedDoctor,
        grossFcfa,
        netFcfa,
        deferred: Boolean(body.deferCollection),
      };
    });

    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: "Données invalides" });
    if (error instanceof Error) {
      if (error.message === "PATIENT_NOT_FOUND") {
        return res.status(404).json({ error: "Patient introuvable" });
      }
      if (error.message === "ACTIVE_VISIT_EXISTS") {
        return res.status(409).json({
          error: "Ce patient a déjà une visite en cours. Terminez-la ou utilisez un autre dossier.",
        });
      }
      if (error.message === "PATIENT_NOT_BILLABLE") {
        return res.status(400).json({
          error: "Ce patient associé ne peut pas être enregistré comme patient externe.",
        });
      }
      if (error.message === "OPERATION_TYPE_NOT_FOUND") {
        return res.status(400).json({ error: "Type d’opération introuvable." });
      }
      if (error.message === "OPERATION_SERVICE_NOT_FOUND") {
        return res.status(400).json({ error: "Service de l’opération introuvable." });
      }
      if (error.message === "OPERATION_AMOUNT_REQUIRED") {
        return res.status(400).json({ error: "Indiquez le prix de l’opération." });
      }
      if (error.message === "ASSISTANT_NOT_ALLOWED") {
        return res.status(400).json({
          error: "L’anesthésiste doit être un médecin ou un employé enregistré comme anesthésiste.",
        });
      }
    }
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

export default router;
