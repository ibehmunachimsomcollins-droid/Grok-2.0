/**
 * Grok 2.0 navigation — focused assistant experience.
 * Platform administration pages are intentionally excluded from the user UI.
 */
import type React from 'react';
import {
  MessageSquare,
  History,
  Settings,
  UserCircle,
  Info,
  Server,
  Puzzle,
  Layers,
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
  badge?: string;
}

export const mainItems: NavItem[] = [
  { to: '/', icon: MessageSquare, label: 'New Chat' },
  { to: '/history', icon: History, label: 'Chat History' },
  { to: '/agentic', icon: Layers, label: 'Task Queue' },
  { to: '/mcp-servers', icon: Server, label: 'MCP Servers' },
  { to: '/connected-apps', icon: Puzzle, label: 'Connected Apps' },
];

export const navGroups: NavGroup[] = [
  {
    id: 'settings',
    label: 'Settings',
    icon: Settings,
    items: [{ to: '/settings', icon: Settings, label: 'Settings' }],
  },
];

export const bottomItems: NavItem[] = [
  { to: '/about', icon: Info, label: 'About Grok 2.0' },
  { to: '/profile', icon: UserCircle, label: 'Profile' },
];

export const ALL_NAV_ITEMS: NavItem[] = [
  ...mainItems,
  ...navGroups.flatMap((group) => group.items),
  ...bottomItems,
];

export const NAV_ITEM_MAP = new Map<string, NavItem>(
  ALL_NAV_ITEMS.map((item) => [item.to, item])
);
