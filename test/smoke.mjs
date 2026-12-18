/**
 * Starts the server over stdio with a real MCP client and calls every tool once.
 * Run: npm run smoke --workspace=@wunderui/mcp
 * Over HTTP: npm run smoke --workspace=@wunderui/mcp -- https://wunderui.com/mcp
 */

import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

const here = dirname(fileURLToPath(import.meta.url))
const entry = resolve(here, "../src/index.mjs")

const client = new Client({ name: "wunderui-smoke", version: "1.0.0" })
const url = process.argv[2]
await client.connect(
  url
    ? new StreamableHTTPClientTransport(new URL(url))
    : // pass the environment through, so WUNDERUI_SITE / WUNDERUI_LICENSE_KEY reach the server under test
      new StdioClientTransport({
        command: process.execPath,
        args: [entry],
        env: { ...process.env },
      })
)

const { tools } = await client.listTools()
console.log(`tools: ${tools.map((tool) => tool.name).join(", ")}`)

const calls = [
  ["get_library_info", {}],
  ["list_components", { category: "Charts" }],
  ["list_components", { query: "grid" }],
  ["get_component", { name: "data-grid" }],
  ["get_component", { name: "StatCard" }],
  ["get_component", { name: "nope" }],
  [
    "get_component",
    { name: "useToast" },
    ["signature", "returns", "/hooks/use-toast"],
  ],
  [
    "get_component",
    { name: "Button" },
    ["anatomy", "bestPractices", "themingVariables", "--primary"],
  ],
  ["get_tokens", { format: "css", theme: "light" }],
  ["get_tokens", { format: "tailwind" }],
  ["get_design_md", { section: "rules" }],
  ["list_templates", {}],
  ["get_starter", { kind: "dashboard" }],
  ["get_instructions", {}],
  ["list_skills", {}],
  ["get_skill", { name: "wunderui-token-check" }],
  ["get_skill", { name: "wunderui-motion-audit" }],
  ["get_block_source", { category: "app", block: "billing" }],
]

let failed = 0
for (const [name, args, expect = []] of calls) {
  try {
    const result = await client.callTool({ name, arguments: args })
    const body = result.content?.[0]?.text ?? ""
    if (!body.trim()) throw new Error("empty response")
    const missing = expect.filter((needle) => !body.includes(needle))
    if (missing.length)
      throw new Error(`missing in the answer: ${missing.join(", ")}`)
    console.log(
      `ok  ${name}(${JSON.stringify(args)}) → ${body.length} chars | ${body.slice(0, 90).replace(/\s+/g, " ")}…`
    )
  } catch (error) {
    failed += 1
    console.error(`FAIL ${name}(${JSON.stringify(args)}): ${error.message}`)
  }
}

const { resources } = await client.listResources()
const { resourceTemplates } = await client.listResourceTemplates()
console.log(
  `resources: ${resources.length} listed, ${resourceTemplates.length} template(s)`
)

const resourceChecks = [
  ["wunderui://design-md", "WunderUI"],
  // over HTTP design.json is a static file instead (see src/http.mjs)
  ...(url ? [] : [["wunderui://design-json", "components"]]),
  ["wunderui://tokens", "--primary"],
  ["wunderui://instructions", "WunderUI"],
  ["wunderui://components", "data-table"],
  ["wunderui://components/data-grid", "exports"],
]
for (const [uri, needle] of resourceChecks) {
  try {
    const { contents } = await client.readResource({ uri })
    const body = contents[0]?.text ?? ""
    if (!body.trim()) throw new Error("empty response")
    if (!body.includes(needle))
      throw new Error(`missing in the answer: ${needle}`)
    console.log(`ok  resource ${uri} → ${body.length} chars`)
  } catch (error) {
    failed += 1
    console.error(`FAIL resource ${uri}: ${error.message}`)
  }
}

await client.close()
console.log(
  failed === 0
    ? `\nAll ${calls.length} calls passed.`
    : `\n${failed} of ${calls.length} calls failed.`
)
process.exit(failed === 0 ? 0 : 1)
