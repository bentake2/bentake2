export const MCP_READ_TOOLS = ["slack_read_allowlisted_channel", "salesforce_read_case", "jira_read_issue"] as const

export interface McpEndpoint {
  catalog: "slack" | "slack-corporate-ai" | "salesforce-corporate-ai" | "atlassian" | "axon-jira"
  transport: "streamable-http"
  endpoint: string
  authentication: string
  independentClient: "not_registered"
  background: string
  liveReads: "disabled"
}

export const MCP_ENDPOINTS: McpEndpoint[] = [
  {
    catalog: "slack",
    transport: "streamable-http",
    endpoint: "https://mcp.slack.com/mcp",
    authentication: "Confidential OAuth with a Slack app the organization registers. Dynamic client registration is not offered. Refresh tokens are listed. Cursor's Slack app is not reused.",
    independentClient: "not_registered",
    background: "A refresh token can renew access only after that app is approved. This build does not store one.",
    liveReads: "disabled",
  },
  {
    catalog: "slack-corporate-ai",
    transport: "streamable-http",
    endpoint: "https://app-mcp-slack-prod-j6a1bj7j.azurewebsites.net/mcp",
    authentication: "Authorization code and PKCE through the corporate user service. Public client. Scope mcp:access. Refresh tokens are listed.",
    independentClient: "not_registered",
    background: "Refresh is advertised. Sentinel has no registered client and does not start a session.",
    liveReads: "disabled",
  },
  {
    catalog: "salesforce-corporate-ai",
    transport: "streamable-http",
    endpoint: "https://app-mcp-salesforce-prod-j6a1bj7j.azurewebsites.net/mcp",
    authentication: "Same corporate user service as the other corporate MCP servers. Scope mcp:access.",
    independentClient: "not_registered",
    background: "Refresh is advertised. No client is registered.",
    liveReads: "disabled",
  },
  {
    catalog: "axon-jira",
    transport: "streamable-http",
    endpoint: "https://app-mcp-jira-prod-j6a1bj7j.azurewebsites.net/mcp",
    authentication: "Same corporate user service. Scope mcp:access. The connector catalog also exposes write tools, which Sentinel does not call.",
    independentClient: "not_registered",
    background: "Refresh is advertised. No client is registered.",
    liveReads: "disabled",
  },
  {
    catalog: "atlassian",
    transport: "streamable-http",
    endpoint: "https://mcp.atlassian.com/v2/mcp",
    authentication: "OAuth 2.1 with PKCE. Dynamic client registration is advertised. Write scopes exist and are not used.",
    independentClient: "not_registered",
    background: "Refresh is advertised. No client is registered. The v1 endpoint is not used.",
    liveReads: "disabled",
  },
]

export function mcpEndpointAllowed(value: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return parsed.protocol === "http:" && parsed.hostname === "127.0.0.1" && parsed.username === "" && parsed.password === ""
}

export function mcpToolAllowed(name: string): boolean {
  return (MCP_READ_TOOLS as readonly string[]).indexOf(name) !== -1
}

export function encodeMcpCall(id: number, method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params })
}

export function decodeMcpResult(body: string): { ok: true; result: Record<string, unknown> } | { ok: false; error: string } {
  let parsed: { jsonrpc?: string; result?: Record<string, unknown>; error?: { message?: string } }
  try {
    parsed = JSON.parse(body) as { jsonrpc?: string; result?: Record<string, unknown>; error?: { message?: string } }
  } catch {
    return { ok: false, error: "mcp response is not json" }
  }
  if (!parsed || parsed.jsonrpc !== "2.0") return { ok: false, error: "mcp response is not json-rpc" }
  if (parsed.error) return { ok: false, error: parsed.error.message || "mcp request failed" }
  if (!parsed.result || typeof parsed.result !== "object") return { ok: false, error: "mcp result is missing" }
  return { ok: true, result: parsed.result }
}

export function recordsFromMcpResult(result: Record<string, unknown>): { sourceId: string; agencyId: string; text: string; sourceAt: string }[] {
  const content = Array.isArray(result.content) ? result.content : []
  const text = content.map((item) => (item && typeof item === "object" && (item as { text?: unknown }).text) || "").join("")
  let parsed: { records?: { sourceId?: unknown; agencyId?: unknown; text?: unknown; sourceAt?: unknown }[] }
  try {
    parsed = JSON.parse(text) as { records?: { sourceId?: unknown; agencyId?: unknown; text?: unknown; sourceAt?: unknown }[] }
  } catch {
    return []
  }
  const rows = Array.isArray(parsed.records) ? parsed.records : []
  return rows.filter((row) => typeof row.sourceId === "string" && typeof row.agencyId === "string" && typeof row.text === "string" && typeof row.sourceAt === "string") as { sourceId: string; agencyId: string; text: string; sourceAt: string }[]
}
