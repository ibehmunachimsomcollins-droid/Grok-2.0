/**
 * API Keys page — retired.
 *
 * AI provider credentials are fully server-managed: API keys live in backend
 * environment variables (e.g. OPENROUTER_API_KEY on Render) and are never
 * entered, stored, or displayed in this UI. Visitors of this legacy route are
 * redirected to the Providers settings page, where they pick which
 * server-configured provider/model to use.
 */
import { Navigate } from 'react-router';

export function ApiKeysPage() {
  return <Navigate to="/settings/providers" replace />;
}
