export function neutralize(input: string): string {
  const withoutHtml = input.replace(/<[^>]*>/g, "")
  const withoutMarkdown = withoutHtml
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[image omitted]")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  const brokenUrls = withoutMarkdown.replace(/https?:\/\/\S+/gi, (url) =>
    url.replace(/:/g, "[:]").replace(/\./g, "[.]"),
  )
  const escaped = brokenUrls
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
  return escaped
    .split("\n")
    .map((line) => (/^\s{0,3}#{1,6}\s/.test(line) ? "quoted: " + line : line))
    .join("\n")
}

export function tripwire(value: unknown): void {
  walk(value)
}

function walk(value: unknown): void {
  if (typeof value === "string") {
    const markers = [
      "REAL-" + "CUSTOMER-" + "EXTRACT",
      "REAL-" + "EMPLOYEE-" + "EXTRACT",
      "AK" + "IA",
      "BEGIN " + "PRIVATE KEY",
    ]
    if (/\b\d{3}-\d{2}-\d{4}\b/.test(value) || markers.some((marker) => value.indexOf(marker) !== -1)) {
      throw new Error("tripwire rejected a fixture value")
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item)
    return
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) walk(item)
  }
}
