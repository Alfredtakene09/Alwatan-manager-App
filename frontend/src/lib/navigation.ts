import type { Component } from 'vue'
import {
  Stethoscope,
  LayoutDashboard,
  PillBottle,
  BedDouble,
  Settings,
  Users,
  FlaskConical,
  UserRound,
  UserCheck,
  ClipboardList,
  CheckCircle2,
  Clock,
  Receipt,
  FileText,
  Scissors,
  FolderOpen,
  Banknote,
  Coins,
  ShoppingCart,
  Tags,
  Package,
  History,
  BarChart3,
  BellRing,
  Building2,
  Warehouse,
  Hospital,
  Plus,
  Handshake,
  Wallet,
} from '@lucide/vue'
import type { AppUserRole } from './roles'
import { canAccessModule, canManageLabStock, canManagePharmacyCatalog, PHARMACY_MANAGEMENT_ROLES } from './roles'
import { isUiActionAllowed } from './ui-actions'
import {
  EXAM_CATALOG_KIND_CONFIG,
  findExamCatalogKindFromPath,
  isExamCatalogKindPath,
  examCatalogKindRoute,
} from './exam-catalog-kinds'

export type NavChildItem = {
  to?: string
  label: string
  icon: Component
  module: string
  description?: string
  badgeKey?: 'depenses' | 'salaires' | 'caisse'
  /** Catégories / fournisseurs pharmacie — admin & gestionnaire uniquement */
  pharmacyCatalog?: boolean
  /** Stock laboratoire — gestionnaire & Direction uniquement */
  labStock?: boolean
  /** Action UI granulaire (onglet Boutons) — masque l’entrée si décochée. */
  uiAction?: string
  /** Si défini, n’afficher que pour ces rôles (en plus du module). */
  roles?: AppUserRole[]
  children?: NavChildItem[]
}

export type NavItem = {
  to?: string
  label: string
  icon: Component
  module: string
  description?: string
  primary?: boolean
  badgeKey?: 'depenses' | 'salaires' | 'caisse'
  /** Catégories / fournisseurs pharmacie — admin & gestionnaire uniquement */
  pharmacyCatalog?: boolean
  labStock?: boolean
  /** Action UI granulaire (onglet Boutons) — masque l’entrée si décochée. */
  uiAction?: string
  /** Si défini, n’afficher que pour ces rôles (en plus du module). */
  roles?: AppUserRole[]
  /** MEDECIN : visible seulement si lié au bloc / chirurgie / types d’opération. */
  doctorOperations?: boolean
  children?: NavChildItem[]
}

export function hasNavChildren(item: NavItem): item is NavItem & { children: NavChildItem[] } {
  return Boolean(item.children?.length)
}

export function hasNavChildChildren(
  child: NavChildItem,
): child is NavChildItem & { children: NavChildItem[] } {
  return Boolean(child.children?.length)
}

export type NavSection = {
  label?: string
  items: NavItem[]
  /** Ancre la section en bas de la barre latérale (ex. Paramètres). */
  pinnedBottom?: boolean
}

export type NavConfig = {
  sidebarTitle: string
  sections: NavSection[]
}

const pharmacyManagementRoles: AppUserRole[] = PHARMACY_MANAGEMENT_ROLES

const pharmacyNavChildren: NavChildItem[] = [
  {
    to: '/pharmacie/tableau-de-bord',
    label: 'Tableau de bord',
    icon: LayoutDashboard,
    module: 'pharmacie',
    description: 'Stats ventes, stock et ordonnances — distinct du tableau de bord clinique',
  },
  {
    to: '/pharmacie/caisse',
    label: 'Caisse',
    icon: ShoppingCart,
    module: 'pharmacie',
    description: 'Catalogue, panier et vente au comptoir',
  },
  {
    to: '/pharmacie/categories',
    label: 'Catégories',
    icon: Tags,
    module: 'pharmacie',
    pharmacyCatalog: true,
    roles: pharmacyManagementRoles,
    description: 'Organisation du catalogue',
  },
  {
    to: '/pharmacie/produits',
    label: 'Produits',
    icon: Package,
    module: 'pharmacie',
    description: 'Prix, stock et références',
  },
  {
    to: '/pharmacie/ventes',
    label: 'Ventes',
    icon: History,
    module: 'pharmacie',
    description: 'Historique des ventes',
  },
  {
    to: '/pharmacie/rapports',
    label: 'Rapports',
    icon: BarChart3,
    module: 'pharmacie',
    roles: pharmacyManagementRoles,
    description: 'Synthèse et statistiques',
  },
  {
    to: '/pharmacie/alertes',
    label: 'Alertes',
    icon: BellRing,
    module: 'pharmacie',
    description: 'Stocks bas et péremption',
  },
  {
    to: '/pharmacie/fournisseurs',
    label: 'Fournisseurs',
    icon: Building2,
    module: 'pharmacie',
    pharmacyCatalog: true,
    roles: pharmacyManagementRoles,
    description: 'Contacts fournisseurs',
  },
]

const logisticsNavChildren: NavChildItem[] = [
  {
    to: '/logistique/articles',
    label: 'Articles',
    icon: Package,
    module: 'logistique',
    description: 'Catalogue des consommables et matériel',
  },
  {
    to: '/logistique/categories',
    label: 'Catégories',
    icon: Tags,
    module: 'logistique',
    description: 'Classement du stock',
  },
  {
    to: '/logistique/fournisseurs',
    label: 'Fournisseurs',
    icon: Building2,
    module: 'logistique',
    description: 'Partenaires d’approvisionnement',
  },
  {
    to: '/logistique/alertes',
    label: 'Alertes',
    icon: BellRing,
    module: 'logistique',
    description: 'Stocks bas et péremption',
  },
  {
    to: '/logistique/rapports',
    label: 'Rapports',
    icon: BarChart3,
    module: 'logistique',
    description: 'Valeur du stock et statistiques',
  },
]

const laboratoireNavChildren: NavChildItem[] = [
  {
    to: '/laboratoire',
    label: 'Analyses en attente',
    icon: FlaskConical,
    module: 'laboratoire',
    description: "File d'attente des analyses",
  },
  {
    to: '/laboratoire/termines',
    label: 'Examens terminés',
    icon: CheckCircle2,
    module: 'laboratoire',
    description: 'Patients dont les analyses sont clôturées',
  },
  {
    to: '/laboratoire/formulaires',
    label: 'Formulaires de résultats',
    icon: ClipboardList,
    module: 'laboratoire',
    description: 'Créer et modifier les formulaires de résultats',
    uiAction: 'lab.result_forms',
  },
  {
    to: '/laboratoire/stock',
    label: 'Stock laboratoire',
    icon: Package,
    module: 'laboratoire',
    description: 'Réactifs et consommables — gestionnaire & direction',
    labStock: true,
  },
]

const logistiqueNav: NavSection[] = [
  {
    items: [
      {
        to: '/logistique/tableau-de-bord',
        label: 'Tableau de bord',
        icon: LayoutDashboard,
        module: 'logistique',
        primary: true,
      },
      ...logisticsNavChildren.map((item) => ({ ...item })),
    ],
  },
]

const hospitalisationNavChildren: NavChildItem[] = [
  {
    to: '/hospitalisation?tab=plan',
    label: 'Plan des salles',
    icon: LayoutDashboard,
    module: 'hospitalisation',
    description: 'Occupation des salles en temps réel',
  },
]

const receptionNav: NavSection[] = [
  {
    items: [
      {
        to: '/reception',
        label: 'Enregistrement',
        icon: UserRound,
        module: 'reception',
        primary: true,
      },
      {
        label: 'Patients',
        icon: Users,
        module: 'reception',
        children: [
          {
            to: '/reception/patient-externe',
            label: 'Patient externe',
            icon: FlaskConical,
            module: 'reception',
            description: 'Examens sans consultation',
          },
          {
            to: '/reception/patient-personnel',
            label: 'Personnel',
            icon: UserCheck,
            module: 'reception',
            description: 'Réduction sur le parcours — recommandé par le personnel',
          },
          {
            to: '/reception/patient-ong',
            label: 'ONG / Partenaire',
            icon: Handshake,
            module: 'reception',
            description: 'Patients pris en charge par une ONG ou un partenaire',
          },
        ],
      },
      {
        to: '/reception/operations',
        label: 'Opérations',
        icon: Scissors,
        module: 'reception',
        description: 'Enregistré par et état du paiement',
      },
      {
        label: 'Paiement examens',
        icon: Banknote,
        module: 'reception',
        children: [
          {
            to: '/reception/en-attente-paiement',
            label: 'En attente de paiement',
            icon: Clock,
            module: 'reception',
            description: 'Examens prescrits à encaisser',
          },
          {
            to: '/reception/examens-payes',
            label: 'Examens payés',
            icon: CheckCircle2,
            module: 'reception',
          },
          {
            to: '/reception/examens-payes/reclamations',
            label: 'Réclamations',
            icon: ClipboardList,
            module: 'reception',
          },
        ],
      },
      {
        label: 'Laboratoire',
        icon: FlaskConical,
        module: 'reception',
        description: 'Examens en attente ou déjà terminés au laboratoire',
        children: [
          {
            to: '/reception/laboratoire?tab=attente',
            label: 'En attente',
            icon: Clock,
            module: 'reception',
            description: 'Examens payés, pas encore saisis au laboratoire',
          },
          {
            to: '/reception/laboratoire?tab=termines',
            label: 'Terminés',
            icon: CheckCircle2,
            module: 'reception',
            description: 'Résultats déjà enregistrés — lecture seule',
          },
        ],
      },
      {
        label: 'Hospitalisation',
        icon: BedDouble,
        module: 'hospitalisation',
        description: 'Attribution des salles et hospitalisations',
        to: '/reception?tab=hospitalized',
        children: hospitalisationNavChildren.flatMap((item) =>
          item.to
            ? [{ ...item, to: item.to.replace('/hospitalisation', '/reception') }]
            : [],
        ),
      },
    ],
  },
]

const medecinNav: NavSection[] = [
  {
    items: [
      {
        to: '/consultation',
        label: 'Consultation',
        icon: Stethoscope,
        module: 'consultation',
        description: 'Patients assignés ou transférés',
        primary: true,
      },
      {
        to: '/medecin/deja-consulte',
        label: 'Déjà consulté',
        icon: CheckCircle2,
        module: 'consultation',
        description: 'Patients déjà vus',
      },
      {
        to: '/medecin/labs-attente',
        label: 'En attente de labos',
        icon: FlaskConical,
        module: 'consultation',
        description: 'Analyses en cours',
      },
      {
        to: '/medecin/labs-resultats',
        label: 'Résultats de labos',
        icon: ClipboardList,
        module: 'consultation',
        description: 'Résultats disponibles',
      },
      {
        to: '/medecin/operations',
        label: 'Mes opérations',
        icon: Scissors,
        module: 'consultation',
        description: 'Suivi et règlement de votre part',
        doctorOperations: true,
      },
      {
        to: '/dossier-patient',
        label: 'Dossiers patients',
        icon: FolderOpen,
        module: 'dossier-patient',
        description: 'Vos patients — suivi et historique',
      },
    ],
  },
]

/**
 * Menu Direction d’origine (avant fusion admin) — conservé à l’identique.
 * Employés, utilisateurs, types d’examen, etc.
 */
const directionOperationalNav: NavSection[] = [
  {
    items: [
      {
        to: '/dashboard',
        label: 'Tableau de board',
        icon: LayoutDashboard,
        module: 'dashboard',
        description: 'Vue d’ensemble de la clinique — finances, caisses et supervision',
      },
      {
        to: '/reception',
        label: 'Enregistrement',
        icon: UserRound,
        module: 'reception',
        primary: true,
      },
      {
        label: 'Patients',
        icon: Users,
        module: 'reception',
        children: [
          {
            to: '/reception/patient-externe',
            label: 'Patient externe',
            icon: FlaskConical,
            module: 'reception',
          },
          {
            to: '/reception/patient-personnel',
            label: 'Personnel',
            icon: UserCheck,
            module: 'reception',
          },
          {
            to: '/reception/patient-ong',
            label: 'ONG / Partenaire',
            icon: Handshake,
            module: 'reception',
            description: 'Patients pris en charge par une ONG ou un partenaire',
          },
        ],
      },
      {
        to: '/reception/operations',
        label: 'Opérations',
        icon: Scissors,
        module: 'reception',
        description: 'Enregistré par et état du paiement',
      },
      {
        label: 'Paiement examens',
        icon: FlaskConical,
        module: 'comptabilite',
        uiAction: 'comptabilite.exam_payments',
        children: [
          {
            to: '/comptabilite/examens-payes',
            label: 'Examens payés',
            icon: CheckCircle2,
            module: 'comptabilite',
            uiAction: 'comptabilite.exam_payments',
          },
          {
            to: '/comptabilite/examens-payes/reclamations',
            label: 'Réclamations',
            icon: ClipboardList,
            module: 'comptabilite',
            uiAction: 'comptabilite.exam_payments',
          },
          {
            to: '/comptabilite/en-attente-paiement',
            label: 'Examens en attente de paiement',
            icon: Plus,
            module: 'comptabilite',
            description: 'Examens prescrits à encaisser',
            uiAction: 'comptabilite.exam_payments',
          },
        ],
      },
      {
        label: 'Comptabilité',
        icon: Receipt,
        module: 'comptabilite',
        children: [
          {
            to: '/comptabilite/factures',
            label: 'Factures',
            icon: FileText,
            module: 'comptabilite',
            description: 'Facture unique par parcours patient',
          },
          {
            to: '/gestionnaire/caisse',
            label: 'Caisse & décaissement',
            icon: Wallet,
            module: 'gestionnaire',
            badgeKey: 'caisse',
            uiAction: 'comptabilite.decaissement',
          },
          {
            to: '/admin/depenses',
            label: 'Gestion des dépenses',
            icon: Receipt,
            module: 'admin',
            badgeKey: 'depenses',
            uiAction: 'comptabilite.depenses',
          },
          {
            to: '/admin/salaires',
            label: 'Salaires & paie',
            icon: Coins,
            module: 'admin',
            badgeKey: 'salaires',
            uiAction: 'comptabilite.salaires',
          },
        ],
      },
      {
        label: 'Suivi hospitalier',
        icon: BedDouble,
        module: 'reception',
        children: [
          {
            to: '/dossier-patient',
            label: 'Dossiers patients',
            icon: FolderOpen,
            module: 'dossier-patient',
            description: 'Patients consultés par les médecins',
            roles: ['ADMIN'],
          },
          {
            to: '/reception/operations-effectuees',
            label: 'Opérations effectuées',
            icon: CheckCircle2,
            module: 'reception',
            description: 'Enregistré par et état du paiement',
          },
          {
            to: '/hospitalisation?tab=hospitalized',
            label: 'Hospitalisation',
            icon: BedDouble,
            module: 'hospitalisation',
          },
          {
            to: '/bloc-salles',
            label: 'Bloc & salles',
            icon: Scissors,
            module: 'bloc-salles',
            description: 'Salles occupées — VIP 20 000 et simple 5 000',
            uiAction: 'hospitalisation.rooms',
          },
        ],
      },
    ],
  },
]

/** Paramètres Clinique — réglages restants (infos, employés, comptes). */
const parametresChildren = [
  {
    to: '/admin/parametres/clinique',
    label: 'Infos clinique',
    icon: Hospital,
    module: 'admin',
    roles: ['ADMIN', 'COMPTABLE'] as AppUserRole[],
    description: 'Nom, adresse, contact et infos fiscales pour les impressions',
  },
  {
    to: '/admin/employes',
    label: 'Employés',
    icon: UserRound,
    module: 'utilisateurs',
  },
  {
    to: '/admin/utilisateurs',
    label: 'Utilisateurs',
    icon: Users,
    module: 'user-accounts',
  },
]

/** Modules admin ajoutés à la Direction (sans dupliquer le menu d’origine). */
const directionAdminNav: NavSection[] = [
  {
    label: 'Clinique',
    items: [
      {
        label: 'Supervision',
        icon: Stethoscope,
        module: 'consultation',
        description: 'Lecture seule — activité du jour',
        children: [
          {
            to: '/consultation',
            label: 'File de consultation',
            icon: Stethoscope,
            module: 'consultation',
          },
          {
            to: '/dossier-patient',
            label: 'Dossiers patients',
            icon: FolderOpen,
            module: 'dossier-patient',
            roles: ['ADMIN'],
          },
          {
            to: '/hospitalisation?tab=hospitalized',
            label: 'Hospitalisation',
            icon: BedDouble,
            module: 'hospitalisation',
          },
        ],
      },
      {
        label: 'Pharmacie',
        icon: PillBottle,
        module: 'pharmacie',
        children: pharmacyNavChildren,
      },
      {
        label: 'Logistique',
        icon: Warehouse,
        module: 'logistique',
        children: logisticsNavChildren,
      },
      {
        label: 'Laboratoire',
        icon: FlaskConical,
        module: 'laboratoire',
        children: laboratoireNavChildren,
      },
      {
        label: 'Catalogue',
        icon: Tags,
        module: 'comptabilite',
        description: 'Services, types d’examen et types d’opération',
        children: [
          {
            to: '/admin/services',
            label: 'Services',
            icon: Building2,
            module: 'utilisateurs',
            uiAction: 'catalog.services',
          },
          {
            to: '/comptabilite/types-examen/examen',
            label: "Types d'examen",
            icon: FlaskConical,
            module: 'comptabilite',
            uiAction: 'catalog.exam_types',
          },
          {
            to: '/comptabilite/types-examen/operation',
            label: 'Types opérations',
            icon: Scissors,
            module: 'comptabilite',
            description: 'Types d’opération, tarifs et parts médecins',
            uiAction: 'catalog.operation_types',
          },
        ],
      },
      {
        label: 'Paramètres',
        icon: Settings,
        module: 'admin',
        children: [...parametresChildren],
      },
    ],
  },
]

/** Direction & Gestionnaire = opérationnel + modules admin. */
const directionNav: NavSection[] = [
  ...directionOperationalNav,
  ...directionAdminNav,
]

const soignantNav: NavSection[] = [
  {
    items: [
      { to: '/bloc-salles/tableau-de-bord', label: 'Tableau de bord', icon: LayoutDashboard, module: 'bloc-salles', primary: true },
      {
        to: '/bloc-salles',
        label: 'Bloc & Salles',
        icon: BedDouble,
        module: 'bloc-salles',
        uiAction: 'hospitalisation.rooms',
      },
    ],
  },
]

const pharmacienNav: NavSection[] = [
  {
    items: [
      {
        to: '/pharmacie/caisse',
        label: 'Caisse',
        icon: ShoppingCart,
        module: 'pharmacie',
        description: 'Catalogue, panier et vente au comptoir',
        primary: true,
      },
      {
        to: '/pharmacie/tableau-de-bord',
        label: 'Tableau de bord',
        icon: LayoutDashboard,
        module: 'pharmacie',
      },
      ...pharmacyNavChildren
        .filter((item) => item.to !== '/pharmacie/caisse' && item.to !== '/pharmacie/tableau-de-bord')
        .map((item) => ({ ...item })),
    ],
  },
]

const laborantinNav: NavSection[] = [
  {
    items: [
      {
        to: '/laboratoire',
        label: 'Analyses en attente',
        icon: FlaskConical,
        module: 'laboratoire',
        description: 'File d\'attente des analyses',
        primary: true,
      },
      ...laboratoireNavChildren
        .filter((item) => item.to !== '/laboratoire')
        .map((item) => ({ ...item })),
    ],
  },
]

const NAV_BY_ROLE: Partial<Record<AppUserRole, NavSection[]>> = {
  ADMIN: directionNav,
  /** Même menu que Direction — droits et vues unifiés. */
  GESTIONNAIRE: directionNav,
  RECEPTIONNISTE: receptionNav,
  MEDECIN: medecinNav,
  COMPTABLE: directionNav,
  SOIGNANT: soignantNav,
  PHARMACIEN: pharmacienNav,
  GESTIONNAIRE_PHARMACIE: pharmacienNav,
  LABORANTIN: laborantinNav,
  LOGISTIQUE: logistiqueNav,
}

const SIDEBAR_TITLES: Record<AppUserRole, string> = {
  ADMIN: 'Direction',
  GESTIONNAIRE: 'Direction',
  RECEPTIONNISTE: 'Réception',
  MEDECIN: 'Espace médecin',
  COMPTABLE: 'Direction',
  SOIGNANT: 'Soins',
  PHARMACIEN: 'Pharmacie',
  GESTIONNAIRE_PHARMACIE: 'Pharmacie',
  LABORANTIN: 'Laboratoire',
  LOGISTIQUE: 'Logistique',
}

function filterNavChild(
  child: NavChildItem,
  role: AppUserRole,
  options?: { showDoctorOperations?: boolean; hiddenUiActions?: string[] },
): NavChildItem | null {
  const navUser = { role, hiddenUiActions: options?.hiddenUiActions }
  if (child.roles && !child.roles.includes(role)) return null
  if (child.uiAction && !isUiActionAllowed(navUser, child.uiAction)) return null
  if (hasNavChildChildren(child)) {
    const children = child.children
      .map((nested) => filterNavChild(nested, role, options))
      .filter((nested): nested is NavChildItem => nested !== null)
    if (!children.length) return null
    if (child.labStock) {
      if (!canManageLabStock(role) || !isUiActionAllowed(navUser, 'lab.stock')) return null
      return { ...child, children }
    }
    if (child.pharmacyCatalog && (!canManagePharmacyCatalog(role) || !isUiActionAllowed(navUser, 'pharmacie.catalog'))) {
      return null
    }
    if (!canAccessModule(role, child.module)) return null
    return { ...child, children }
  }
  if (!child.to) return null
  if (child.labStock) {
    return canManageLabStock(role) && isUiActionAllowed(navUser, 'lab.stock') ? child : null
  }
  if (child.pharmacyCatalog && (!canManagePharmacyCatalog(role) || !isUiActionAllowed(navUser, 'pharmacie.catalog'))) {
    return null
  }
  if (!canAccessModule(role, child.module)) return null
  return child
}

function filterNavItem(
  item: NavItem,
  role: AppUserRole,
  options?: { showDoctorOperations?: boolean; hiddenUiActions?: string[] },
): NavItem | null {
  const navUser = { role, hiddenUiActions: options?.hiddenUiActions }
  if (item.doctorOperations && !options?.showDoctorOperations) return null
  if (item.roles && !item.roles.includes(role)) return null
  if (item.uiAction && !isUiActionAllowed(navUser, item.uiAction)) return null
  if (hasNavChildren(item)) {
    const children = item.children
      .map((child) => filterNavChild(child, role, options))
      .filter((child): child is NavChildItem => child !== null)
    if (!children.length) return null
    if (item.labStock) {
      if (!canManageLabStock(role) || !isUiActionAllowed(navUser, 'lab.stock')) return null
      return { ...item, children }
    }
    if (item.pharmacyCatalog && (!canManagePharmacyCatalog(role) || !isUiActionAllowed(navUser, 'pharmacie.catalog'))) {
      return null
    }
    if (!canAccessModule(role, item.module)) return null
    return { ...item, children }
  }
  if (!item.to) return null
  if (item.labStock) {
    return canManageLabStock(role) && isUiActionAllowed(navUser, 'lab.stock') ? item : null
  }
  if (item.pharmacyCatalog && (!canManagePharmacyCatalog(role) || !isUiActionAllowed(navUser, 'pharmacie.catalog'))) {
    return null
  }
  if (!canAccessModule(role, item.module)) return null
  return item
}

function filterSections(
  sections: NavSection[],
  role: AppUserRole,
  options?: { showDoctorOperations?: boolean; hiddenUiActions?: string[] },
): NavSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items
        .map((item) => filterNavItem(item, role, options))
        .filter((item): item is NavItem => item !== null),
    }))
    .filter((section) => section.items.length > 0)
}

export function getNavigation(
  role: AppUserRole,
  options?: { showDoctorOperations?: boolean; hiddenUiActions?: string[] },
): NavConfig {
  const sections = filterSections(NAV_BY_ROLE[role] ?? [], role, options)
  return {
    sidebarTitle: SIDEBAR_TITLES[role],
    sections,
  }
}

const allNavItems: NavItem[] = [
  ...directionNav,
  ...receptionNav,
  ...medecinNav,
  ...soignantNav,
  ...pharmacienNav,
  ...laborantinNav,
  ...logistiqueNav,
].flatMap((s) => s.items)

function flattenNavChildLinks(children: NavChildItem[]): NavChildItem[] {
  return children.flatMap((child) => {
    if (hasNavChildChildren(child)) return flattenNavChildLinks(child.children)
    if (child.to) return [child]
    return []
  })
}

const allNavLinks: NavChildItem[] = allNavItems.flatMap((item) => {
  if (hasNavChildren(item)) return flattenNavChildLinks(item.children)
  if (item.to) {
    return [
      {
        to: item.to,
        label: item.label,
        icon: item.icon,
        module: item.module,
        description: item.description,
      },
    ]
  }
  return []
})

function navChildMatchesPath(path: string, child: NavChildItem): boolean {
  if (hasNavChildChildren(child)) {
    return child.children.some((nested) => navChildMatchesPath(path, nested))
  }
  return child.to ? isNavItemActive(path, child.to) : false
}

export function isNavChildGroupActive(path: string, child: NavChildItem): boolean {
  if (!hasNavChildChildren(child)) return false
  return child.children.some((nested) => navChildMatchesPath(path, nested))
}

export function findNavLabel(path: string, role: AppUserRole): string | undefined {
  const examKind = findExamCatalogKindFromPath(path)
  if (examKind) return EXAM_CATALOG_KIND_CONFIG[examKind].label

  function findInChildren(children: NavChildItem[]): string | undefined {
    for (const child of children) {
      if (hasNavChildChildren(child)) {
        const nested = findInChildren(child.children)
        if (nested) return nested
        continue
      }
      if (child.to && isNavItemActive(path, child.to)) return child.label
    }
    return undefined
  }

  for (const section of getNavigation(role).sections) {
    for (const item of section.items) {
      if (item.to && isNavItemActive(path, item.to)) return item.label
      if (hasNavChildren(item)) {
        const match = findInChildren(item.children)
        if (match) return match
      }
    }
  }
  return allNavLinks.find((item) => item.to && isNavItemActive(path, item.to))?.label
}

export function isNavGroupActive(path: string, item: NavItem): boolean {
  if (!hasNavChildren(item)) return false
  return item.children.some((child) => navChildMatchesPath(path, child))
}

function splitNavHref(href: string): { path: string; search: string } {
  const q = href.indexOf('?')
  if (q === -1) return { path: href, search: '' }
  return { path: href.slice(0, q), search: href.slice(q + 1) }
}

function hospitalisationTabFromSearch(search: string): 'plan' | 'hospitalized' | null {
  const tab = new URLSearchParams(search).get('tab')
  if (tab === 'plan' || tab === 'hospitalized') return tab
  if (tab === 'hospitaliser' || tab === 'queue') return 'hospitalized'
  return null
}

function isHospitalisationHostPath(path: string): boolean {
  return path === '/hospitalisation' || path === '/reception'
}

export function isNavItemActive(current: string, itemTo: string): boolean {
  const currentHref = splitNavHref(current)
  const itemHref = splitNavHref(itemTo)
  const path = currentHref.path
  const itemPath = itemHref.path
  const itemHospTab = isHospitalisationHostPath(itemPath)
    ? hospitalisationTabFromSearch(itemHref.search)
    : null
  const currentHospTab = hospitalisationTabFromSearch(currentHref.search)
  if (itemHospTab) {
    if (path !== itemPath) return false
    if (path === '/hospitalisation') {
      return (currentHospTab ?? 'hospitalized') === itemHospTab
    }
    return currentHospTab === itemHospTab
  }

  if (itemPath === '/reception') {
    return path === '/reception' && !currentHospTab
  }

  if (path === itemPath) return true
  if (itemPath === examCatalogKindRoute('examen') && isExamCatalogKindPath(path)) return true
  if (itemPath === '/dashboard' || itemPath === '/reception') return false
  // Sous-routes dédiées (ex. réclamations) sans activer le parent « Examens payés ».
  if (
    (itemPath === '/reception/examens-payes' || itemPath === '/comptabilite/examens-payes') &&
    path.startsWith(`${itemPath}/`)
  ) {
    return false
  }
  if (itemPath === '/admin/employes' && path.startsWith('/admin/employes/')) {
    return false
  }
  return path.startsWith(`${itemPath}/`)
}
