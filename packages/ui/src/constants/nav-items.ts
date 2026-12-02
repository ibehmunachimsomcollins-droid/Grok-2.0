/**
 * Shared navigation item constants — Grok redesign.
 *
 * Stripped down to a simple mobile-first agent chat experience:
 * New Chat / Chat History / Agents / Settings.
 * Extra OwnPilot platform pages remain reachable by URL but are no longer
 * in the primary nav.
 */
import type React from 'react';
import {
  MessageSquare,
  History,
  Bot,
  Settings,
  UserCircle,
  Cpu,
  Server,
  Info,
  Sparkles,
  Lock,
} from '../components/icons';

export interface NavItem {
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}

export interface NavGroup {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  items: NavItem[];
  defaultOpen?: boolean;
  /** Optional badge text (e.g. "Beta") shown next to group label */
  badge?: string;
}

// Main navigation items — Grokbot style (simple)
export const mainItems: NavItem[] = [
  { to: '/', icon: MessageSquare, label: 'New Chat' },
  { to: '/history', icon: History, label: 'Chat History' },
  { to: '/agents', icon: Bot, label: 'Agents' },
  { to: '/settings', icon: Settings, label: 'Settings' },
];

// Grouped navigation — only essentials for the Grok redesign
// Credentials are server-managed (OPENAI_API_KEY etc on Render).
export const navGroups: NavGroup[] = [
  {
    id: 'settings',
    label: 'Settings',
    icon: Settings,
    items: [
      { to: '/settings/providers', icon: Server, label: 'Providers' },
      { to: '/settings/ai-models', icon: Cpu, label: 'AI Models' },
      { to: '/settings/model-routing', icon: Sparkles, label: 'Model Routing' },
      { to: '/settings/security', icon: Lock, label: 'Auth & Password' },
    ],
  },
];

// Bottom navigation items
export const bottomItems: NavItem[] = [
  { to: '/about', icon: Info, label: 'About' },
  { to: '/profile', icon: UserCircle, label: 'Profile' },
];

/** Flat array of every nav item for use in CustomizePage grid. */
export const ALL_NAV_ITEMS: NavItem[] = [
  ...mainItems,
  ...navGroups.flatMap((g) => g.items),
  ...bottomItems,
];

/** Lookup map: route path → NavItem (shared by Sidebar, HeaderItemsBar, etc.) */
export const NAV_ITEM_MAP = new Map<string, NavItem>(ALL_NAV_ITEMS.map((item) => [item.to, item]));
