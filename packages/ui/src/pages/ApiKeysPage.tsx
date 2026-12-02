/**
 * API Keys page — REMOVED.
 *
 * AI provider credentials are fully SERVER-MANAGED via environment variables
 * (e.g. OPENROUTER_API_KEY set on Render). There is no in-app API-key
 * configuration anywhere in the UI, so this page no longer exists. The route
 * `/settings/api-keys` redirects to `/settings/providers`, which shows which
 * providers the server already has credentials for.
 *
 * This stub keeps the module importable for any lingering dynamic imports
 * while guaranteeing no key-entry UI can be rendered from it.
 */

import { Navigate } from 'react-router';

export function ApiKeysPage() {
  return <Navigate to="/settings/providers" replace />;
}
