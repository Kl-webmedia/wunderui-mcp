/**
 * The WunderUI MCP server: every tool and resource, without a transport.
 * index.mjs serves it over stdio (npx wunderui-mcp), http.mjs over HTTP
 * (https://wunderui.com/mcp).
 */

import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

/* ------------------------------------------------------------------ helpers */

const text = (value) => ({
  content: [
    {
      type: "text",
      text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
    },
  ],
})

const normalize = (value) =>
  String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")

function matches(component, query) {
  const haystack = normalize(
    [
      component.title,
      component.slug,
      component.description,
      component.category,
      ...component.exports,
    ].join(" ")
  )
  return normalize(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term))
}

/** One row of the inventory: shared by list_components and the wunderui://components resource. */
const componentSummary = (component) => ({
  name: component.exports[0] ?? component.title,
  category: component.category,
  plan: component.tier ?? "pro",
  description: component.description,
  docs: component.docs,
})

const STARTERS = {
  "app-shell": `import { AppLayout, Avatar, AvatarFallback, Navbar, Sidebar, SidebarHeading, SidebarItem, SidebarSection, SidebarUser } from "@wunderui/react"

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <AppLayout
      sidebar={
        <Sidebar
          logo={<span className="text-sm font-bold text-foreground">WunderUI</span>}
          footer={<SidebarUser name="Felix Brandt" email="felix@example.com" avatar={<Avatar size="sm"><AvatarFallback>FB</AvatarFallback></Avatar>} />}
        >
          <SidebarSection>
            <SidebarHeading>Workspace</SidebarHeading>
            <SidebarItem label="Overview" active />
            <SidebarItem label="Deals" />
          </SidebarSection>
        </Sidebar>
      }
      navbar={<Navbar logo={<span className="text-sm font-semibold text-foreground">Overview</span>} />}
    >
      {children}
    </AppLayout>
  )
}`,
  dashboard: `import { AreaChart, KPIGroup, StatCard, Widget } from "@wunderui/react"

const data = [
  { month: "Jul", Revenue: 26300 },
  { month: "Aug", Revenue: 28950 },
  { month: "Sep", Revenue: 34100 },
]

export function Dashboard() {
  return (
    <div className="flex flex-col gap-4">
      <KPIGroup columns={4}>
        <StatCard label="MRR" value="€34,100" delta="+14.2%" trend="up" trendGood prev="€29,850" />
        <StatCard label="Churn" value="1.8%" delta="-0.4pp" trend="down" trendGood prev="2.2%" />
      </KPIGroup>
      <Widget title="Revenue" description="Last three months">
        <AreaChart data={data} index="month" categories={["Revenue"]} height={240} />
      </Widget>
    </div>
  )
}`,
  table: `import { BadgeCell, CurrencyCell, DataGrid, UserCell, type DataGridColumn } from "@wunderui/react"

type Row = { id: string; name: string; email: string; status: "Paid" | "Pending"; amount: number }

const columns: DataGridColumn<Row>[] = [
  { key: "name", header: "Customer", sortable: true, filterValue: (row) => row.name,
    render: (row) => <UserCell name={row.name} email={row.email} initials={row.name.slice(0, 2)} /> },
  { key: "status", header: "Status", sortable: true, filterValue: (row) => row.status,
    render: (row) => <BadgeCell label={row.status} color={row.status === "Paid" ? "green" : "yellow"} badgeStyle="light" /> },
  { key: "amount", header: "Amount", sortable: true, filterValue: (row) => String(row.amount),
    render: (row) => <CurrencyCell value={row.amount} currency="EUR" /> },
]

export function Table({ rows }: { rows: Row[] }) {
  return <DataGrid columns={columns} data={rows} selectable searchable pageSize={10} />
}`,
  chat: `"use client"

import { useState } from "react"
import { ChainOfThought, ChatConversation, ChatMessage, ChatSource, ChatTool, PromptInput } from "@wunderui/react"

export function Assistant() {
  const [value, setValue] = useState("")
  return (
    <div className="flex flex-col gap-4">
      <ChatConversation>
        <ChatMessage role="user">Which accounts slipped out of Q3?</ChatMessage>
        <ChatMessage role="assistant">
          <ChainOfThought steps={["Filter deals by close date", "Compare against the forecast"]} />
          <ChatTool name="query_crm" status="done">3 accounts moved to Q4</ChatTool>
          <p>WunderUI, Halcyon Labs and Pergola Foods moved into Q4.</p>
          <ChatSource title="Pipeline snapshot" domain="crm.internal" index={1} />
        </ChatMessage>
      </ChatConversation>
      <PromptInput value={value} onValueChange={setValue} placeholder="Ask about your pipeline…" />
    </div>
  )
}`,
  theming: `/* Re-theme everything inside a subtree by overriding tokens. */
<div style={{ "--primary": "#1AD598", "--ring": "#1AD598", "--chart-1": "#1AD598" } as React.CSSProperties}>
  {children}
</div>

/* Or globally, in your Tailwind entry point, after the WunderUI import. */
:root { --primary: #1AD598; --ring: #1AD598; }
.dark { --primary: #4ADE9F; }`,
}

/**
 * `data` ({ design, designMd, instructions, source }) is read on every call, so the caller can swap in fresher
 * data while the server runs. `licenseKey` unlocks the Pro tools, `keySlot` and `keyHint` tell the agent where
 * the key belongs, `site` overrides the origin that skills and blocks are fetched from. `fullJson: false` leaves
 * out the one resource of several MB (design.json).
 */
export function createServer({
  data,
  licenseKey = null,
  site,
  keySlot = "WUNDERUI_LICENSE_KEY",
  keyHint = "Set WUNDERUI_LICENSE_KEY to your WunderUI Pro key",
  fullJson = true,
}) {
  /** Accepts an export name ("DataGrid"), a slug ("data-grid") or a title. */
  function findComponent(name) {
    const key = normalize(name)
    return (
      data.design.components.find(
        (component) => normalize(component.slug) === key
      ) ??
      data.design.components.find((component) =>
        component.exports.some((exported) => normalize(exported) === key)
      ) ??
      data.design.components.find(
        (component) => normalize(component.title) === key
      ) ??
      null
    )
  }

  /** The full answer for one component: shared by get_component and wunderui://components/{slug}. */
  function componentDetail(component) {
    return {
      name: component.exports[0],
      title: component.title,
      category: component.category,
      plan: component.tier ?? "pro",
      planNote:
        (component.tier ?? "pro") === "free"
          ? "Free: MIT source, any project — fetch it from sourceRaw."
          : "Needs WunderUI Core or Pro.",
      source: component.source ?? undefined,
      sourceRaw: component.sourceRaw ?? undefined,
      description: component.description,
      import: `import { ${component.exports.slice(0, 4).join(", ")} } from "${data.design.name}"`,
      exports: component.exports,
      example: component.example ?? undefined,
      props:
        component.props ??
        "No generated signature — see the documentation page.",
      // per export: name, type, values (literal unions), default, required, description; DOM attributes summed up in inherits
      propsTable: component.api?.length ? component.api : undefined,
      // the guide: parts (export, data-slot, required, a sentence), do/don't/when notes, and the CSS
      // variables the component reads with their defaults; `source` "generated" = drafted from the code
      anatomy: component.anatomy ?? undefined,
      bestPractices: component.bestPractices ?? undefined,
      themingVariables: component.themingVariables ?? undefined,
      docs: component.docs,
    }
  }

  /* ------------------------------------------------------------------- server */

  const server = new McpServer({
    name: "wunderui",
    version: data.design.version ?? "0.1.0",
  })

  server.registerTool(
    "list_components",
    {
      title: "List WunderUI components",
      description:
        'The WunderUI component inventory: name, category, plan (free or pro) and one-line description. Filter by category, plan or a free-text query. Call this first to find out whether a component already exists before building one by hand. On the Free plan use only components with plan "free".',
      inputSchema: {
        category: z
          .string()
          .optional()
          .describe(`One of: ${data.design.categories.join(", ")}`),
        query: z
          .string()
          .optional()
          .describe(
            "Free text, matched against name, description and category"
          ),
        plan: z
          .enum(["free", "pro"])
          .optional()
          .describe(
            "Only components of this plan. Free = open source under MIT (github.com/wunder-ui/wunderui); pro needs WunderUI Core or Pro."
          ),
      },
    },
    async ({ category, query, plan }) => {
      let results = data.design.components
      if (plan)
        results = results.filter(
          (component) => (component.tier ?? "pro") === plan
        )
      if (category) {
        const key = normalize(category)
        results = results.filter(
          (component) => normalize(component.category) === key
        )
      }
      if (query)
        results = results.filter((component) => matches(component, query))

      return text({
        count: results.length,
        components: results.map(componentSummary),
      })
    }
  )

  server.registerTool(
    "get_component",
    {
      title: "Get a WunderUI component",
      description:
        "Everything needed to use one component correctly: its exported names, the TypeScript prop signature straight from the build, a props table per export (type, allowed values, default, required, description), its anatomy (parts and data-slot names), best practices, the CSS variables it reads with their defaults, the import line and a link to its documentation page. Also answers for hooks (signature, parameters, return value, notes), providers and utilities (useToast, ThemeProvider …).",
      inputSchema: {
        name: z
          .string()
          .describe(
            'Export name ("DataGrid"), slug ("data-grid") or title ("Data Grid")'
          ),
      },
    },
    async ({ name }) => {
      const component = findComponent(name)
      const other = component
        ? null
        : (data.design.otherExports ?? []).find(
            (entry) => normalize(entry.name) === normalize(name)
          )
      if (other) {
        return text({
          name: other.name,
          kind: other.kind,
          plan: other.tier ?? "pro",
          description: other.summary ?? other.description ?? undefined,
          guide: other.guide ?? undefined,
          import: `import { ${other.name} } from "${data.design.name}"`,
          signature: other.signature ?? undefined,
          params: other.params?.length ? other.params : undefined,
          returns: other.returns ?? undefined,
          notes: other.notes ?? undefined,
          examples: other.examples ?? undefined,
          propsTable: other.props
            ? [
                {
                  name: other.name,
                  props: other.props,
                  inherits: other.inherits,
                },
              ]
            : undefined,
          docs: other.docs ?? undefined,
        })
      }
      if (!component) {
        const suggestions = data.design.components
          .filter((candidate) => matches(candidate, name))
          .slice(0, 5)
          .map((candidate) => candidate.exports[0] ?? candidate.title)
        return text({
          error: `No component named "${name}".`,
          didYouMean: suggestions,
          hint: "Call list_components to see every component.",
        })
      }
      return text(componentDetail(component))
    }
  )

  server.registerTool(
    "get_tokens",
    {
      title: "Get WunderUI design tokens",
      description:
        "The design tokens for light and dark, in the format you need. Use these instead of hardcoding colours; overriding them is how WunderUI is themed.",
      inputSchema: {
        format: z
          .enum(["json", "css", "tailwind"])
          .default("json")
          .describe("json, a CSS block, or Tailwind @theme mappings"),
        theme: z.enum(["light", "dark", "both"]).default("both"),
      },
    },
    async ({ format, theme }) => {
      const wanted =
        theme === "both"
          ? data.design.tokens
          : { [theme]: data.design.tokens[theme] }

      if (format === "json") return text(wanted)

      if (format === "css") {
        const block = (selector, tokens) =>
          `${selector} {\n${Object.entries(tokens)
            .map(([name, value]) => `  ${name}: ${value};`)
            .join("\n")}\n}`
        const parts = []
        if (wanted.light) parts.push(block(":root", wanted.light))
        if (wanted.dark) parts.push(block(".dark", wanted.dark))
        return text(parts.join("\n\n"))
      }

      const mappings = Object.keys(data.design.tokens.light)
        .filter((name) => !name.startsWith("--radius"))
        .map((name) => `  --color-${name.slice(2)}: var(${name});`)
        .join("\n")
      return text(`@theme inline {\n${mappings}\n}`)
    }
  )

  server.registerTool(
    "get_design_md",
    {
      title: "Get the WunderUI DESIGN.md",
      description:
        "The complete design context as one markdown document: install steps, the rules an agent should follow, every token, the component inventory with props, and starter snippets. Pull this once at the start of a build.",
      inputSchema: {
        section: z
          .enum([
            "all",
            "rules",
            "donts",
            "tasks",
            "tokens",
            "inventory",
            "reference",
            "props",
            "templates",
            "starters",
          ])
          .default("all")
          .describe(
            "Return the whole document or just one section. 'tasks' maps an intent to a component, 'donts' holds the do/don't pairs, 'reference' every component with example and props."
          ),
      },
    },
    async ({ section }) => {
      if (section === "all") return text(data.designMd)
      const headings = {
        rules: "## Rules for agents",
        donts: "## Do and don't",
        tasks: "## Task → component",
        tokens: "## Tokens",
        inventory: "## Component inventory",
        reference: "## Reference",
        props: "## Reference",
        templates: "## Templates",
        starters: "## Starting points",
      }
      const heading = headings[section]
      const start = data.designMd.indexOf(heading)
      if (start === -1) return text(data.designMd)
      const next = data.designMd.indexOf("\n## ", start + heading.length)
      return text(
        data.designMd.slice(start, next === -1 ? undefined : next).trim()
      )
    }
  )

  server.registerTool(
    "list_templates",
    {
      title: "List WunderUI page templates",
      description:
        "Full pages assembled only from WunderUI components — a dashboard, a settings page, an AI inbox and a sign-in screen. Start from one of these instead of an empty file.",
      inputSchema: {},
    },
    async () =>
      text({
        count: data.design.templates.length,
        templates: data.design.templates,
      })
  )

  server.registerTool(
    "get_starter",
    {
      title: "Get a WunderUI starter snippet",
      description:
        "Copy-paste TSX for a common composition, wired with the correct props: an application shell, a dashboard row, a data grid, an AI chat, or the theming pattern.",
      inputSchema: {
        kind: z.enum(["app-shell", "dashboard", "table", "chat", "theming"]),
      },
    },
    async ({ kind }) => text(STARTERS[kind])
  )

  server.registerTool(
    "get_library_info",
    {
      title: "Get WunderUI package info",
      description:
        "Package name and version, install commands, the stack it is built on, and how many components, categories and templates exist.",
      inputSchema: {},
    },
    async () =>
      text({
        name: data.design.name,
        version: data.design.version,
        description: data.design.description,
        site: data.design.site,
        generatedAt: data.design.generatedAt,
        dataSource: data.source,
        install: data.design.install,
        stack: data.design.stack,
        counts: data.design.counts,
        categories: data.design.categories,
      })
  )

  /* ---------------------------------------------- skills, instructions, Pro */

  const siteUrl = () =>
    (site ?? data.design.site ?? "https://wunderui.com").replace(/\/$/, "")
  /** The key goes to wunderui.com (or a local dev server) only, never to another site. */
  const keyAllowed = () => {
    try {
      const { protocol, hostname } = new URL(siteUrl())
      return (
        (protocol === "https:" &&
          (hostname === "wunderui.com" || hostname === "www.wunderui.com")) ||
        ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
      )
    } catch {
      return false
    }
  }
  const authHeaders = () =>
    licenseKey && keyAllowed() ? { authorization: `Bearer ${licenseKey}` } : {}

  server.registerTool(
    "get_instructions",
    {
      title: "Get the short WunderUI rules",
      description:
        "The short, always-on rules for building with WunderUI (components, tokens, motion, copy) — the text to keep in CLAUDE.md / AGENTS.md. Read this first; use get_design_md for the full context.",
      inputSchema: {},
    },
    async () => {
      if (data.instructions) return text(data.instructions)
      const r = await fetch(`${siteUrl()}/INSTRUCTIONS.md`, {
        signal: AbortSignal.timeout(8000),
      }).catch(() => null)
      return text(
        r?.ok
          ? await r.text()
          : "INSTRUCTIONS.md is not available offline; use get_design_md."
      )
    }
  )

  server.registerTool(
    "list_skills",
    {
      title: "List WunderUI agent skills",
      description: `The agent skills that build and check with WunderUI (set up a project, build screens, theme from a brand colour, migrate from shadcn/MUI/Chakra, token check, motion and accessibility audits, Figma). Free skills work for everyone; Pro skills need ${keySlot}.`,
      inputSchema: {},
    },
    async () =>
      text({
        licenseKeySet: Boolean(licenseKey),
        skills: (data.design.skills ?? []).map((skill) => ({
          name: skill.name,
          tier: skill.tier,
          description: skill.description,
        })),
        use: "get_skill({ name }) returns the skill's instructions so you can follow them without installing it.",
      })
  )

  server.registerTool(
    "get_skill",
    {
      title: "Get a WunderUI agent skill",
      description: `Returns one skill's instructions (its SKILL.md) from wunderui.com, so the agent can follow the workflow without installing the skill. Pro skills are sent only with a valid Pro key in ${keySlot}. Scripts the skill mentions come with the installed skill (wunderui.com/skills).`,
      inputSchema: {
        name: z
          .string()
          .describe("Skill name, e.g. wunderui-theme or wunderui-screen"),
      },
    },
    async ({ name }) => {
      const r = await fetch(
        `${siteUrl()}/api/skills/${encodeURIComponent(name)}`,
        { headers: authHeaders(), signal: AbortSignal.timeout(10000) }
      ).catch(() => null)
      if (!r)
        return text(
          "wunderui.com is not reachable — install the skill from https://wunderui.com/skills instead."
        )
      const body = await r.json().catch(() => null)
      if (r.status === 401)
        return text(
          `${name} is a Pro skill. ${keyHint} (https://wunderui.com/#pricing).`
        )
      if (!r.ok || !body?.skill)
        return text(
          `No skill called "${name}". Available: ${(data.design.skills ?? []).map((s) => s.name).join(", ")}`
        )
      return text(body.skill)
    }
  )

  server.registerTool(
    "get_block_source",
    {
      title: "Get a WunderUI block's source (Pro)",
      description: `The React source of a UI block (e.g. category 'app', block 'billing'), optionally one screen, plus the shared helpers it imports. Needs a WunderUI Pro key in ${keySlot}. Use https://wunderui.com/api/registry/index to see every block.`,
      inputSchema: {
        category: z.string(),
        block: z.string(),
        screen: z.string().optional(),
      },
    },
    async ({ category, block, screen }) => {
      if (!licenseKey)
        return text(
          `Blocks come with WunderUI Pro. ${keyHint} (https://wunderui.com/#pricing), or browse the free previews at https://wunderui.com/blocks.`
        )
      const url = `${siteUrl()}/api/registry/block/${encodeURIComponent(category)}/${encodeURIComponent(block)}${screen ? `?screen=${encodeURIComponent(screen)}` : ""}`
      const r = await fetch(url, {
        headers: authHeaders(),
        signal: AbortSignal.timeout(15000),
      }).catch(() => null)
      if (!r) return text("wunderui.com is not reachable.")
      if (r.status === 401)
        return text(
          "The key was not accepted for blocks (blocks need a Pro key)."
        )
      if (!r.ok)
        return text(
          `No block ${category}/${block}${screen ? ` screen ${screen}` : ""}.`
        )
      return text(await r.json())
    }
  )

  /* ---------------------------------------------------------------- resources */

  // Read-only context a client can attach without a tool call. The tools stay for clients without resource support.
  const jsonResource = (uri, value) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(value, null, 2),
      },
    ],
  })
  const markdownResource = (uri, value) => ({
    contents: [{ uri: uri.href, mimeType: "text/markdown", text: value }],
  })

  server.registerResource(
    "design-md",
    "wunderui://design-md",
    {
      title: "WunderUI DESIGN.md",
      description:
        "The complete design context as markdown: rules for agents, tokens, the component inventory with props and starter snippets.",
      mimeType: "text/markdown",
    },
    async (uri) => markdownResource(uri, data.designMd)
  )

  if (fullJson) {
    server.registerResource(
      "design-json",
      "wunderui://design-json",
      {
        title: "WunderUI data.design.json",
        description:
          "Machine-readable design data: tokens, the component inventory with prop signatures, templates, skills and counts.",
        mimeType: "application/json",
      },
      async (uri) => jsonResource(uri, data.design)
    )
  }

  server.registerResource(
    "tokens",
    "wunderui://tokens",
    {
      title: "WunderUI design tokens",
      description:
        "Light and dark token values. Use them instead of hardcoded colours.",
      mimeType: "application/json",
    },
    async (uri) => jsonResource(uri, data.design.tokens)
  )

  server.registerResource(
    "instructions",
    "wunderui://instructions",
    {
      title: "WunderUI short rules",
      description:
        "The always-on rules for building with WunderUI. Text to keep in CLAUDE.md or AGENTS.md.",
      mimeType: "text/markdown",
    },
    async (uri) =>
      markdownResource(
        uri,
        data.instructions ??
          "INSTRUCTIONS.md is not bundled. Read wunderui://design-md instead."
      )
  )

  server.registerResource(
    "components",
    "wunderui://components",
    {
      title: "WunderUI component inventory",
      description:
        "Every component with category, plan and one-line description. One resource per component: wunderui://components/{slug}.",
      mimeType: "application/json",
    },
    async (uri) =>
      jsonResource(uri, {
        count: data.design.components.length,
        components: data.design.components.map(componentSummary),
      })
  )

  server.registerResource(
    "component",
    new ResourceTemplate("wunderui://components/{slug}", {
      list: async () => ({
        resources: data.design.components.map((component) => ({
          uri: `wunderui://components/${component.slug}`,
          name: component.slug,
          title: component.title,
          mimeType: "application/json",
        })),
      }),
    }),
    {
      title: "WunderUI component",
      description:
        "One component: exports, prop signature, props table, anatomy, best practices and theming variables.",
      mimeType: "application/json",
    },
    async (uri, { slug }) => {
      const component = findComponent(String(slug))
      if (!component)
        throw new Error(
          `No component named "${slug}". Read wunderui://components for the list.`
        )
      return jsonResource(uri, componentDetail(component))
    }
  )

  return server
}
