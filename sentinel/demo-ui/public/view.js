(function (root, factory) {
  const api = factory()
  if (typeof module === "object" && module.exports) module.exports = api
  root.SentinelView = api
})(globalThis, function () {
  const SECTIONS = [
    { id: "overview", label: "Escalation overview", file: "" },
    { id: "activation", label: "Activation", file: "activation.md" },
    { id: "assessment", label: "Intelligence assessment", file: "assessment.md" },
    { id: "qualification", label: "Qualification recommendation", file: "qualification.md" },
    { id: "cases", label: "Salesforce case review", file: "cases.md" },
    { id: "jira", label: "Jira engineering dependencies", file: "jira.md" },
    { id: "ownership", label: "Stakeholder responsibility matrix", file: "ownership.md" },
    { id: "actions", label: "Quick wins and core investigations", file: "actions.md" },
    { id: "progress", label: "Progress reporting", file: "progress.md" },
    { id: "ledger", label: "Activity and contribution ledger", file: "ledger.md" },
    { id: "readiness", label: "Closure readiness", file: "closure-readiness.md" },
    { id: "report", label: "Final escalation report", file: "closure-report.md" },
    { id: "history", label: "Historical escalation records", file: "history.md" },
    { id: "standing", label: "Good-standing determination", file: "standing.md" },
  ]

  function linesOf(text) {
    return String(text || "").split(/\r?\n/)
  }

  function parseCases(markdown) {
    const rows = []
    for (const line of linesOf(markdown)) {
      if (!line.startsWith("- ")) continue
      const body = line.slice(2)
      const scopeAt = body.lastIndexOf(" scope ")
      const troubleAt = body.lastIndexOf(" troubleshooting ")
      const impactAt = body.lastIndexOf(" impact ")
      const ownerAt = body.lastIndexOf(" owner ")
      if (scopeAt === -1 || troubleAt === -1 || impactAt === -1 || ownerAt === -1) continue
      if (!(ownerAt < impactAt && impactAt < troubleAt && troubleAt < scopeAt)) continue
      rows.push({
        id: body.slice(0, ownerAt).trim(),
        owner: body.slice(ownerAt + 7, impactAt).trim(),
        impact: body.slice(impactAt + 8, troubleAt).trim(),
        troubleshooting: body.slice(troubleAt + 17, scopeAt).trim(),
        scope: body.slice(scopeAt + 7).trim(),
      })
    }
    return rows
  }

  function parseJira(markdown) {
    const rows = []
    for (const line of linesOf(markdown)) {
      const match = line.match(/^- ([A-Za-z0-9-]+) class (\S+) delivery (\S+) commitment (\S+) resolution (\S+)\. (.*)$/)
      if (!match) continue
      rows.push({
        id: match[1],
        className: match[2],
        delivery: match[3],
        commitment: match[4],
        resolution: match[5],
        detail: match[6],
      })
    }
    return rows
  }

  function parseActions(markdown) {
    const actions = []
    let current = null
    for (const line of linesOf(markdown)) {
      if (line.startsWith("- ")) {
        if (current) actions.push(current)
        current = { title: line.slice(2), fields: {} }
      } else if (current && line.startsWith("  ")) {
        const body = line.trim()
        const space = body.indexOf(" ")
        if (space === -1) current.fields[body] = ""
        else current.fields[body.slice(0, space)] = body.slice(space + 1)
      }
    }
    if (current) actions.push(current)
    return actions.filter((item) => item.fields.id)
  }

  function parseBlocks(markdown) {
    const blocks = []
    const lines = linesOf(markdown)
    let index = 0
    while (index < lines.length) {
      const line = lines[index]
      if (line.trim() === "") {
        index += 1
        continue
      }
      if (line.startsWith("### ")) {
        blocks.push({ type: "h3", text: line.slice(4) })
        index += 1
        continue
      }
      if (line.startsWith("## ")) {
        blocks.push({ type: "h2", text: line.slice(3) })
        index += 1
        continue
      }
      if (line.startsWith("# ")) {
        blocks.push({ type: "h1", text: line.slice(2) })
        index += 1
        continue
      }
      if (line.startsWith("- ")) {
        const items = []
        while (index < lines.length && (lines[index].startsWith("- ") || lines[index].startsWith("  "))) {
          const item = { text: lines[index].startsWith("- ") ? lines[index].slice(2) : lines[index].trim(), fields: [] }
          index += 1
          while (index < lines.length && lines[index].startsWith("  ")) {
            item.fields.push(lines[index].trim())
            index += 1
          }
          items.push(item)
        }
        blocks.push({ type: "list", items })
        continue
      }
      const paragraph = []
      while (index < lines.length && lines[index].trim() !== "" && !lines[index].startsWith("#") && !lines[index].startsWith("- ")) {
        paragraph.push(lines[index])
        index += 1
      }
      blocks.push({ type: "p", text: paragraph.join(" ") })
    }
    return blocks
  }

  function firstMatch(text, pattern) {
    const match = String(text || "").match(pattern)
    return match ? match[1] : ""
  }

  function countScope(rows, scope) {
    return rows.filter((row) => row.scope === scope).length
  }

  function summarize(payload) {
    const files = payload && payload.files ? payload.files : {}
    const cases = files["cases.md"] ? parseCases(files["cases.md"]) : null
    const actions = files["actions.md"] ? parseActions(files["actions.md"]) : null
    const assessment = files["assessment.md"] || ""
    const standing = files["standing.md"] || ""
    const readiness = files["closure-readiness.md"] || ""
    const activation = files["activation.md"] || ""
    return {
      stoppingPoint: payload.stoppingPoint || "",
      recommendation: payload.recommendation || "",
      actionCount: Array.isArray(payload.actionIds) ? payload.actionIds.length : null,
      sourceMinimum: typeof payload.sourceMinimum === "number" ? payload.sourceMinimum : null,
      simulatedMinimum: typeof payload.simulatedMinimum === "number" ? payload.simulatedMinimum : null,
      caseCount: cases ? cases.length : null,
      escalationCases: cases ? countScope(cases, "in_escalation") : null,
      routineCases: cases ? countScope(cases, "routine") : null,
      quickWins: actions ? actions.filter((item) => item.fields.track === "A").length : null,
      coreInvestigations: actions ? actions.filter((item) => item.fields.track === "B").length : null,
      agency: firstMatch(assessment, /Confirmed label: ([^.]+)/) || (assessment.indexOf("not a single confirmed candidate") !== -1 ? "not a single confirmed candidate" : ""),
      activated: activation.indexOf("Activated: fictional simulation") !== -1 ? "fictional simulation" : activation.indexOf("Activated: not activated") !== -1 ? "not activated" : "",
      readiness: firstMatch(readiness, /Ready: ([^\s.]+)/),
      standingLine: (standing.match(/Ordinary support is .+$/m) || [""])[0] || (standing.match(/A positive good-standing determination is .+$/m) || [""])[0] || "",
      standingDecision: firstMatch(standing, /Positive good-standing in the simulation: (not supported|supported)/),
      openDefect: firstMatch(standing, /Open defect, not a resolution: (.+)/),
      banner: firstMatch(activation || assessment || standing || "", /^(FICTIONAL DATA\..*)$/m),
      unresolved: unresolvedDecisions(files["index.md"]),
    }
  }

  function unresolvedDecisions(index) {
    if (!index) return null
    const line = firstMatch(index, /Unresolved decisions: (.+)/)
    if (!line) return []
    return line.split(",").map(function (item) { return item.trim() }).filter(Boolean)
  }

  function unavailable(stoppingPoint) {
    return "This report was not produced. Stopping point: " + (stoppingPoint || "unknown") + "."
  }

  function create(doc, tag, className, text) {
    const node = doc.createElement(tag)
    if (className) node.className = className
    if (text !== undefined && text !== null) node.textContent = String(text)
    return node
  }

  function paintBlocks(parent, blocks, doc) {
    parent.replaceChildren()
    for (const block of blocks) {
      if (block.type === "h1" || block.type === "h2" || block.type === "h3") {
        parent.appendChild(create(doc, block.type, "report-" + block.type, block.text))
        continue
      }
      if (block.type === "p") {
        parent.appendChild(create(doc, "p", "", block.text))
        continue
      }
      const list = create(doc, "div", "stack")
      for (const item of block.items) {
        const card = create(doc, "article", "evidence-card")
        card.appendChild(create(doc, "p", "evidence-title", item.text))
        if (item.fields.length > 0) {
          const table = create(doc, "table", "field-table")
          for (const fieldLine of item.fields) {
            const row = create(doc, "tr")
            const space = fieldLine.indexOf(" ")
            const key = space === -1 ? fieldLine : fieldLine.slice(0, space)
            const value = space === -1 ? "" : fieldLine.slice(space + 1)
            row.appendChild(create(doc, "th", "", key))
            row.appendChild(create(doc, "td", "", value))
            table.appendChild(row)
          }
          card.appendChild(table)
        }
        list.appendChild(card)
      }
      parent.appendChild(list)
    }
  }

  function paintTable(parent, headers, rows, doc) {
    const table = create(doc, "table", "data-table")
    const head = create(doc, "tr")
    for (const header of headers) head.appendChild(create(doc, "th", "", header))
    table.appendChild(head)
    for (const row of rows) {
      const tr = create(doc, "tr")
      for (const cell of row) tr.appendChild(create(doc, "td", "", cell))
      table.appendChild(tr)
    }
    parent.appendChild(table)
  }

  function paintReport(parent, markdown, doc) {
    paintBlocks(parent, parseBlocks(markdown), doc)
  }

  return {
    SECTIONS,
    parseCases,
    parseJira,
    parseActions,
    parseBlocks,
    summarize,
    unavailable,
    paintBlocks,
    paintTable,
    paintReport,
    create,
  }
})
