# Orbit Private MCP Provider

A standalone Streamable HTTP MCP gateway for Orbit/OwnPilot. It exposes Orbit's four dynamic meta-tools and forwards tool calls to Orbit's existing REST-backed MCP tool-call endpoint. It does not duplicate Orbit's tool registry.

## Environment

- `ORBIT_API_URL`: Base URL of the deployed Orbit gateway, without a trailing slash.
- `ORBIT_API_KEY`: Orbit API key.
- `ORBIT_API_AUTH_HEADER`: Optional; defaults to `Authorization`.
- `ORBIT_API_AUTH_PREFIX`: Optional; defaults to `Bearer `. Set to an empty string if Orbit expects a raw key.
- `MCP_ACCESS_TOKEN`: Long random secret used by ChatGPT to authenticate to this provider.
- `PORT`: Render supplies this automatically; local default is `10000`.

## Endpoints

- `GET /health`: unauthenticated health check.
- `POST /mcp`: MCP Streamable HTTP endpoint (Bearer token required).
- `GET /mcp`, `DELETE /mcp`: session SSE and termination (Bearer token required).

## Render

Create a Docker web service from this repository using:
- Dockerfile: `orbit-mcp-provider/Dockerfile`
- Docker context: repository root
- Health check path: `/health`
- Environment variables: configure the five variables above in Render's secret environment settings.

Do not commit API keys or the MCP access token. Keep the provider private by using a high-entropy token and sharing the ChatGPT plugin only with the intended workspace.
