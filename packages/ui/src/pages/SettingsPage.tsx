/**
 * Settings Page — entry point for all settings routes.
 *
 * Credentials are server-managed: AI provider API keys live in backend
 * environment variables (e.g. OPENROUTER_API_KEY on Render) and are never
 * entered in this UI. This page redirects to the Providers settings page,
 * where users pick which server-configured provider/model to use.
 */
import { Navigate } from 'react-router';

export function SettingsPage() {
  return <Navigate to="/settings/providers" replace />;
}
