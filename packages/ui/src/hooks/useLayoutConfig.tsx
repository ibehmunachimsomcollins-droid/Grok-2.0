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
  if (typeof obj.version === 'number' && obj.version === 4) {
    const config = asLayoutConfigDraft(obj);
    const existingSections = (config.sidebar?.sections ?? []).filter((s) => s.id !== 'footer');
    return migrateConfig({
      ...config,
      version: 5,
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
    const keptSections = oldSections
      .filter((s) => s.visible === true || s.visible === undefined || CORE_SECTION_IDS.has(s.id))
      .map(({ visible: _, ...rest }, idx) => ({ ...rest, order: idx }));
    const keptIds = new Set(keptSections.map((s) => s.id));
    const missingCore = DEFAULT_SIDEBAR_SECTIONS.filter(
      (s) => CORE_SECTION_IDS.has(s.id) && !keptIds.has(s.id)
    );
    const allSections = [...keptSections, ...missingCore].map((s, i) => ({ ...s, order: i }));
    return migrateConfig({
      ...config,
      version: 6,
      sidebar: {
        ...config.sidebar,
        sections: allSections,
      },
    });
  }

  // V6 → V7: convert pinned items to nav item sections, remove 'pinned' section
  if (typeof obj.version === 'number' && obj.version === 6) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    let pinnedPaths: string[] = [];
    const sidebarObj = config.sidebar as Record<string, unknown> | undefined;
    const configPinned = sidebarObj?.pinnedItems;
    if (Array.isArray(configPinned)) {
      pinnedPaths = configPinned
        .filter((c: SidebarPinnedConfig) => c.type === 'item')
        .map((c: SidebarPinnedConfig) => (c.type === 'item' ? c.path : ''));
    }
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
    if (pinnedPaths.length === 0) pinnedPaths = ['/', '/dashboard'];

    const withoutPinned = oldSections.filter((s) => s.id !== 'pinned');
    const existingIds = new Set(withoutPinned.map((s) => s.id));
    const navSections: SidebarSectionConfig[] = pinnedPaths
      .filter((p) => !existingIds.has(p))
      .map((path, i) => ({ id: path, order: i }));
    const reindexed = [...navSections, ...withoutPinned].map((s, i) => ({ ...s, order: i }));

    try {
      localStorage.removeItem('ownpilot-sidebar-pinned');
    } catch {
      /* ignore */
    }

    return migrateConfig({
      ...config,
      version: 7,
      sidebar: {
        width: config.sidebar?.width ?? 'default',
        sections: reindexed,
      },
    });
  }

  // V7 → V8
  if (typeof obj.version === 'number' && obj.version === 7) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    const additions: SidebarSectionConfig[] = [];
    if (!existingIds.has('/claws')) additions.push({ id: '/claws', order: 0 });
    if (!existingIds.has('claws')) additions.push({ id: 'claws', order: 0, style: 'accordion' });
    if (additions.length === 0) {
      return migrateConfig({ ...config, version: 8 });
    }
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
      version: 8,
      sidebar: {
        ...config.sidebar,
        width: config.sidebar?.width ?? 'default',
        sections: next.map((s, i) => ({ ...s, order: i })),
      },
    });
  }

  // V8 → V9
  if (typeof obj.version === 'number' && obj.version === 8) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    if (existingIds.has('/mission-control')) {
      return migrateConfig({ ...config, version: 9 });
    }
    const dashboardIdx = oldSections.findIndex((s) => s.id === '/dashboard');
    const newEntry: SidebarSectionConfig = { id: '/mission-control', order: 0 };
    const next: SidebarSectionConfig[] = [];
    if (dashboardIdx === -1) next.push(newEntry);
    oldSections.forEach((s, i) => {
      next.push(s);
      if (i === dashboardIdx) next.push(newEntry);
    });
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

  // V9 → V10
  if (typeof obj.version === 'number' && obj.version === 9) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    const additions: SidebarSectionConfig[] = [];
    if (!existingIds.has('/agentic')) additions.push({ id: '/agentic', order: 0 });
    if (!existingIds.has('agentic-executions'))
      additions.push({ id: 'agentic-executions', order: 0, style: 'accordion' });
    if (additions.length === 0) {
      return migrateConfig({ ...config, version: 10 });
    }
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

  // V10 → V11
  if (typeof obj.version === 'number' && obj.version === 10) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];
    const existingIds = new Set(oldSections.map((s) => s.id));
    const additions: SidebarSectionConfig[] = [];
    if (!existingIds.has('/agentic')) additions.push({ id: '/agentic', order: 0 });
    if (!existingIds.has('agentic-executions'))
      additions.push({ id: 'agentic-executions', order: 0, style: 'accordion' });
    if (additions.length === 0) {
      return migrateConfig({ ...config, version: 11 });
    }
    const next: SidebarSectionConfig[] = [...oldSections];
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
    return migrateConfig({
      ...config,
      version: 11,
      sidebar: {
        ...config.sidebar,
        width: config.sidebar?.width ?? 'default',
        sections: next.map((s, i) => ({ ...s, order: i })),
      },
    });
  }

  // V11 → V12: HARD CLEAN of flooded Task Queue / duplicate sections.
  // Previous AI sessions polluted localStorage with dozens of "Task Queue"
  // entries. Force a clean default sidebar with a single collapsible
  // Task Queue (agentic-executions) accordion.
  if (typeof obj.version === 'number' && obj.version === 11) {
    const config = asLayoutConfigDraft(obj);
    const oldSections = config.sidebar?.sections ?? [];

    // Detect pollution: more than 25 sections OR many duplicate ids
    const idCounts = new Map<string, number>();
    for (const s of oldSections) {
      idCounts.set(s.id, (idCounts.get(s.id) || 0) + 1);
    }
    const hasDuplicates = Array.from(idCounts.values()).some((c) => c > 1);
    const isPolluted = oldSections.length > 25 || hasDuplicates;

    if (isPolluted) {
      // Full reset to clean defaults (preserves nothing polluted)
      return completeLayoutConfig({
        ...config,
        version: 12,
        sidebar: {
          width: config.sidebar?.width ?? 'default',
          sections: [...DEFAULT_SIDEBAR_SECTIONS],
        },
      });
    }

    // Even if not heavily polluted, force accordion style on Task Queue sections
    // and dedupe by id
    const seen = new Set<string>();
    const cleaned: SidebarSectionConfig[] = [];
    for (const s of oldSections) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      const style =
        s.id === 'agentic-executions' || s.id === 'tasks' || SECTION_DEFAULT_STYLES[s.id]
          ? 'accordion'
          : s.style;
      cleaned.push({ ...s, style });
    }

    // Ensure the single Task Queue accordion exists
    if (!seen.has('agentic-executions')) {
      cleaned.push({ id: 'agentic-executions', order: cleaned.length, style: 'accordion' });
    }

    return completeLayoutConfig({
      ...config,
      version: 12,
      sidebar: {
        width: config.sidebar?.width ?? 'default',
        sections: cleaned.map((s, i) => ({ ...s, order: i })),
      },
    });
  }

  if (isValidConfig(obj)) {
    // Already at current version or higher — still apply a safety dedupe
    const config: LayoutConfig = { ...obj, version: LAYOUT_CONFIG_VERSION };
    if (config.sidebar?.sections) {
      const hasPinned = config.sidebar.sections.some((s) => s.id === 'pinned');
      const hasFooter = config.sidebar.sections.some((s) => s.id === 'footer');
      let sections = config.sidebar.sections.filter(
        (s) => s.id !== 'footer' && s.id !== 'pinned'
      );

      // Safety: remove exact id duplicates that somehow survived
      const seen = new Set<string>();
      sections = sections.filter((s) => {
        if (seen.has(s.id)) return false;
        seen.add(s.id);
        return true;
      });

      if (hasPinned) {
        const ids = new Set(sections.map((s) => s.id));
        const defaults = ['/', '/dashboard'].filter((p) => !ids.has(p));
        sections = [...defaults.map((id, i) => ({ id, order: i })), ...sections].map((s, i) => ({
          ...s,
          order: i,
        }));
      }
      config.sidebar = { ...config.sidebar, sections: sections.map((s, i) => ({ ...s, order: i })) };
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
      if (isValidConfig(parsed) && parsed.version === LAYOUT_CONFIG_VERSION) {
        // Already current — still run a light safety pass
        return migrateConfig(parsed);
      }
      return migrateConfig(parsed);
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

  return (
    <LayoutConfigContext.Provider value={{ config, setConfig, resetToDefaults }}>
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
