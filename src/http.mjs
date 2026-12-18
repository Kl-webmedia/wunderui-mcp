/**
 * The WunderUI MCP server over Streamable HTTP, for a web route
 * (https://wunderui.com/mcp). Stateless: every request gets its own server, so
 * there is no session to keep and a license key never outlives its request.
 */

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { createServer } from "./server.mjs"

/** Any origin may call it: the answers do not depend on cookies, only on the key in the request. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, Mcp-Protocol-Version, Mcp-Session-Id",
}

/** `Authorization: Bearer <key>` of the request, or null. */
const bearerKey = (request) =>
  /^bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ??
  null

/** Answers one MCP request. `data` and `site` as in createServer. */
export async function handleMcpRequest(request, { data, site }) {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS })
  // a stateless server has nothing to push (GET) and no session to end (DELETE); the protocol answers both with 405
  if (request.method !== "POST")
    return new Response(null, {
      status: 405,
      headers: { ...CORS, Allow: "POST, OPTIONS" },
    })

  const server = createServer({
    data,
    site,
    licenseKey: bearerKey(request),
    // larger than a serverless response may be (4.5 MB on Vercel); it is served as https://wunderui.com/design.json
    fullJson: false,
    keySlot: "the Authorization header (Bearer <key>)",
    keyHint:
      "Connect with the header Authorization: Bearer <your WunderUI Pro key>",
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  try {
    const response = await transport.handleRequest(request)
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(CORS)) headers.set(name, value)
    headers.set("Cache-Control", "no-store")
    return new Response((await response.text()) || null, {
      status: response.status,
      headers,
    })
  } finally {
    await server.close()
  }
}
