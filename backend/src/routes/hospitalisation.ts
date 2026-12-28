import { Router } from "express";
import { z } from "zod";
import {
  HospitalizationStatus,
  InvoiceStatus,
  InvoiceType,
  PatientCategory,
  VisitStatus,
  type Prisma,
} from "@prisma/client";
import { prisma } from "../lib/db.js";
import {
  comptabilitePatientWhere,
  isComptabiliteBillablePatient,
  withPatientDiscount,
} from "../lib/patient-billing.js";
import {
  ensureHospitalizationFromReferral,
  hospitalisationPrescriptionLabel,
  isHospitalizationPendingAdmission,
  syncHospitalizationReferralsFromPaymentQueue,
  syncMissingHospitalizationReferrals,
} from "../lib/hospitalization-referral.js";
import { generateInvoiceNumber, generatePatientCode } from "../lib/patient-code.js";
import { immediatePaidInvoiceData } from "../lib/invoice-paid.js";
import { recordInvoiceInstallment } from "../lib/patient-invoice-payments.js";
import {
  assertRoomAvailableForAdmission,
  computeRoomTypeAvailability,
  dailyRateForRoomType,
  enrichRoomsWithStatus,
  ensureDefaultBedsForRoom,
  ensureDefaultBedsForRooms,
  prepareHospitalizationRooms,
} from "../lib/hospitalization-rooms.js";
import { findDuplicateRoomByName } from "../lib/duplicate-detection.js";
import { duplicateErrorResponse } from "../lib/duplicate-error.js";
import { selectableDoctorByIdWhere } from "../lib/doctor-compensation.js";
import { ageUnitSchema, refinePatientAge } from "../lib/patient-age.js";
import { deleteHospitalizationAndRefund } from "../lib/delete-hospitalization.js";
import { releaseSettledHospitalizationsThrottled } from "../lib/hospitalization-auto-release.js";
import { requireAuth, requireModule, requireManageAccess, requireUiAction } from "../middleware/auth.js";
import { canAccessModule, type AppUserRole } from "../lib/roles.js";

const router = Router();
router.use(requireAuth, (req, res, next) => {
  const role = req.user!.role as AppUserRole;
  if (canAccessModule(role, "hospitalisation")) return next();
  const admitFromBloc =
    req.method === "POST" &&
    req.path === "/actions" &&
    req.body?.action === "admit_direct" &&
    canAccessModule(role, "bloc-salles");
  if (admitFromBloc) return next();
  return requireModule("hospitalisation")(req, res, next);
});
const roomsWriteAccess = [requireManageAccess, requireUiAction("hospitalisation.rooms")] as const;

async function paidHospitalizationAmounts(ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await prisma.invoice.groupBy({
    by: ["hospitalizationId"],
    where: {
      hospitalizationId: { in: ids },
      status: { in: [InvoiceStatus.PAID, InvoiceStatus.PARTIALLY_PAID] },
    },
    _sum: { paidAmountFcfa: true },
  });
  return new Map(
    rows
      .filter((row) => row.hospitalizationId)
      .map((row) => [row.hospitalizationId as string, row._sum.paidAmountFcfa ?? 0]),
  );
}

async function sumPaidHospitalizationFcfa(tx: Prisma.TransactionClient, hospitalizationId: string) {
  const paid = await tx.invoice.aggregate({
    where: {
      hospitalizationId,
      status: { in: [InvoiceStatus.PAID, InvoiceStatus.PARTIALLY_PAID] },
    },
    _sum: { paidAmountFcfa: true },
  });
  return paid._sum.paidAmountFcfa ?? 0;
}

async function syncPendingHospitalizationInvoice(
  tx: Prisma.TransactionClient,
  hospitalizationId: string,
  totalDueFcfa: number,
) {
  const pending = await tx.invoice.findFirst({
    where: {
      hospitalizationId,
      status: InvoiceStatus.PENDING,
      type: { in: [InvoiceType.HOSPITALIZATION_FINAL, InvoiceType.HOSPITALIZATION_DEPOSIT] },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!pending) return;
  const alreadyPaid = await sumPaidHospitalizationFcfa(tx, hospitalizationId);
  await tx.invoice.update({
    where: { id: pending.id },
    data: { amountFcfa: Math.max(0, totalDueFcfa - alreadyPaid) },
  });
}

const roomSchema = z.object({
  name: z.string().min(2),
  type: z.enum(["VIP", "SIMPLE"]),
  description: z.string().optional(),
  // coerce : les <select>/<input> HTML envoient souvent des chaînes
  dailyRateFcfa: z.coerce.number().int().positive(),
  active: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      if (typeof value === "boolean") return value;
      return value === "true" || value === "1";
    }),
  /** Nombre de lits à créer (sinon défaut VIP=1 / SIMPLE=2) */
  bedsCount: z.coerce.number().int().min(1).max(20).optional(),
});

const hospitalizationSchema = z.object({
  hospitalizationId: z.string(),
  roomId: z.string(),
  bedId: z.string().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reductionFcfa: z.coerce.number().int().min(0).default(0),
  service: z.string().optional(),
  attendingDoctor: z.string().optional(),
  attendingDoctorId: z.string().optional(),
  doctorInstructions: z.string().optional(),
});

const updateAdmissionSchema = z.object({
  hospitalizationId: z.string(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reductionFcfa: z.coerce.number().int().min(0).default(0),
  service: z.string().optional(),
  attendingDoctor: z.string().optional(),
  attendingDoctorId: z.string().optional(),
  doctorInstructions: z.string().optional(),
});

function parseIsoDate(iso: string): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/** Réduction hospitalisation : la réception est plafonnée au palier maximal (20 %). */
const RECEPTION_HOSPITALIZATION_MAX_REDUCTION_PERCENT = 20;

function cappedHospitalizationReduction(role: string, grossFcfa: number, requestedFcfa: number) {
  const gross = Math.max(0, grossFcfa);
  let reduction = Math.min(Math.max(0, requestedFcfa || 0), gross);
  if (role === "RECEPTIONNISTE") {
    const cap = Math.round((gross * RECEPTION_HOSPITALIZATION_MAX_REDUCTION_PERCENT) / 100);
    reduction = Math.min(reduction, cap);
  }
  return reduction;
}

function computeStayNights(startIso: string, endIso: string) {
  const startDate = parseIsoDate(startIso);
  const endDate = parseIsoDate(endIso);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate < startDate) {
    throw new Error("INVALID_DATES");
  }
  const diffDays = Math.ceil((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));
  return Math.max(1, diffDays);
}

async function resolveAttendingDoctorFields(input: {
  attendingDoctorId?: string;
  attendingDoctor?: string;
}) {
  const doctorId = input.attendingDoctorId?.trim() || null;
  if (!doctorId) {
    return {
      attendingDoctorId: null as string | null,
      attendingDoctor: input.attendingDoctor?.trim() || null,
    };
  }

  const doctor = await prisma.user.findFirst({
    where: selectableDoctorByIdWhere(doctorId),
    select: { id: true, firstName: true, lastName: true },
  });
  if (!doctor) throw new Error("ATTENDING_DOCTOR_INVALID");

  return {
    attendingDoctorId: doctor.id,
    attendingDoctor: `Dr ${doctor.firstName} ${doctor.lastName}`,
  };
}

const dischargeSchema = z.object({
  hospitalizationId: z.string(),
  endDate: z.string(),
});

const directAdmitSchema = z
  .object({
    patientId: z.string().min(1).optional(),
    firstName: z.string().min(2).optional(),
    lastName: z.string().min(2).optional(),
    age: z.number().int().min(0).optional(),
    ageUnit: ageUnitSchema,
    phone: z.string().optional(),
    gender: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.patientId) return;
    if (!data.firstName || !data.lastName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Patient existant ou nouveau patient requis",
        path: ["patientId"],
      });
      return;
    }
    refinePatientAge(data, ctx);
  });

const admitDirectSchema = directAdmitSchema.and(
  z.object({
    roomId: z.string().min(1),
    bedId: z.string().optional(),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reductionFcfa: z.coerce.number().int().min(0).default(0),
    service: z.string().optional(),
    attendingDoctor: z.string().optional(),
    attendingDoctorId: z.string().optional(),
    doctorInstructions: z.string().optional(),
    paidNow: z.boolean().optional().default(false),
  }),
);

const hospitalizationInclude = {
  visit: {
    include: {
      patient: true,
      assignedDoctor: true,
      consultation: { include: { doctor: true } },
    },
  },
  room: true,
  bed: true,
  attendingDoctorUser: {
    select: { id: true, firstName: true, lastName: true },
  },
} as const;

router.get("/", async (req, res) => {
  try {
    const patientWhere = comptabilitePatientWhere();
    await syncMissingHospitalizationReferrals(prisma, patientWhere);
    await syncHospitalizationReferralsFromPaymentQueue(prisma, patientWhere);

    await releaseSettledHospitalizationsThrottled();
    await prepareHospitalizationRooms(prisma);

    const visitId =
      typeof req.query.visitId === "string" && req.query.visitId.trim()
        ? req.query.visitId.trim()
        : null;
    if (visitId) {
      const consultation = await prisma.consultation.findUnique({
        where: { visitId },
        select: { visitId: true, clinicalNotes: true, needsHospitalization: true },
      });
      if (consultation) {
        const label = hospitalisationPrescriptionLabel(consultation.clinicalNotes);
        await ensureHospitalizationFromReferral(prisma, visitId, label);
      }
    }

    let rooms = await prisma.room.findMany({
      include: { beds: { orderBy: { code: "asc" } } },
      orderBy: [{ type: "asc" }, { name: "asc" }],
    });
    const roomsMissingBeds = rooms.filter((room) => room.beds.length === 0);
    if (roomsMissingBeds.length) {
      await prisma.$transaction((tx) => ensureDefaultBedsForRooms(tx, roomsMissingBeds));
      rooms = await prisma.room.findMany({
        include: { beds: { orderBy: { code: "asc" } } },
        orderBy: [{ type: "asc" }, { name: "asc" }],
      });
    }

    const hospitalizations = await prisma.hospitalization.findMany({
        where: {
          status: { not: HospitalizationStatus.CANCELLED },
          visit: { patient: comptabilitePatientWhere() },
        },
        include: {
          visit: {
            include: {
              patient: true,
              assignedDoctor: true,
              consultation: { include: { doctor: true } },
            },
          },
          room: true,
          bed: true,
          attendingDoctorUser: {
            select: { id: true, firstName: true, lastName: true },
          },
        },
        orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    });

    const paidByHospitalization = await paidHospitalizationAmounts(
      hospitalizations.map((row) => row.id),
    );
    const hospitalizationsWithPaid = hospitalizations.map((row) => ({
      ...row,
      paidFcfa: Math.max(paidByHospitalization.get(row.id) ?? 0, row.depositFcfa ?? 0),
    }));

    const roomsWithStatus = enrichRoomsWithStatus(rooms, hospitalizationsWithPaid);
    const freeRooms = roomsWithStatus.filter((room) => room.status === "LIBRE").length;
    const occupiedRooms = roomsWithStatus.filter((room) => room.status === "OCCUPE").length;
    const roomAvailability = computeRoomTypeAvailability(rooms, hospitalizationsWithPaid);

    return res.json({
      rooms: roomsWithStatus,
      hospitalizations: hospitalizationsWithPaid,
      roomAvailability,
      stats: {
        roomCount: rooms.length,
        freeRooms,
        occupiedRooms,
        pendingHospitalizations: hospitalizations.filter((h) =>
          isHospitalizationPendingAdmission(h),
        ).length,
      },
    });
  } catch (error) {
    console.error("[hospitalisation] GET /", error);
    return res.status(500).json({ error: "Impossible de charger les salles et hospitalisations." });
  }
});

router.post("/rooms", ...roomsWriteAccess, async (req, res) => {
  try {
    const body = roomSchema.parse(req.body);
    const duplicate = await findDuplicateRoomByName(body.name);
    if (duplicate) {
      return res.status(409).json(
        duplicateErrorResponse(
          "room",
          "Une salle avec ce nom existe déjà.",
          { name: duplicate.name, type: duplicate.type, dailyRateFcfa: duplicate.dailyRateFcfa },
        ),
      );
    }
    const room = await prisma.$transaction(async (tx) => {
      const created = await tx.room.create({
        data: {
          name: body.name,
          type: body.type,
          description: body.description,
          dailyRateFcfa: body.dailyRateFcfa,
          active: body.active,
        },
      });
      if (body.bedsCount) {
        const codes = Array.from({ length: body.bedsCount }, (_, i) => `L${i + 1}`);
        await tx.bed.createMany({
          data: codes.map((code) => ({
            roomId: created.id,
            code,
            label: `Lit ${code}`,
            active: true,
          })),
        });
      } else {
        await ensureDefaultBedsForRoom(tx, created);
      }
      return tx.room.findUniqueOrThrow({
        where: { id: created.id },
        include: { beds: { orderBy: { code: "asc" } } },
      });
    });
    return res.status(201).json(room);
  } catch {
    return res.status(400).json({ error: "Données invalides" });
  }
});

router.put("/rooms/:id", ...roomsWriteAccess, async (req, res) => {
  try {
    const body = roomSchema.partial().parse(req.body);
    const roomId = String(req.params.id);
    const room = await prisma.$transaction(async (tx) => {
      const updated = await tx.room.update({
        where: { id: roomId },
        data: {
          name: body.name,
          type: body.type,
          description: body.description,
          dailyRateFcfa: body.dailyRateFcfa,
          active: body.active,
        },
      });
      if (body.bedsCount !== undefined) {
        const existingBeds = await tx.bed.findMany({
          where: { roomId },
          orderBy: { code: "asc" },
        });
        if (existingBeds.length < body.bedsCount) {
          const toCreate = [];
          for (let i = existingBeds.length + 1; i <= body.bedsCount; i += 1) {
            toCreate.push({
              roomId,
              code: `L${i}`,
              label: `Lit L${i}`,
              active: true,
            });
          }
          if (toCreate.length) await tx.bed.createMany({ data: toCreate });
        }
      } else {
        await ensureDefaultBedsForRoom(tx, updated);
      }
      return tx.room.findUniqueOrThrow({
        where: { id: roomId },
        include: { beds: { orderBy: { code: "asc" } } },
      });
    });
    return res.json(room);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        error: error.issues[0]?.message ?? "Mise à jour impossible",
      });
    }
    console.error("[hospitalisation] PUT /rooms/:id", error);
    return res.status(400).json({ error: "Mise à jour impossible" });
  }
});

router.delete("/rooms/:id", ...roomsWriteAccess, async (req, res) => {
  try {
    const room = await prisma.room.findUnique({
      where: { id: String(req.params.id) },
    });
    if (!room) return res.status(404).json({ error: "Salle introuvable" });

    const linkedHospitalizations = await prisma.hospitalization.count({
      where: {
        roomId: room.id,
        status: {
          in: [HospitalizationStatus.REQUESTED, HospitalizationStatus.RESERVED, HospitalizationStatus.ACTIVE],
        },
      },
    });
    if (linkedHospitalizations > 0) {
      return res.status(409).json({ error: "Des hospitalisations sont encore liées à cette salle." });
    }

    await prisma.room.delete({ where: { id: room.id } });
    return res.json({ ok: true });
  } catch {
    return res.status(400).json({ error: "Suppression impossible" });
  }
});

/** Patient d'une hospitalisation, pour sa réduction personnel éventuelle. */
async function patientForDiscount(tx: Prisma.TransactionClient, patientId: string) {
  return tx.patient.findUnique({
    where: { id: patientId },
    select: { category: true, discountPercent: true },
  });
}

router.post("/actions", async (req, res) => {
  const user = req.user!;
  const action = req.body.action as string;

  try {
    if (action === "ensure_referral") {
      const visitId = z.string().min(1).parse(req.body.visitId);
      const consultation = await prisma.consultation.findUnique({
        where: { visitId },
        select: { visitId: true, clinicalNotes: true, needsHospitalization: true },
      });
      if (!consultation) {
        return res.status(404).json({ error: "Consultation introuvable" });
      }
      const label = hospitalisationPrescriptionLabel(consultation.clinicalNotes);
      const hospitalization = await ensureHospitalizationFromReferral(prisma, visitId, label);
      return res.json({ hospitalization });
    }

    if (action === "create_direct") {
      const body = directAdmitSchema.parse(req.body);

      const result = await prisma.$transaction(async (tx) => {
        let patientId = body.patientId?.trim() || null;

        if (patientId) {
          const existing = await tx.patient.findFirst({
            where: { id: patientId, ...comptabilitePatientWhere() },
          });
          if (!existing) throw new Error("PATIENT_NOT_FOUND");
          if (!isComptabiliteBillablePatient(existing.category)) {
            throw new Error("PATIENT_NOT_BILLABLE");
          }
        } else {
          const patient = await tx.patient.create({
            data: {
              code: await generatePatientCode(tx),
              firstName: body.firstName!.trim(),
              lastName: body.lastName!.trim(),
              age: body.age,
              ageUnit: body.ageUnit,
              phone: body.phone?.trim() || null,
              gender: body.gender?.trim() || null,
              category: PatientCategory.STANDARD,
              createdById: user.id,
            },
          });
          patientId = patient.id;
        }

        const activeHospitalization = await tx.hospitalization.findFirst({
          where: {
            visit: { patientId },
            status: {
              in: [
                HospitalizationStatus.REQUESTED,
                HospitalizationStatus.RESERVED,
                HospitalizationStatus.ACTIVE,
              ],
            },
          },
          include: hospitalizationInclude,
        });

        if (activeHospitalization) {
          if (isHospitalizationPendingAdmission(activeHospitalization)) {
            return { hospitalization: activeHospitalization, reused: true as const };
          }
          throw new Error("ACTIVE_HOSPITALIZATION");
        }

        const visit = await tx.visit.create({
          data: {
            patientId,
            status: VisitStatus.NEEDS_HOSPITALIZATION,
            notes: "Hospitalisation — admission réception",
            createdById: user.id,
          },
        });

        await ensureHospitalizationFromReferral(tx, visit.id, "Hospitalisation");

        const hospitalization = await tx.hospitalization.findUniqueOrThrow({
          where: { visitId: visit.id },
          include: hospitalizationInclude,
        });

        return { hospitalization, reused: false as const };
      });

      return res.status(result.reused ? 200 : 201).json(result);
    }

    if (action === "admit_direct") {
      const body = admitDirectSchema.parse(req.body);
      const attending = await resolveAttendingDoctorFields(body);
      await prepareHospitalizationRooms(prisma);

      const result = await prisma.$transaction(async (tx) => {
        let patientId = body.patientId?.trim() || null;

        if (patientId) {
          const existing = await tx.patient.findFirst({
            where: { id: patientId, ...comptabilitePatientWhere() },
          });
          if (!existing) throw new Error("PATIENT_NOT_FOUND");
          if (!isComptabiliteBillablePatient(existing.category)) {
            throw new Error("PATIENT_NOT_BILLABLE");
          }
        } else {
          const patient = await tx.patient.create({
            data: {
              code: await generatePatientCode(tx),
              firstName: body.firstName!.trim(),
              lastName: body.lastName!.trim(),
              age: body.age,
              ageUnit: body.ageUnit,
              phone: body.phone?.trim() || null,
              gender: body.gender?.trim() || null,
              category: PatientCategory.STANDARD,
              createdById: user.id,
            },
          });
          patientId = patient.id;
        }

        const blocking = await tx.hospitalization.findFirst({
          where: {
            visit: { patientId },
            status: {
              in: [
                HospitalizationStatus.REQUESTED,
                HospitalizationStatus.RESERVED,
                HospitalizationStatus.ACTIVE,
              ],
            },
          },
        });
        if (blocking && !isHospitalizationPendingAdmission(blocking)) {
          throw new Error("ACTIVE_HOSPITALIZATION");
        }

        let hospitalizationId = blocking?.id ?? null;
        if (!hospitalizationId) {
          const visit = await tx.visit.create({
            data: {
              patientId,
              status: VisitStatus.NEEDS_HOSPITALIZATION,
              notes: "Hospitalisation — admission réception",
              createdById: user.id,
            },
          });
          await ensureHospitalizationFromReferral(tx, visit.id, "Hospitalisation");
          const created = await tx.hospitalization.findUniqueOrThrow({
            where: { visitId: visit.id },
            select: { id: true },
          });
          hospitalizationId = created.id;
        }

        const { room, bed } = await assertRoomAvailableForAdmission(
          tx,
          body.roomId,
          hospitalizationId,
          { bedId: body.bedId },
        );

        const startDate = parseIsoDate(body.startDate);
        const endDate = parseIsoDate(body.endDate);
        const nights = computeStayNights(body.startDate, body.endDate);
        const dailyRateFcfa = dailyRateForRoomType(room.type);
        const grossFcfa = nights * dailyRateFcfa;
        const reductionFcfa = withPatientDiscount(
          await patientForDiscount(tx, patientId),
          grossFcfa,
          cappedHospitalizationReduction(user.role, grossFcfa, body.reductionFcfa),
        );
        const totalDueFcfa = Math.max(0, grossFcfa - reductionFcfa);

        // Encaissement uniquement via l'action collect_payment (bouton « Encaisser »).
        const paidNow = false;
        const hospitalization = await tx.hospitalization.update({
          where: { id: hospitalizationId },
          data: {
            roomId: room.id,
            bedId: bed?.id ?? null,
            accountantId: user.id,
            roomType: room.type,
            dailyRateFcfa,
            depositFcfa: 0,
            reductionFcfa,
            nightsCount: nights,
            totalDueFcfa,
            status: HospitalizationStatus.ACTIVE,
            startDate,
            endDate,
            service: body.service?.trim() || "Hospitalisation",
            attendingDoctor: attending.attendingDoctor,
            attendingDoctorId: attending.attendingDoctorId,
            doctorInstructions: body.doctorInstructions?.trim() || null,
            paidAt: paidNow && totalDueFcfa > 0 ? new Date() : null,
          },
          include: hospitalizationInclude,
        });

        const invoice =
          totalDueFcfa > 0
            ? await tx.invoice.create({
                data: {
                  invoiceNumber: await generateInvoiceNumber(tx),
                  patientId: hospitalization.visit.patientId,
                  visitId: hospitalization.visitId,
                  hospitalizationId: hospitalization.id,
                  type: InvoiceType.HOSPITALIZATION_FINAL,
                  issuedById: user.id,
                  ...(paidNow
                    ? immediatePaidInvoiceData(totalDueFcfa, user.id)
                    : {
                        amountFcfa: totalDueFcfa,
                        paidAmountFcfa: 0,
                        status: InvoiceStatus.PENDING,
                        paidAt: null,
                      }),
                },
              })
            : null;

        await tx.visit.update({
          where: { id: hospitalization.visitId },
          data: { status: VisitStatus.IN_TREATMENT },
        });

        return { hospitalization, invoice, nights, totalDueFcfa, reductionFcfa, paidNow };
      });

      return res.status(201).json(result);
    }

    if (action === "collect_payment") {
      const body = z
        .object({
          hospitalizationId: z.string().min(1),
          amountFcfa: z.coerce.number().int().positive(),
        })
        .parse(req.body);
      const result = await prisma.$transaction(async (tx) => {
        const hospitalization = await tx.hospitalization.findUnique({
          where: { id: body.hospitalizationId },
          include: { visit: { select: { patientId: true } } },
        });
        if (!hospitalization) throw new Error("NOT_FOUND");
        if (
          hospitalization.status === HospitalizationStatus.DISCHARGED ||
          hospitalization.status === HospitalizationStatus.CANCELLED
        ) {
          throw new Error("STAY_FINISHED");
        }
        const totalDueFcfa = Math.max(0, hospitalization.totalDueFcfa);
        const already = Math.max(0, hospitalization.depositFcfa ?? 0);
        const remaining = Math.max(0, totalDueFcfa - already);
        if (hospitalization.paidAt && remaining <= 0) throw new Error("ALREADY_PAID");
        if (remaining <= 0) throw new Error("NOTHING_TO_COLLECT");
        const amountFcfa =
          body.amountFcfa > remaining && body.amountFcfa === totalDueFcfa
            ? remaining
            : body.amountFcfa;
        if (amountFcfa > remaining) throw new Error("AMOUNT_EXCEEDS_BALANCE");

        const openInvoice = await tx.invoice.findFirst({
          where: {
            hospitalizationId: hospitalization.id,
            status: { in: [InvoiceStatus.PENDING, InvoiceStatus.PARTIALLY_PAID] },
            type: { in: [InvoiceType.HOSPITALIZATION_FINAL, InvoiceType.HOSPITALIZATION_DEPOSIT] },
          },
          orderBy: { createdAt: "desc" },
        });

        if (openInvoice) {
          const invoiceRemaining = Math.max(0, openInvoice.amountFcfa - openInvoice.paidAmountFcfa);
          if (amountFcfa > invoiceRemaining) {
            await tx.invoice.update({
              where: { id: openInvoice.id },
              data: { amountFcfa: openInvoice.paidAmountFcfa + amountFcfa },
            });
          }
          await recordInvoiceInstallment(tx, {
            invoiceId: openInvoice.id,
            amountFcfa,
            recordedById: user.id,
            note: "Encaissement hospitalisation",
          });
        } else {
          await tx.invoice.create({
            data: {
              invoiceNumber: await generateInvoiceNumber(tx),
              patientId: hospitalization.visit.patientId,
              visitId: hospitalization.visitId,
              hospitalizationId: hospitalization.id,
              type: InvoiceType.HOSPITALIZATION_FINAL,
              issuedById: user.id,
              ...immediatePaidInvoiceData(amountFcfa, user.id),
            },
          });
        }

        const depositFcfa = already + amountFcfa;
        const fullyPaid = depositFcfa >= totalDueFcfa;
        const updated = await tx.hospitalization.update({
          where: { id: hospitalization.id },
          data: {
            depositFcfa,
            accountantId: user.id,
            paidAt: fullyPaid ? new Date() : null,
          },
          include: hospitalizationInclude,
        });

        return {
          hospitalization: updated,
          amountFcfa,
          depositFcfa,
          balanceFcfa: Math.max(0, totalDueFcfa - depositFcfa),
          postedToCash: true,
        };
      });
      return res.json(result);
    }

    if (action === "reserve_room" || action === "reserve_bed") {
      const data = hospitalizationSchema.parse(req.body);
      const attending = await resolveAttendingDoctorFields(data);
      await prepareHospitalizationRooms(prisma);
      const result = await prisma.$transaction(async (tx) => {
        const { room, bed } = await assertRoomAvailableForAdmission(
          tx,
          data.roomId,
          data.hospitalizationId,
          { bedId: data.bedId },
        );

        const startDate = parseIsoDate(data.startDate);
        const endDate = parseIsoDate(data.endDate);
        const nights = computeStayNights(data.startDate, data.endDate);
        const dailyRateFcfa = dailyRateForRoomType(room.type);
        const grossFcfa = nights * dailyRateFcfa;
        const target = await tx.hospitalization.findUniqueOrThrow({
          where: { id: data.hospitalizationId },
          select: { visit: { select: { patientId: true } } },
        });
        const reductionFcfa = withPatientDiscount(
          await patientForDiscount(tx, target.visit.patientId),
          grossFcfa,
          cappedHospitalizationReduction(user.role, grossFcfa, data.reductionFcfa),
        );
        const totalDueFcfa = Math.max(0, grossFcfa - reductionFcfa);

        const hospitalization = await tx.hospitalization.update({
          where: { id: data.hospitalizationId },
          data: {
            roomId: room.id,
            bedId: bed?.id ?? null,
            accountantId: user.id,
            roomType: room.type,
            dailyRateFcfa,
            depositFcfa: 0,
            reductionFcfa,
            nightsCount: nights,
            totalDueFcfa,
            status: HospitalizationStatus.ACTIVE,
            startDate,
            endDate,
            service: data.service?.trim() || null,
            attendingDoctor: attending.attendingDoctor,
            attendingDoctorId: attending.attendingDoctorId,
            doctorInstructions: data.doctorInstructions?.trim() || null,
            paidAt: null,
          },
          include: { visit: true, room: true, bed: true, attendingDoctorUser: true },
        });
        const invoice =
          totalDueFcfa > 0
            ? await tx.invoice.create({
                data: {
                  invoiceNumber: await generateInvoiceNumber(tx),
                  patientId: hospitalization.visit.patientId,
                  visitId: hospitalization.visitId,
                  hospitalizationId: hospitalization.id,
                  type: InvoiceType.HOSPITALIZATION_FINAL,
                  issuedById: user.id,
                  amountFcfa: totalDueFcfa,
                  paidAmountFcfa: 0,
                  status: InvoiceStatus.PENDING,
                  paidAt: null,
                },
              })
            : null;
        await tx.visit.update({ where: { id: hospitalization.visitId }, data: { status: VisitStatus.IN_TREATMENT } });
        return { hospitalization, invoice, nights, totalDueFcfa, reductionFcfa };
      });
      return res.json(result);
    }

    if (action === "update_admission") {
      const data = updateAdmissionSchema.parse(req.body);
      const attending = await resolveAttendingDoctorFields(data);
      const result = await prisma.$transaction(async (tx) => {
        const existing = await tx.hospitalization.findUniqueOrThrow({
          where: { id: data.hospitalizationId },
          include: { room: true, visit: true },
        });
        if (!existing.roomId || !existing.room) throw new Error("INVALID_HOSPITALIZATION");

        const startDate = parseIsoDate(data.startDate);
        const endDate = parseIsoDate(data.endDate);
        const nights = computeStayNights(data.startDate, data.endDate);
        const grossFcfa = nights * existing.dailyRateFcfa;
        const reductionFcfa = withPatientDiscount(
          await patientForDiscount(tx, existing.visit.patientId),
          grossFcfa,
          cappedHospitalizationReduction(user.role, grossFcfa, data.reductionFcfa),
        );
        const totalDueFcfa = Math.max(0, grossFcfa - reductionFcfa);

        const hospitalization = await tx.hospitalization.update({
          where: { id: data.hospitalizationId },
          data: {
            startDate,
            endDate,
            reductionFcfa,
            nightsCount: nights,
            totalDueFcfa,
            service: data.service?.trim() || null,
            attendingDoctor: attending.attendingDoctor,
            attendingDoctorId: attending.attendingDoctorId,
            doctorInstructions: data.doctorInstructions?.trim() || null,
          },
          include: { visit: true, room: true, bed: true, attendingDoctorUser: true },
        });

        await syncPendingHospitalizationInvoice(tx, hospitalization.id, totalDueFcfa);

        return { hospitalization, nights, totalDueFcfa, reductionFcfa };
      });
      return res.json(result);
    }

    if (action === "discharge") {
      const data = dischargeSchema.parse(req.body);
      const endDate = new Date(data.endDate);
      const result = await prisma.$transaction(async (tx) => {
        const hospitalization = await tx.hospitalization.findUniqueOrThrow({
          where: { id: data.hospitalizationId },
          include: { visit: true, room: true },
        });
        if (!hospitalization.startDate || !hospitalization.roomId) throw new Error("INVALID_HOSPITALIZATION");

        const nights = Math.max(
          1,
          Math.ceil((endDate.getTime() - hospitalization.startDate.getTime()) / (1000 * 60 * 60 * 24)),
        );
        const grossFcfa = nights * hospitalization.dailyRateFcfa;
        // Durée réelle : la réduction personnel suit le nouveau montant brut.
        const reductionFcfa = withPatientDiscount(
          await patientForDiscount(tx, hospitalization.visit.patientId),
          grossFcfa,
          hospitalization.reductionFcfa ?? 0,
        );
        const totalDue = Math.max(0, grossFcfa - reductionFcfa);
        const alreadyInvoiced = await sumPaidHospitalizationFcfa(tx, hospitalization.id);
        const acompteOffBooks = alreadyInvoiced > 0 ? 0 : Math.max(0, hospitalization.depositFcfa ?? 0);
        const balance = Math.max(0, totalDue - alreadyInvoiced - acompteOffBooks);
        const paidAt = new Date();

        const updated = await tx.hospitalization.update({
          where: { id: hospitalization.id },
          data: {
            endDate,
            nightsCount: nights,
            totalDueFcfa: totalDue,
            reductionFcfa,
            status: HospitalizationStatus.DISCHARGED,
            dischargedAt: paidAt,
            paidAt,
            accountantId: user.id,
            roomId: null,
            bedId: null,
          },
        });

        const pendings = await tx.invoice.findMany({
          where: {
            hospitalizationId: hospitalization.id,
            status: InvoiceStatus.PENDING,
            type: { in: [InvoiceType.HOSPITALIZATION_FINAL, InvoiceType.HOSPITALIZATION_DEPOSIT] },
          },
          orderBy: { createdAt: "desc" },
        });

        let invoice = null;
        if (balance > 0) {
          const [first, ...rest] = pendings;
          if (first) {
            invoice = await tx.invoice.update({
              where: { id: first.id },
              data: {
                type: InvoiceType.HOSPITALIZATION_FINAL,
                amountFcfa: balance,
                paidAmountFcfa: balance,
                status: InvoiceStatus.PAID,
                paidAt,
                issuedById: user.id,
                payments: {
                  create: {
                    amountFcfa: balance,
                    recordedById: user.id,
                    note: "Solde hospitalisation",
                  },
                },
              },
            });
            if (rest.length) {
              await tx.invoice.updateMany({
                where: { id: { in: rest.map((row) => row.id) } },
                data: { status: InvoiceStatus.CANCELLED, paidAmountFcfa: 0, paidAt: null },
              });
            }
          } else {
            invoice = await tx.invoice.create({
              data: {
                invoiceNumber: await generateInvoiceNumber(tx),
                patientId: hospitalization.visit.patientId,
                visitId: hospitalization.visitId,
                hospitalizationId: hospitalization.id,
                type: InvoiceType.HOSPITALIZATION_FINAL,
                issuedById: user.id,
                ...immediatePaidInvoiceData(balance, user.id),
              },
            });
          }
        } else if (pendings.length) {
          await tx.invoice.updateMany({
            where: { id: { in: pendings.map((row) => row.id) } },
            data: { status: InvoiceStatus.CANCELLED, paidAmountFcfa: 0, paidAt: null },
          });
        }
        await tx.visit.update({ where: { id: hospitalization.visitId }, data: { status: VisitStatus.COMPLETED } });
        return {
          hospitalization: updated,
          invoice,
          nights,
          totalDue,
          balance,
          depositFcfa: acompteOffBooks,
          postedToCash: balance > 0,
        };
      });
      return res.json(result);
    }

    if (action === "delete") {
      if (user.role === "RECEPTIONNISTE") {
        return res.status(403).json({ error: "Suppression d'hospitalisation non autorisée pour la réception." });
      }
      const hospitalizationId = z.string().min(1).parse(req.body.hospitalizationId);
      const result = await prisma.$transaction((tx) =>
        deleteHospitalizationAndRefund(tx, hospitalizationId),
      );
      return res.json({ ok: true, refundedFcfa: result.refundedFcfa });
    }

    return res.status(400).json({ error: "Action inconnue" });
  } catch (error) {
    console.error("[hospitalisation/actions]", action, error);
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Données invalides", details: error.issues });
    }
    if (error instanceof Error && error.message === "ROOM_UNAVAILABLE") {
      return res.status(409).json({ error: "Salle indisponible" });
    }
    if (error instanceof Error && error.message === "BED_UNAVAILABLE") {
      return res.status(409).json({ error: "Lit indisponible" });
    }
    if (error instanceof Error && error.message === "BED_ROOM_MISMATCH") {
      return res.status(400).json({ error: "Le lit ne correspond pas à la salle sélectionnée." });
    }
    if (error instanceof Error && error.message === "ATTENDING_DOCTOR_INVALID") {
      return res.status(400).json({ error: "Médecin traitant invalide" });
    }
    if (error instanceof Error && error.message === "VIP_ROOM_OCCUPIED") {
      return res.status(409).json({
        error: "La chambre VIP est déjà occupée. Choisissez une autre salle ou attendez la sortie du patient.",
      });
    }
    if (error instanceof Error && error.message === "INVALID_DATES") {
      return res.status(400).json({ error: "Dates de séjour invalides" });
    }
    if (error instanceof Error && error.message === "PATIENT_NOT_FOUND") {
      return res.status(404).json({ error: "Patient introuvable" });
    }
    if (error instanceof Error && error.message === "PATIENT_NOT_BILLABLE") {
      return res.status(400).json({ error: "Ce patient ne peut pas être facturé pour une hospitalisation." });
    }
    if (error instanceof Error && error.message === "ACTIVE_HOSPITALIZATION") {
      return res.status(409).json({
        error: "Ce patient a déjà une hospitalisation en cours.",
      });
    }
    if (error instanceof Error && error.message === "ALREADY_PAID") {
      return res.status(409).json({ error: "Cette hospitalisation est déjà encaissée." });
    }
    if (error instanceof Error && error.message === "NOTHING_TO_COLLECT") {
      return res.status(400).json({ error: "Aucun montant à encaisser." });
    }
    if (error instanceof Error && error.message === "AMOUNT_EXCEEDS_BALANCE") {
      return res.status(400).json({ error: "Le montant dépasse le solde restant." });
    }
    if (error instanceof Error && error.message === "INVOICE_NOT_PAYABLE") {
      return res.status(409).json({ error: "Cette hospitalisation n'est plus encaissable." });
    }
    if (error instanceof Error && error.message === "INVALID_INSTALLMENT_AMOUNT") {
      return res.status(400).json({ error: "Le montant dépasse le solde restant." });
    }
    if (error instanceof Error && error.message === "STAY_FINISHED") {
      return res.status(409).json({ error: "Ce séjour est déjà terminé. Le solde est passé à la validation finale." });
    }
    if (error instanceof Error && error.message === "NOT_FOUND") {
      return res.status(404).json({ error: "Hospitalisation introuvable" });
    }
    const detail = error instanceof Error ? error.message : "Erreur inconnue";
    return res.status(400).json({ error: "Opération impossible", detail });
  }
});

export default router;
