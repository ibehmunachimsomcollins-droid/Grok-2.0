import { OwnPilotServerSection } from './McpServersPage.OwnPilotSection';

/**
 * Temporary page shell so Render builds succeed.
 * Full external MCP server management + OAuth Sign-in is restored next.
 * Backend OAuth: POST /api/v1/mcp/:id/oauth/start → open authorizationUrl.
 */
export function McpServersPage() {
  return (
    <div className="p-6 space-y-4">
      <h1 className="text-xl font-semibold text-text-primary dark:text-dark-text-primary">
        MCP Servers
      </h1>
      <p className="text-sm text-text-muted dark:text-dark-text-muted">
        External MCP server list is being restored. OwnPilot MCP status is below.
        OAuth API is live: POST /api/v1/mcp/:id/oauth/start then open the returned
        authorizationUrl in a browser.
      </p>
      <OwnPilotServerSection />
    </div>
  );
}
