import type { Prisma } from "@prisma/client";
import { ExamCatalogKind } from "@prisma/client";
import { prisma } from "./db.js";
import { isOrthoTraumaServiceName } from "./ortho-trauma-service.js";

/** Services dont les examens restent visibles pour tous les médecins. */
export const GLOBAL_EXAM_SERVICE_NAMES = ["Laboratoire", "Hospitalisation"] as const;

/** Filtre les anciens dossiers rattachés à « Imagerie » ou « Radiologie » ensemble. */
export function clinicServiceFilterWhere(serviceName: string): Prisma.PatientWhereInput {
  const name = serviceName.trim();
  const normalized = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  if (
    normalized.includes("imager") ||
    normalized.includes("radiolog") ||
    normalized === "radio"
  ) {
    return {
      OR: [
        { service: { equals: "Imagerie", mode: "insensitive" } },
        { service: { equals: "Radiologie", mode: "insensitive" } },
        { service: { equals: "Radio", mode: "insensitive" } },
      ],
    };
  }
  return { service: name };
}

export type ClinicServiceRef = {
  id: string;
  name: string;
};

export async function resolveClinicServiceById(
  clinicServiceId: string | null | undefined,
): Promise<ClinicServiceRef | null> {
  const id = clinicServiceId?.trim();
  if (!id) return null;
  return prisma.clinicService.findFirst({
    where: { id, active: true },
    select: { id: true, name: true },
  });
}

type ClinicServiceNameLookup = {
  clinicService: {
    findFirst: Prisma.TransactionClient["clinicService"]["findFirst"];
    findMany: Prisma.TransactionClient["clinicService"]["findMany"];
  };
};

/**
 * Service clinique dont le nom correspond (casse ignorée).
 * Orthopédie et Tromatologie désignent le service fusionné.
 */
export async function resolveActiveClinicServiceByName(
  db: ClinicServiceNameLookup,
  serviceName: string | null | undefined,
): Promise<ClinicServiceRef | null> {
  const name = serviceName?.trim() ?? "";
  if (!name) return null;
  if (isOrthoTraumaServiceName(name)) {
    const services = await db.clinicService.findMany({
      where: { active: true },
      select: { id: true, name: true },
    });
    const merged = services.find((service) => isOrthoTraumaServiceName(service.name));
    if (merged) return merged;
  }
  const service = await db.clinicService.findFirst({
    where: { active: true, name: { equals: name, mode: "insensitive" } },
    select: { id: true, name: true },
  });
  return service ?? null;
}

/**
 * Résout le service clinique par défaut d'un employé.
 * Pour un médecin, clinicServiceId (défaut) est obligatoire.
 * clinicServiceIds = services additionnels (le défaut y est toujours inclus).
 */
export async function resolveEmployeeClinicServiceLink(input: {
  isMedecin: boolean;
  clinicServiceId?: string | null;
  clinicServiceIds?: string[] | null;
  service?: string | null;
}): Promise<{
  clinicServiceId: string | null;
  service: string | null;
  clinicServiceIds: string[];
}> {
  if (input.isMedecin) {
    const defaultService = await resolveClinicServiceById(input.clinicServiceId);
    if (!defaultService) {
      throw new Error("DOCTOR_SERVICE_REQUIRED");
    }
    const extraIds = (input.clinicServiceIds ?? [])
      .map((id) => id?.trim())
      .filter((id): id is string => Boolean(id));
    const allIds = [...new Set([defaultService.id, ...extraIds])];
    if (allIds.length > 1) {
      const services = await prisma.clinicService.findMany({
        where: { id: { in: allIds }, active: true },
        select: { id: true },
      });
      if (services.length !== allIds.length) {
        throw new Error("SERVICE_INVALID");
      }
    }
    return {
      clinicServiceId: defaultService.id,
      service: defaultService.name,
      clinicServiceIds: allIds,
    };
  }

  if (input.clinicServiceId !== undefined && input.clinicServiceId !== null && input.clinicServiceId.trim()) {
    const service = await resolveClinicServiceById(input.clinicServiceId);
    if (!service) throw new Error("SERVICE_INVALID");
    return { clinicServiceId: service.id, service: service.name, clinicServiceIds: [] };
  }

  const freeText = input.service?.trim() || null;
  return { clinicServiceId: null, service: freeText, clinicServiceIds: [] };
}

/** Types toujours proposables à la prescription (comme le labo), même rattachés à un service. */
export const GLOBAL_PRESCRIPTION_EXAM_KINDS = [
  ExamCatalogKind.ODONTO,
  ExamCatalogKind.RADIO,
  ExamCatalogKind.ECHO,
] as const;

/** Filtre catalogue : service(s) du médecin + Labo/Hospit + Radio/Écho/Odonto + formulaires labo. */
export function examCatalogVisibleForServiceWhere(
  clinicServiceId: string | string[] | null | undefined,
): Prisma.ExamCatalogItemWhereInput {
  const ids = (Array.isArray(clinicServiceId) ? clinicServiceId : [clinicServiceId])
    .map((id) => id?.trim())
    .filter((id): id is string => Boolean(id));
  return {
    OR: [
      ...(ids.length === 1
        ? [{ clinicServiceId: ids[0] }]
        : ids.length > 1
          ? [{ clinicServiceId: { in: ids } }]
          : []),
      // Hospitalisation / Laboratoire (libellé exact historique)
      { clinicService: { name: { in: [...GLOBAL_EXAM_SERVICE_NAMES] } } },
      // Tout service « labo » (Labo, Laboratoire d'analyses, …)
      {
        clinicService: {
          name: { contains: "laboratoire", mode: "insensitive" as const },
        },
      },
      {
        clinicService: {
          name: { contains: "labo", mode: "insensitive" as const },
        },
      },
      // Non rattaché à un service
      { clinicServiceId: null },
      // Odonto / Radio / Écho rattachés à leur service : visibles comme la nomenclature globale
      { kind: { in: [...GLOBAL_PRESCRIPTION_EXAM_KINDS] } },
      // Formulaire de résultats labo lié → toujours proposable à tous les médecins
      {
        kind: ExamCatalogKind.EXAMEN,
        labPanelId: { not: null },
      },
    ],
  };
}

/**
 * Onglet nomenclature d'un service :
 * actes liés au service +, pour Odonto/Radio/Écho, la nomenclature globale du type.
 */
export function examCatalogWhereForServiceTab(service: {
  id: string;
  name: string;
}): Prisma.ExamCatalogItemWhereInput {
  const kind = suggestExamCatalogKindFromServiceName(service.name);
  if (
    (GLOBAL_PRESCRIPTION_EXAM_KINDS as readonly ExamCatalogKind[]).includes(kind) &&
    isCanonicalServiceForExamKind(service.name, kind)
  ) {
    return {
      OR: [{ clinicServiceId: service.id }, { kind, clinicServiceId: null }],
    };
  }
  return { clinicServiceId: service.id };
}

/**
 * Types d'opération visibles pour un médecin : rattachés à ses services,
 * et soit partagés (aucun chirurgien explicite), soit l’utilisateur est
 * le chirurgien propriétaire ou dans la liste des chirurgiens autorisés.
 */
export function interventionVisibleForServicesWhere(
  clinicServiceIds: string[] | null | undefined,
  options?: { doctorUserId?: string | null },
): Prisma.InterventionTypeWhereInput {
  const ids = (clinicServiceIds ?? [])
    .map((id) => id?.trim())
    .filter((id): id is string => Boolean(id));
  if (ids.length === 0) {
    return { id: { in: [] } };
  }

  const serviceFilter: Prisma.InterventionTypeWhereInput = {
    clinicServiceId: ids.length === 1 ? ids[0] : { in: ids },
  };

  const doctorUserId = options?.doctorUserId?.trim() || null;
  if (!doctorUserId) return serviceFilter;

  return {
    AND: [
      serviceFilter,
      {
        OR: [
          { authorizedSurgeons: { none: {} } },
          { surgeonId: doctorUserId },
          { authorizedSurgeons: { some: { userId: doctorUserId } } },
        ],
      },
    ],
  };
}

export async function resolveDoctorClinicServiceId(
  doctorUserId: string | null | undefined,
): Promise<string | null> {
  const service = await resolveDoctorClinicService(doctorUserId);
  return service?.id ?? null;
}

/**
 * Service à poser sur une nouvelle visite.
 * Si le médecin exerce dans le service déjà choisi sur le dossier, on le garde.
 * Sinon on prend le service du médecin, pour que le cumul ne reste pas sur l'ancien.
 */
export async function resolveVisitClinicServiceId(
  doctorUserId: string | null | undefined,
  dossierServiceName: string | null | undefined,
): Promise<string | null> {
  const resolved = await resolveDoctorClinicServices(doctorUserId);
  if (!resolved) return null;
  const dossier = dossierServiceName?.trim() || "";
  if (dossier) {
    const match = resolved.all.find((service) => {
      const left = service.name.trim();
      if (!left) return false;
      const fold = (value: string) =>
        value
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim();
      if (fold(left) === fold(dossier)) return true;
      const ortho = /orthop|ortoped|traumat|tromato|tromoto/;
      return ortho.test(fold(left)) && ortho.test(fold(dossier));
    });
    if (match) return match.id;
  }
  return resolved.default.id;
}

export async function resolveDoctorClinicService(
  doctorUserId: string | null | undefined,
): Promise<ClinicServiceRef | null> {
  const resolved = await resolveDoctorClinicServices(doctorUserId);
  return resolved?.default ?? null;
}

/**
 * Tous les services cliniques actifs du médecin (liens ClinicServiceDoctor + défaut).
 */
export async function resolveDoctorClinicServices(
  doctorUserId: string | null | undefined,
): Promise<{ default: ClinicServiceRef; all: ClinicServiceRef[]; ids: string[] } | null> {
  const id = doctorUserId?.trim();
  if (!id) return null;
  const doctor = await prisma.user.findFirst({
    where: { id },
    select: {
      employee: {
        select: {
          clinicServiceId: true,
          clinicService: { select: { id: true, name: true, active: true } },
          clinicServiceLinks: {
            where: { clinicService: { active: true } },
            select: {
              isDefault: true,
              clinicService: { select: { id: true, name: true, active: true } },
            },
          },
        },
      },
    },
  });
  const employee = doctor?.employee;
  if (!employee) return null;

  const byId = new Map<string, ClinicServiceRef>();
  for (const link of employee.clinicServiceLinks) {
    if (!link.clinicService.active) continue;
    byId.set(link.clinicService.id, {
      id: link.clinicService.id,
      name: link.clinicService.name,
    });
  }
  if (employee.clinicService?.active) {
    byId.set(employee.clinicService.id, {
      id: employee.clinicService.id,
      name: employee.clinicService.name,
    });
  }
  if (byId.size === 0) return null;

  const all = [...byId.values()];
  const defaultFromLink = employee.clinicServiceLinks.find((l) => l.isDefault)?.clinicService;
  const defaultService =
    (defaultFromLink?.active
      ? { id: defaultFromLink.id, name: defaultFromLink.name }
      : null) ??
    (employee.clinicService?.active
      ? { id: employee.clinicService.id, name: employee.clinicService.name }
      : null) ??
    all[0];

  return {
    default: defaultService,
    all,
    ids: all.map((s) => s.id),
  };
}

/** Kind de nomenclature suggéré d'après le nom du service clinique. */
export function suggestExamCatalogKindFromServiceName(serviceName: string): ExamCatalogKind {
  const name = serviceName.trim().toLowerCase();
  if (name.includes("odonto") || name.includes("dent")) return ExamCatalogKind.ODONTO;
  if (name.includes("radio") || name.includes("imagerie")) return ExamCatalogKind.RADIO;
  if (
    name.includes("echo") ||
    name.includes("échographie") ||
    name.includes("echographie") ||
    name.includes("cardio")
  ) {
    return ExamCatalogKind.ECHO;
  }
  // Ophtalmologie et autres spécialités : nomenclature dédiée hors Odonto/Radio/Écho.
  return ExamCatalogKind.EXAMEN;
}

export function examCatalogServiceScopeKey(
  clinicServiceId: string | null | undefined,
): string {
  const id = clinicServiceId?.trim();
  return id || "_";
}

/**
 * Services "canoniques" visibles sur les onglets fixes Labo/Radio/Écho/Odonto.
 * Les autres services (ex. Ophtalmologie) n'apparaissent que sur leur onglet service.
 */
export function isCanonicalServiceForExamKind(
  serviceName: string | null | undefined,
  kind: ExamCatalogKind,
): boolean {
  const name = String(serviceName ?? "")
    .trim()
    .toLowerCase();
  if (!name) return false;
  switch (kind) {
    case ExamCatalogKind.EXAMEN:
      return name.includes("laboratoire") || name.includes("labo");
    case ExamCatalogKind.ODONTO:
      return name.includes("odonto") || name.includes("dent");
    case ExamCatalogKind.RADIO:
      return name.includes("radio") || name.includes("imagerie");
    case ExamCatalogKind.ECHO:
      return (
        name.includes("echo") ||
        name.includes("échographie") ||
        name.includes("echographie") ||
        name.includes("cardio")
      );
    default:
      return false;
  }
}

/**
 * Service "spécialisé" (hors Labo/Radio/Écho/Odonto/Hospitalisation) :
 * ses examens apparaissent dans un onglet dédié à la prescription.
 */
export function isSpecialtyClinicServiceName(serviceName: string | null | undefined): boolean {
  const name = String(serviceName ?? "").trim();
  if (!name) return false;
  if (GLOBAL_EXAM_SERVICE_NAMES.some((globalName) => globalName.toLowerCase() === name.toLowerCase())) {
    return false;
  }
  return !(
    isCanonicalServiceForExamKind(name, ExamCatalogKind.EXAMEN) ||
    isCanonicalServiceForExamKind(name, ExamCatalogKind.ODONTO) ||
    isCanonicalServiceForExamKind(name, ExamCatalogKind.RADIO) ||
    isCanonicalServiceForExamKind(name, ExamCatalogKind.ECHO)
  );
}

/**
 * Services affichés comme onglets dans le modal patient externe / prescription réception.
 * Exclut les libellés déjà couverts par d'autres boutons (Consultation, Opération globale, etc.).
 */
const PRESCRIPTION_TAB_EXCLUDED_SERVICE_NAMES = [
  "Consultation",
  "Pharmacie",
  "Accueil / Réception",
  "Bloc opératoire",
  "Chirurgie Générale",
] as const;

/** Normalise pour comparer sans accents / casse. */
export function normalizeServiceNameKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

/** Service kinésithérapie (libellés courants). */
export function isKinesitherapieServiceName(serviceName: string | null | undefined): boolean {
  const name = normalizeServiceNameKey(String(serviceName ?? ""));
  if (!name) return false;
  return (
    name.includes("kinesitherap") ||
    name.includes("kinesie terap") ||
    name.includes("kinesie-terap") ||
    name === "kine" ||
    name.startsWith("kine ")
  );
}

/**
 * Redondant avec l'onglet global « Opération » :
 * Bloc opératoire, Chirurgie générale, Opération… — on n'affiche qu'un seul choix.
 * (Fusion métier des modules reportée.)
 */
export function isRedundantWithGlobalOperationTab(
  serviceName: string | null | undefined,
): boolean {
  const name = normalizeServiceNameKey(String(serviceName ?? ""));
  if (!name) return false;
  if (
    name === "operation" ||
    name === "operations" ||
    name === "chirurgie" ||
    name === "chirurgie generale"
  ) {
    return true;
  }
  if (name.includes("bloc oper")) return true;
  if (name.includes("chirurgie generale")) return true;
  return false;
}

export function isPrescriptionDestinationServiceName(
  serviceName: string | null | undefined,
): boolean {
  if (!isSpecialtyClinicServiceName(serviceName)) return false;
  if (isRedundantWithGlobalOperationTab(serviceName)) return false;
  const name = normalizeServiceNameKey(String(serviceName ?? ""));
  return !PRESCRIPTION_TAB_EXCLUDED_SERVICE_NAMES.some(
    (excluded) => normalizeServiceNameKey(excluded) === name,
  );
}

/** Élément affiché sur un onglet type (sans filtre service actif). */
export function isExamVisibleOnKindTab(item: {
  clinicServiceId?: string | null;
  clinicService?: { name?: string | null } | null;
}, kind: ExamCatalogKind): boolean {
  if (!item.clinicServiceId) return true;
  return isCanonicalServiceForExamKind(item.clinicService?.name, kind);
}

export function examCatalogKindToSlug(kind: ExamCatalogKind): string {
  switch (kind) {
    case ExamCatalogKind.ODONTO:
      return "odonto";
    case ExamCatalogKind.RADIO:
      return "radio";
    case ExamCatalogKind.ECHO:
      return "echo";
    case ExamCatalogKind.EXAMEN:
    default:
      return "examen";
  }
}

/**
 * Menu « Mes opérations » : service Bloc/Chirurgie, ou lié comme chirurgien /
 * assistant anesthésie / chirurgien autorisé sur un type d’opération.
 */
export async function doctorCanAccessOperationsMenu(doctorUserId: string | null | undefined) {
  const id = doctorUserId?.trim();
  if (!id) return false;

  const services = await resolveDoctorClinicServices(id);
  if (services?.all.some((service) => isRedundantWithGlobalOperationTab(service.name))) {
    return true;
  }

  const [asAuthorized, asLinkedOnType] = await Promise.all([
    prisma.interventionTypeSurgeon.findFirst({
      where: { userId: id },
      select: { interventionTypeId: true },
    }),
    prisma.interventionType.findFirst({
      where: {
        OR: [{ surgeonId: id }, { anesthesiologistId: id }],
      },
      select: { id: true },
    }),
  ]);

  return Boolean(asAuthorized || asLinkedOnType);
}
