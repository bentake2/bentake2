const http = require("http")
const { decodeMcpResult, encodeMcpCall, mcpEndpointAllowed, mcpToolAllowed, recordsFromMcpResult } = require("../dist/mcp-client.js")

function post(url, body, session) {
  if (!mcpEndpointAllowed(url)) return Promise.resolve({ ok: false, errors: ["mcp endpoint is not a loopback synthetic server"] })
  return new Promise((resolve) => {
    const request = http.request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "mcp-protocol-version": "2025-06-18",
        ...(session ? { "mcp-session-id": session } : {}),
      },
    }, (response) => {
      const chunks = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => {
        const type = String(response.headers["content-type"] || "")
        if (type.indexOf("application/json") !== 0 && type.indexOf("application/json;") !== 0) {
          resolve({ ok: false, errors: ["mcp response is not json"] })
          return
        }
        const decoded = decodeMcpResult(Buffer.concat(chunks).toString("utf8"))
        if (!decoded.ok) {
          resolve({ ok: false, errors: [decoded.error] })
          return
        }
        resolve({ ok: true, errors: [], result: decoded.result, session: response.headers["mcp-session-id"] || session || "" })
      })
    })
    request.on("error", () => resolve({ ok: false, errors: ["mcp endpoint did not respond"] }))
    request.write(body)
    request.end()
  })
}

async function verifyLoopback(url) {
  const opened = await post(url, encodeMcpCall(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "sentinel", version: "0.3" },
  }))
  if (!opened.ok) return opened
  const listed = await post(url, encodeMcpCall(2, "tools/list", {}), opened.session)
  if (!listed.ok) return listed
  const tools = Array.isArray(listed.result.tools) ? listed.result.tools.map((item) => item && item.name).filter((name) => typeof name === "string") : []
  return { ok: true, errors: [], tools, readTools: tools.filter((name) => mcpToolAllowed(name)) }
}

async function callLoopback(url, tool, args) {
  if (!mcpToolAllowed(tool)) return { ok: false, errors: ["mcp tool is not read-only"], records: [] }
  const opened = await post(url, encodeMcpCall(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "sentinel", version: "0.3" },
  }))
  if (!opened.ok) return { ...opened, records: [] }
  const called = await post(url, encodeMcpCall(3, "tools/call", { name: tool, arguments: args || {} }), opened.session)
  if (!called.ok) return { ...called, records: [] }
  return { ok: true, errors: [], records: recordsFromMcpResult(called.result) }
}

module.exports = { verifyLoopback, callLoopback }
