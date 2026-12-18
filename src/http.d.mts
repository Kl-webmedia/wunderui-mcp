export type McpData = {
  design: object
  designMd: string
  instructions: string | null
  /** Shown by get_library_info as the source of the data. */
  source: string
}

export function handleMcpRequest(
  request: Request,
  options: { data: McpData; site?: string }
): Promise<Response>
