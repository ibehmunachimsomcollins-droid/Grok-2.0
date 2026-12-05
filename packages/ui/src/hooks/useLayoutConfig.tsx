/**
 * useLayoutConfig — manages layout presentation preferences.
 *
 * Controls header zone configuration, display modes, and future sidebar options.
 * Uses Context so all consumers share state. LayoutConfigProvider must wrap the tree.
 *
 * Storage: localStorage[STORAGE_KEYS.LAYOUT_CONFIG] as LayoutConfig.
 * Version field enables forward-compatible migrations.
 *
 * Trust boundary: localStorage stores untyped JSON. Migration code treats old
 * versions as partial layout drafts, then validates or completes them before
 * returning the current LayoutConfig shape.
 */
import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';
import { STORAGE_KEYS } from '../constants/storage-keys';
import {
  type LayoutConfig,
  type HeaderItemDisplayMode,
  type HeaderZoneId,
  type HeaderZoneEntry,
  type HeaderZoneConfig,
  type CustomGroup,
  type SidebarWidth,
  type SidebarSectionConfig,
  type SidebarPinnedConfig,
  DEFAULT_LAYOUT_CONFIG,
  DEFAULT_SIDEBAR_SECTIONS,
  LAYOUT_CONFIG_VERSION,
  CORE_SECTION_IDS,
  SECTION_DEFAULT_STYLES,
} from '../types/layout-config';

// --- Validation & Migration ---

const VALID_DISPLAY_MODES = ['icon', 'icon-text', 'text'];
const VALID_ZONE_IDS: HeaderZoneId[] = ['left', 'center', 'right'];
const EMPTY_ZONE: HeaderZoneConfig = { entries: [], displayMode: 'icon' };
type LayoutConfigDraft = Partial<LayoutConfig> & Record<string, unknown>;

function asLayoutConfigDraft(obj: Record<string, unknown>): LayoutConfigDraft {
  return obj as LayoutConfigDraft;
}

function completeLayoutConfig(config: LayoutConfigDraft): LayoutConfig {
  return {
    ...DEFAULT_LAYOUT_CONFIG,
    ...config,
    version: LAYOUT_CONFIG_VERSION,
    header: config.header ?? DEFAULT_LAYOUT_CONFIG.header,
    sidebar: {
      ...DEFAULT_LAYOUT_CONFIG.sidebar,
      ...config.sidebar,
      sections: config.sidebar?.sections ?? DEFAULT_LAYOUT_CONFIG.sidebar.sections,
    },
    customGroups: config.customGroups ?? DEFAULT_LAYOUT_CONFIG.customGroups,
  };
}

function isValidZoneEntry(v: unknown): v is HeaderZoneEntry {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Record<string, unknown>;
  if (obj.type === 'item') return typeof obj.path === 'string';
  if (obj.type === 'group') {
    return (
      typeof obj.id === 'string' &&
      typeof obj.label === 'string' &&
      Array.isArray(obj.items) &&
      obj.items.every((x: unknown) => typeof x === 'string')
    );
  }
  if (obj.type === 'widget') return typeof obj.widgetId === 'string';
  return false;
}

function isValidZoneConfig(v: unknown): v is HeaderZoneConfig {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Record<string, unknown>;
  if (!Array.isArray(obj.entries)) return false;
  if (!VALID_DISPLAY_MODES.includes(obj.displayMode as string)) return false;
  return obj.entries.every(isValidZoneEntry);
}

const VALID_SIDEBAR_WIDTHS = ['narrow', 'default', 'wide'];

function isValidSidebarSection(v: unknown): v is SidebarSectionConfig {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Record<string, unknown>;
  return typeof obj.id === 'string' && typeof obj.order === 'number';
}

function isValidPinnedConfig(v: unknown): v is SidebarPinnedConfig {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Record<string, unknown>;
  if (obj.type === 'item') return typeof obj.path === 'string';
  if (obj.type === 'group') {
    return (
      typeof obj.id === 'string' &&
      typeof obj.label === 'string' &&
      Array.isArray(obj.items) &&
      obj.items.every((x: unknown) => typeof x === 'string')
    );
  }
  return false;
}

function isValidConfig(v: unknown): v is LayoutConfig {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Record<string, unknown>;
  if (typeof obj.version !== 'number') return false;
  if (!obj.header || typeof obj.header !== 'object') return false;
  const h = obj.header as Record<string, unknown>;
  if (!VALID_DISPLAY_MODES.includes(h.itemDisplayMode as string)) return false;
  if (!h.zones || typeof h.zones !== 'object') return false;
  const zones = h.zones as Record<string, unknown>;
  if (!VALID_ZONE_IDS.every((id) => isValidZoneConfig(zones[id]))) return false;
  if (!Array.isArray(obj.customGroups)) return false;
  // V4+: validate sidebar
  if (obj.sidebar && typeof obj.sidebar === 'object') {
    const s = obj.sidebar as Record<string, unknown>;
    if (!VALID_SIDEBAR_WIDTHS.includes(s.width as string)) return false;
    if (s.sections !== undefined) {
      if (!Array.isArray(s.sections) || !s.sections.every(isValidSidebarSection)) return false;
    }
    if (s.pinnedItems !== undefined) {
      if (!Array.isArray(s.pinnedItems) || !s.pinnedItems.every(isValidPinnedConfig)) return false;
    }
  }
  return true;
}

function migrateConfig(raw: unknown): LayoutConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_LAYOUT_CONFIG;
  const obj = raw as Record<string, unknown>;

  // V1 → V2: add zones from old flat headerItems
  if (typeof obj.version === 'number' && obj.version < 2) {
    const h = (obj.header as Record<string, unknown>) || {};
    const displayMode = VALID_DISPLAY_MODES.includes(h.itemDisplayMode as string)
      ? (h.itemDisplayMode as HeaderItemDisplayMode)
      : 'icon';

    return {
      ...DEFAULT_LAYOUT_CONFIG,
      version: LAYOUT_CONFIG_VERSION,
      header: {
        itemDisplayMode: displayMode,
        zones: {
          left: { entries: [], displayMode },
          center: { entries: [], displayMode },
          right: { entries: [], displayMode },
        },
      },
    };
  }

  // V2 → V3: add customGroups array
  if (typeof obj.version === 'number' && obj.version === 2) {
    return migrateConfig({
      ...asLayoutConfigDraft(obj),
      version: 3,
      customGroups: [],
    });
  }

  // V3 → V4+: add sidebar sections + width (recursive to apply further migrations)
  if (typeof obj.version === 'number' && obj.version === 3) {
    return migrateConfig({
      ...asLayoutConfigDraft(obj),
      version: 4,
      sidebar: {
        width: 'default' as const,
        sections: [...DEFAULT_SIDEBAR_SECTIONS],
      },
    });
  }

  // V4 → V5: add 21 new data sections (hidden by default, preserving user's existing prefs)
  // Note: V5 sections had `visible` field — V5→V6 migration strips it below
  if (typeof obj.version === 'number' && obj.version === 4) {
    // First migrate to V5 format, then chain to V5→V6
    const config = asLayoutConfigDraft(obj);
    const existingSections = (config.sidebar?.sections ?? []).filter((s) => s.id !== 'footer');
    return migrateConfig({
      ...config,
      version: 5, // will chain to V5→V6
      sidebar: {
        ...config.sidebar,
        sections: existingSections,
      },
    });
  }

  // V5 → V6: remove `visible` field, keep only visible sections (add/remove pattern)
  if (typeof obj.version === 'number' && obj.version === 5) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = (config.sidebar?.sections ?? []) as (SidebarSectionConfig & {
      visible?: boolean;
    })[];
    // Keep sections that were visible (or core sections that must always exist)
    const keptSections = oldSections
      .filter((s) => s.visible === true || s.visible === undefined || CORE_SECTION_IDS.has(s.id))
      .map(({ visible: _, ...rest }, idx) => ({ ...rest, order: idx }));
    // Ensure core sections exist (in case of corrupted config)
    const keptIds = new Set(keptSections.map((s) => s.id));
    const missingCore = DEFAULT_SIDEBAR_SECTIONS.filter(
      (s) => CORE_SECTION_IDS.has(s.id) && !keptIds.has(s.id)
    );
    // Full reindex to ensure contiguous 0-based order (no gaps)
    const allSections = [...keptSections, ...missingCore].map((s, i) => ({ ...s, order: i }));
    return migrateConfig({
      ...config,
      version: 6, // chain to V6→V7
      sidebar: {
        ...config.sidebar,
        sections: allSections,
      },
    });
  }

  // V6 → V7: convert pinned items to nav item sections, remove 'pinned' section, drop pinnedItems field
  if (typeof obj.version === 'number' && obj.version === 6) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];

    // Read pinned items from either config.sidebar.pinnedItems or old localStorage key
    let pinnedPaths: string[] = [];
    const sidebarObj = config.sidebar as Record<string, unknown> | undefined;
    const configPinned = sidebarObj?.pinnedItems;
    if (Array.isArray(configPinned)) {
      pinnedPaths = configPinned
        .filter((c: SidebarPinnedConfig) => c.type === 'item')
        .map((c: SidebarPinnedConfig) => (c.type === 'item' ? c.path : ''));
    }
    // Fallback: old localStorage key
    if (pinnedPaths.length === 0) {
      try {
        const raw = localStorage.getItem('ownpilot-sidebar-pinned');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            if (parsed.length > 0 && typeof parsed[0] === 'string') {
              pinnedPaths = parsed;
            } else if (parsed.every(isValidPinnedConfig)) {
              pinnedPaths = parsed
                .filter((c: SidebarPinnedConfig) => c.type === 'item')
                .map((c: SidebarPinnedConfig) => (c.type === 'item' ? c.path : ''));
            }
          }
        }
      } catch {
        /* ignore */
      }
    }
    // Default if nothing found
    if (pinnedPaths.length === 0) pinnedPaths = ['/', '/dashboard'];

    // Remove 'pinned' section, convert pinned paths to nav item sections at the top
    const withoutPinned = oldSections.filter((s) => s.id !== 'pinned');
    const existingIds = new Set(withoutPinned.map((s) => s.id));
    const navSections: SidebarSectionConfig[] = pinnedPaths
      .filter((p) => !existingIds.has(p))
      .map((path, i) => ({ id: path, order: i }));
    const reindexed = [...navSections, ...withoutPinned].map((s, i) => ({ ...s, order: i }));

    // Clean up old localStorage key
    try {
      localStorage.removeItem('ownpilot-sidebar-pinned');
    } catch {
      /* ignore */
    }

    return migrateConfig({
      ...config,
      version: 7, // chain to V7→V8 so claws sections get promoted
      sidebar: {
        width: config.sidebar?.width ?? 'default',
        sections: reindexed,
      },
    });
  }

  // V7 → V8: promote /claws nav link + claws accordion to user configs that
  // haven't seen them yet. The unified Claw runtime became the headline
  // autonomous-agent surface (plan editing, queue-intent, reset-failures,
  // live event watch) — previously it was reachable only via Customize,
  // making the entire surface invisible to existing users. Migration is
  // additive: existing pinned items are preserved, sections only inserted
  // if missing.
  if (typeof obj.version === 'number' && obj.version === 7) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    const additions: SidebarSectionConfig[] = [];
    if (!existingIds.has('/claws')) additions.push({ id: '/claws', order: 0 });
    if (!existingIds.has('claws')) additions.push({ id: 'claws', order: 0, style: 'accordion' });
    if (additions.length === 0) {
      // Chain to V8→V9 even when nothing to add
      return migrateConfig({ ...config, version: 8 });
    }
    // Insert /claws nav link right after /dashboard (or at the front if no
    // /dashboard exists), and the live claws accordion at the end.
    const dashboardIdx = oldSections.findIndex((s) => s.id === '/dashboard');
    const navAddition = additions.find((s) => s.id === '/claws');
    const accordionAddition = additions.find((s) => s.id === 'claws');
    const next: SidebarSectionConfig[] = [];
    oldSections.forEach((s, i) => {
      next.push(s);
      if (navAddition && i === dashboardIdx) next.push(navAddition);
    });
    if (navAddition && dashboardIdx === -1) next.unshift(navAddition);
    if (accordionAddition) next.push(accordionAddition);
    return migrateConfig({
      ...config,
      version: 8, // chain to V8→V9 so mission-control is also promoted
      sidebar: {
        ...config.sidebar,
        width: config.sidebar?.width ?? 'default',
        sections: next.map((s, i) => ({ ...s, order: i })),
      },
    });
  }

  // V8 → V9: promote /mission-control nav link to user configs. Mission
  // Control is the single-pane fleet operator view (claws + escalations +
  // activity feed) — making it the headline operator surface, so it needs
  // to be visible by default just like /claws was promoted in V7→V8.
  if (typeof obj.version === 'number' && obj.version === 8) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    if (existingIds.has('/mission-control')) {
      return migrateConfig({ ...config, version: 9 });
    }
    // Insert /mission-control right after /dashboard, or at the very top
    // if no /dashboard exists in the user's config.
    const dashboardIdx = oldSections.findIndex((s) => s.id === '/dashboard');
    const newEntry: SidebarSectionConfig = { id: '/mission-control', order: 0 };
    const next: SidebarSectionConfig[] = [];
    if (dashboardIdx === -1) next.push(newEntry);
    oldSections.forEach((s, i) => {
      next.push(s);
      if (i === dashboardIdx) next.push(newEntry);
    });
    // Chain to V9→V10 so all migrations run in a single load
    return migrateConfig({
      ...config,
      version: 9,
      sidebar: {
        ...config.sidebar,
        width: config.sidebar?.width ?? 'default',
        sections: next.map((s, i) => ({ ...s, order: i })),
      },
    });
  }

  // V9 → V10: promote /agentic nav link + agentic-executions accordion.
  // The unified Agentic Capability Layer (task execution across claws,
  // coding agents, workflows, triggers, channels, etc.) is the headline
  // autonomous-task surface — needs to be visible by default.
  if (typeof obj.version === 'number' && obj.version === 9) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    const additions: SidebarSectionConfig[] = [];
    if (!existingIds.has('/agentic')) additions.push({ id: '/agentic', order: 0 });
    if (!existingIds.has('agentic-executions'))
      additions.push({ id: 'agentic-executions', order: 0, style: 'accordion' });
    if (additions.length === 0) {
      // Chain to V10→V11 even when nothing to add
      return migrateConfig({ ...config, version: 10 });
    }
    // Insert /agentic nav link right after /mission-control (or /dashboard
    // if mission-control doesn't exist), and agentic-executions at the end.
    const afterTarget = oldSections.findIndex(
      (s) => s.id === '/mission-control' || s.id === '/dashboard'
    );
    const navAddition = additions.find((s) => s.id === '/agentic');
    const accordionAddition = additions.find((s) => s.id === 'agentic-executions');
    const next: SidebarSectionConfig[] = [];
    oldSections.forEach((s, i) => {
      next.push(s);
      if (navAddition && i === afterTarget) next.push(navAddition);
    });
    if (navAddition && afterTarget === -1) next.unshift(navAddition);
    if (accordionAddition) next.push(accordionAddition);
    // Chain to V10→V11 so both migrations happen in a single load
    return migrateConfig({
      ...config,
      version: 10,
      sidebar: {
        ...config.sidebar,
        width: config.sidebar?.width ?? 'default',
        sections: next.map((s, i) => ({ ...s, order: i })),
      },
    });
  }

  // V10 → V11: promote /agentic nav link + agentic-executions accordion.
  // Catches users who got version 10 without the sections due to a missing
  // migration step in the previous fix (version was bumped prematurely).
  if (typeof obj.version === 'number' && obj.version === 10) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    const additions: SidebarSectionConfig[] = [];
    if (!existingIds.has('/agentic')) additions.push({ id: '/agentic', order: 0 });
    if (!existingIds.has('agentic-executions'))
      additions.push({ id: 'agentic-executions', order: 0, style: 'accordion' });
    if (additions.length === 0) {
      return completeLayoutConfig(config);
    }
    const next: SidebarSectionConfig[] = [...oldSections];
    // Insert /agentic nav link right after /mission-control or /dashboard
    const afterTarget = oldSections.findIndex(
      (s) => s.id === '/mission-control' || s.id === '/dashboard'
    );
    const navAddition = additions.find((s) => s.id === '/agentic');
    const accordionAddition = additions.find((s) => s.id === 'agentic-executions');
    if (navAddition) {
      if (afterTarget >= 0) next.splice(afterTarget + 1, 0, navAddition);
      else next.unshift(navAddition);
    }
    if (accordionAddition) next.push(accordionAddition);
    return completeLayoutConfig({
      ...config,
      sidebar: {
        ...config.sidebar,
        width: config.sidebar?.width ?? 'default',
        sections: next.map((s, i) => ({ ...s, order: i })),
      },
    });
  }

  // Current-version configs can still be incomplete when a previous migration
  // bumped the version before all promoted sidebar sections were persisted.
  if (obj.version === LAYOUT_CONFIG_VERSION && isValidConfig(obj)) {
    const config = asLayoutConfigDraft(obj);
    let sections = [...(config.sidebar?.sections ?? [])];
    const hasPinned = sections.some((section) => section.id === 'pinned');
    // Remove legacy structural sections before repairing the current config.
    sections = sections.filter((section) => section.id !== 'pinned' && section.id !== 'footer');
    if (hasPinned) {
      const existingIds = new Set(sections.map((section) => section.id));
      const defaultNavItems = ['/', '/dashboard']
        .filter((id) => !existingIds.has(id))
        .map((id, order) => ({ id, order }));
      sections = [...defaultNavItems, ...sections];
    }
    const ids = new Set(sections.map((section) => section.id));
    const additions: SidebarSectionConfig[] = [];
    if (!ids.has('/agentic')) additions.push({ id: '/agentic', order: 0 });
    if (!ids.has('agentic-executions')) {
      additions.push({ id: 'agentic-executions', order: 0, style: 'accordion' });
    }
    if (additions.length > 0) {
      const next = [...sections];
      const anchor = next.findIndex(
        (section) => section.id === '/mission-control' || section.id === '/dashboard'
      );
      const navLink = additions.find((section) => section.id === '/agentic');
      const executions = additions.find((section) => section.id === 'agentic-executions');
      if (navLink) {
        if (anchor >= 0) next.splice(anchor + 1, 0, navLink);
        else next.unshift(navLink);
      }
      if (executions) next.push(executions);
      return completeLayoutConfig({
        ...config,
        sidebar: {
          ...config.sidebar,
          width: config.sidebar?.width ?? 'default',
          sections: next.map((section, order) => ({ ...section, order })),
        },
      });
    }
  }

  if (isValidConfig(obj)) {
    // Strip leftover 'footer' and 'pinned' sections from old configs
    const config: LayoutConfig = { ...obj, version: LAYOUT_CONFIG_VERSION };
    if (config.sidebar?.sections) {
      const hasPinned = config.sidebar.sections.some((s) => s.id === 'pinned');
      const hasFooter = config.sidebar.sections.some((s) => s.id === 'footer');
      if (hasPinned || hasFooter) {
        // If 'pinned' exists, convert to nav item sections
        let sections = config.sidebar.sections.filter(
          (s) => s.id !== 'footer' && s.id !== 'pinned'
        );
        if (hasPinned) {
          // Add default nav items if not already present
          const ids = new Set(sections.map((s) => s.id));
          const defaults = ['/', '/dashboard'].filter((p) => !ids.has(p));
          sections = [...defaults.map((id, i) => ({ id, order: i })), ...sections].map((s, i) => ({
            ...s,
            order: i,
          }));
        }
        config.sidebar = { ...config.sidebar, sections };
      }
    }
    return config;
  }
  return DEFAULT_LAYOUT_CONFIG;
}

function readConfig(): LayoutConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.LAYOUT_CONFIG);
    if (raw) {
      const parsed = JSON.parse(raw);
      const config = migrateConfig(parsed);
      // Persist migrations and repairs immediately so a reload cannot leave an
      // older version number or incomplete promoted sections in storage.
      localStorage.setItem(STORAGE_KEYS.LAYOUT_CONFIG, JSON.stringify(config));
      return config;
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_LAYOUT_CONFIG;
}

// --- Context ---

interface LayoutConfigContextValue {
  config: LayoutConfig;
  setConfig: (next: LayoutConfig | ((prev: LayoutConfig) => LayoutConfig)) => void;
  resetToDefaults: () => void;
  getZone: (zoneId: HeaderZoneId) => HeaderZoneConfig;
  setZoneDisplayMode: (zoneId: HeaderZoneId, mode: HeaderItemDisplayMode) => void;
  setZoneEntries: (zoneId: HeaderZoneId, entries: HeaderZoneEntry[]) => void;
  addZoneEntry: (zoneId: HeaderZoneId, entry: HeaderZoneEntry) => void;
  removeZoneEntry: (zoneId: HeaderZoneId, index: number) => void;
  getSidebarSections: () => SidebarSectionConfig[];
  setSidebarSections: (sections: SidebarSectionConfig[]) => void;
  addSidebarSection: (section: SidebarSectionConfig | string) => void;
  removeSidebarSection: (id: string) => void;
  reorderSidebarSections: {
    (sections: SidebarSectionConfig[]): void;
    (fromIndex: number, toIndex: number): void;
  };
  toggleSidebarSectionStyle: (id: string) => void;
  setSidebarWidth: (width: SidebarWidth) => void;
  setHeaderDisplayMode: (mode: HeaderItemDisplayMode) => void;
  addCustomGroup: {
    (group: CustomGroup): CustomGroup;
    (label: string, items: string[]): CustomGroup;
  };
  removeCustomGroup: (id: string) => void;
  updateCustomGroup: {
    (id: string, updates: Partial<CustomGroup>): void;
    (id: string, label: string, items: string[]): void;
  };
}

const LayoutConfigContext = createContext<LayoutConfigContextValue | null>(null);

export function LayoutConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfigState] = useState<LayoutConfig>(() => readConfig());

  const setConfig = useCallback((next: LayoutConfig | ((prev: LayoutConfig) => LayoutConfig)) => {
    setConfigState((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      const final = { ...resolved, version: LAYOUT_CONFIG_VERSION };
      try {
        localStorage.setItem(STORAGE_KEYS.LAYOUT_CONFIG, JSON.stringify(final));
      } catch {
        /* ignore */
      }
      return final;
    });
  }, []);

  const resetToDefaults = useCallback(() => {
    setConfig(DEFAULT_LAYOUT_CONFIG);
  }, [setConfig]);

  const getZone = useCallback(
    (zoneId: HeaderZoneId) => config.header.zones[zoneId] ?? EMPTY_ZONE,
    [config]
  );

  const setZoneDisplayMode = useCallback(
    (zoneId: HeaderZoneId, mode: HeaderItemDisplayMode) => {
      setConfig((prev) => ({
        ...prev,
        header: {
          ...prev.header,
          zones: {
            ...prev.header.zones,
            [zoneId]: { ...prev.header.zones[zoneId], displayMode: mode },
          },
        },
      }));
    },
    [setConfig]
  );

  const setZoneEntries = useCallback(
    (zoneId: HeaderZoneId, entries: HeaderZoneEntry[]) => {
      setConfig((prev) => ({
        ...prev,
        header: {
          ...prev.header,
          zones: {
            ...prev.header.zones,
            [zoneId]: { ...prev.header.zones[zoneId], entries },
          },
        },
      }));
    },
    [setConfig]
  );

  const addZoneEntry = useCallback(
    (zoneId: HeaderZoneId, entry: HeaderZoneEntry) => {
      setConfig((prev) => {
        const zone = prev.header.zones[zoneId] ?? EMPTY_ZONE;
        return {
          ...prev,
          header: {
            ...prev.header,
            zones: {
              ...prev.header.zones,
              [zoneId]: { ...zone, entries: [...zone.entries, entry] },
            },
          },
        };
      });
    },
    [setConfig]
  );

  const removeZoneEntry = useCallback(
    (zoneId: HeaderZoneId, index: number) => {
      setConfig((prev) => {
        const zone = prev.header.zones[zoneId] ?? EMPTY_ZONE;
        return {
          ...prev,
          header: {
            ...prev.header,
            zones: {
              ...prev.header.zones,
              [zoneId]: {
                ...zone,
                entries: zone.entries.filter((_, i) => i !== index),
              },
            },
          },
        };
      });
    },
    [setConfig]
  );

  const getSidebarSections = useCallback(() => config.sidebar.sections, [config]);

  const setSidebarSections = useCallback(
    (sections: SidebarSectionConfig[]) => {
      setConfig((prev) => ({
        ...prev,
        sidebar: { ...prev.sidebar, sections },
      }));
    },
    [setConfig]
  );

  const addSidebarSection = useCallback(
    (sectionOrId: SidebarSectionConfig | string) => {
      setConfig((prev) => {
        const id = typeof sectionOrId === 'string' ? sectionOrId : sectionOrId.id;
        if (prev.sidebar.sections.some((section) => section.id === id)) return prev;

        const section: SidebarSectionConfig =
          typeof sectionOrId === 'string'
            ? {
                id: sectionOrId,
                order: prev.sidebar.sections.length,
                style: SECTION_DEFAULT_STYLES[sectionOrId] ?? 'accordion',
              }
            : { ...sectionOrId, order: prev.sidebar.sections.length };

        return {
          ...prev,
          sidebar: {
            ...prev.sidebar,
            sections: [...prev.sidebar.sections, section],
          },
        };
      });
    },
    [setConfig]
  );

  const removeSidebarSection = useCallback(
    (id: string) => {
      if (CORE_SECTION_IDS.has(id)) return;
      setConfig((prev) => ({
        ...prev,
        sidebar: {
          ...prev.sidebar,
          sections: prev.sidebar.sections
            .filter((section) => section.id !== id)
            .map((section, order) => ({ ...section, order })),
        },
      }));
    },
    [setConfig]
  );

  const reorderSidebarSections = useCallback(
    (sectionsOrFromIndex: SidebarSectionConfig[] | number, toIndex?: number) => {
      setConfig((prev) => {
        let sections: SidebarSectionConfig[];
        if (Array.isArray(sectionsOrFromIndex)) {
          sections = sectionsOrFromIndex;
        } else {
          sections = [...prev.sidebar.sections];
          const [moved] = sections.splice(sectionsOrFromIndex, 1);
          if (moved && toIndex !== undefined) {
            sections.splice(Math.max(0, Math.min(toIndex, sections.length)), 0, moved);
          }
        }
        return {
          ...prev,
          sidebar: {
            ...prev.sidebar,
            sections: sections.map((section, order) => ({ ...section, order })),
          },
        };
      });
    },
    [setConfig]
  );

  const toggleSidebarSectionStyle = useCallback(
    (id: string) => {
      setConfig((prev) => ({
        ...prev,
        sidebar: {
          ...prev.sidebar,
          sections: prev.sidebar.sections.map((s) =>
            s.id === id
              ? { ...s, style: s.style === 'accordion' ? 'flat' : 'accordion' }
              : s
          ),
        },
      }));
    },
    [setConfig]
  );

  const setSidebarWidth = useCallback(
    (width: SidebarWidth) => {
      setConfig((prev) => ({
        ...prev,
        sidebar: { ...prev.sidebar, width },
      }));
    },
    [setConfig]
  );

  const setHeaderDisplayMode = useCallback(
    (mode: HeaderItemDisplayMode) => {
      setConfig((prev) => ({
        ...prev,
        header: {
          ...prev.header,
          itemDisplayMode: mode,
          zones: {
            left: { ...prev.header.zones.left, displayMode: mode },
            center: { ...prev.header.zones.center, displayMode: mode },
            right: { ...prev.header.zones.right, displayMode: mode },
          },
        },
      }));
    },
    [setConfig]
  );

  const addCustomGroup = useCallback(
    (groupOrLabel: CustomGroup | string, items: string[] = []) => {
      const group: CustomGroup =
        typeof groupOrLabel === 'string'
          ? {
              id: `custom-${Date.now()}`,
              label: groupOrLabel,
              items: [...items],
            }
          : groupOrLabel;

      setConfig((prev) => ({
        ...prev,
        customGroups: [...prev.customGroups, group],
      }));
      return group;
    },
    [setConfig]
  );

  const removeCustomGroup = useCallback(
    (id: string) => {
      setConfig((prev) => ({
        ...prev,
        customGroups: prev.customGroups.filter((g) => g.id !== id),
      }));
    },
    [setConfig]
  );

  const updateCustomGroup = useCallback(
    (
      id: string,
      updatesOrLabel: Partial<CustomGroup> | string,
      items?: string[]
    ) => {
      const updates: Partial<CustomGroup> =
        typeof updatesOrLabel === 'string'
          ? { label: updatesOrLabel, ...(items ? { items: [...items] } : {}) }
          : updatesOrLabel;

      setConfig((prev) => ({
        ...prev,
        customGroups: prev.customGroups.map((group) =>
          group.id === id ? { ...group, ...updates } : group
        ),
      }));
    },
    [setConfig]
  );

  return (
    <LayoutConfigContext.Provider
      value={{
        config,
        setConfig,
        resetToDefaults,
        getZone,
        setZoneDisplayMode,
        setZoneEntries,
        addZoneEntry,
        removeZoneEntry,
        getSidebarSections,
        setSidebarSections,
        addSidebarSection,
        removeSidebarSection,
        reorderSidebarSections,
        toggleSidebarSectionStyle,
        setSidebarWidth,
        setHeaderDisplayMode,
        addCustomGroup,
        removeCustomGroup,
        updateCustomGroup,
      }}
    >
      {children}
    </LayoutConfigContext.Provider>
  );
}

export function useLayoutConfig(): LayoutConfigContextValue {
  const ctx = useContext(LayoutConfigContext);
  if (!ctx) {
    throw new Error('useLayoutConfig must be used within a LayoutConfigProvider');
  }
  return ctx;
}
