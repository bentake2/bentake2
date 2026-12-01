(function () {
  const view = globalThis.SentinelView
  const scenarioSelect = document.querySelector("#scenario")
  const runButton = document.querySelector("#run")
  const nav = document.querySelector("#nav")
  const main = document.querySelector("#main")
  const banner = document.querySelector("#banner")
  const runMeta = document.querySelector("#run-meta")
  let payload = null
  let sectionId = "overview"

  function el(tag, className, text) {
    return view.create(document, tag, className, text)
  }

  function showBanner(text) {
    banner.textContent = text
  }

  function chip(text) {
    return el("span", "chip", text)
  }

  function stat(label, value) {
    const card = el("article", "card")
    card.appendChild(el("small", "", label))
    card.appendChild(el("p", "", value))
    return card
  }

  function displayValue(value) {
    return value === null || value === undefined || value === "" ? "Unavailable" : String(value)
  }

  function renderNav() {
    nav.replaceChildren()
    const summary = payload ? view.summarize(payload) : null
    for (const section of view.SECTIONS) {
      const button = el("button", "nav-button" + (section.id === sectionId ? " active" : ""))
      button.type = "button"
      button.appendChild(document.createTextNode(section.label))
      const mark = el("span")
      if (!section.file) mark.textContent = payload ? "Open" : "Waiting"
      else if (!payload || !payload.files || !payload.files[section.file]) mark.textContent = "Unavailable"
      else mark.textContent = "In run"
      button.appendChild(mark)
      button.addEventListener("click", function () {
        sectionId = section.id
        renderNav()
        renderMain(summary)
      })
      nav.appendChild(button)
    }
  }

  function renderOverview(summary) {
    const wrap = el("div")
    const stats = el("section", "stats")
    stats.appendChild(stat("Stopping point", displayValue(summary.stoppingPoint)))
    stats.appendChild(stat("Recommendation", displayValue(summary.recommendation)))
    stats.appendChild(stat("Escalation cases", displayValue(summary.escalationCases)))
    stats.appendChild(stat("Routine cases", displayValue(summary.routineCases)))
    stats.appendChild(stat("Generated actions", displayValue(summary.actionCount)))
    stats.appendChild(stat("Quick wins", displayValue(summary.quickWins)))
    stats.appendChild(stat("Core investigations", displayValue(summary.coreInvestigations)))
    stats.appendChild(stat("Unresolved decisions", summary.unresolved ? String(summary.unresolved.length) : "Unavailable"))
    wrap.appendChild(stats)

    const steps = el("section", "steps")
    for (const section of view.SECTIONS) {
      if (!section.file) continue
      const present = payload.files && payload.files[section.file]
      const step = el("article", "card step " + (present ? "ready" : "blocked"))
      step.appendChild(el("strong", "", section.label))
      step.appendChild(el("p", "", present ? "Produced by this run" : view.unavailable(summary.stoppingPoint)))
      steps.appendChild(step)
    }
    wrap.appendChild(steps)

    const panel = el("section", "panel")
    panel.appendChild(el("h2", "", "What the engine returned"))
    const chips = el("div", "chips")
    if (summary.agency) chips.appendChild(chip("Agency: " + summary.agency))
    if (summary.activated) chips.appendChild(chip("Activation: " + summary.activated))
    if (summary.readiness) chips.appendChild(chip("Closure ready: " + summary.readiness))
    if (summary.standingDecision) chips.appendChild(chip("Simulated standing: " + summary.standingDecision))
    chips.appendChild(chip("Source-evidence minimum: " + displayValue(summary.sourceMinimum)))
    chips.appendChild(chip("Simulated minimum: " + displayValue(summary.simulatedMinimum)))
    panel.appendChild(chips)
    if (summary.standingLine) {
      const call = el("p", summary.standingDecision === "supported" ? "callout" : "callout caution", summary.standingLine)
      panel.appendChild(call)
    }
    if (summary.openDefect) panel.appendChild(el("p", "", "Open defect from the standing report: " + summary.openDefect))
    if (summary.unresolved && summary.unresolved.length > 0) {
      panel.appendChild(el("h3", "", "Unresolved management decisions"))
      const list = el("p", "", summary.unresolved.join(", "))
      panel.appendChild(list)
    }
    wrap.appendChild(panel)
    return wrap
  }

  function renderSection(section, summary) {
    const wrap = el("div")
    wrap.appendChild(el("h2", "", section.label))
    if (!payload.files || !payload.files[section.file]) {
      wrap.appendChild(el("p", "empty", view.unavailable(summary.stoppingPoint)))
      return wrap
    }
    const markdown = payload.files[section.file]
    if (section.id === "cases") {
      const rows = view.parseCases(markdown)
      if (rows.length > 0) {
        view.paintTable(wrap, ["Case", "Scope", "Owner", "Troubleshooting", "Impact"], rows.map(function (row) {
          return [row.id, row.scope, row.owner, row.troubleshooting, row.impact]
        }), document)
      }
    }
    if (section.id === "jira") {
      const rows = view.parseJira(markdown)
      if (rows.length > 0) {
        view.paintTable(wrap, ["Issue", "Class", "Delivery", "Commitment", "Resolution", "Detail"], rows.map(function (row) {
          return [row.id, row.className, row.delivery, row.commitment, row.resolution, row.detail]
        }), document)
      }
    }
    if (section.id === "actions") {
      const actions = view.parseActions(markdown)
      const quick = actions.filter(function (item) { return item.fields.track === "A" })
      const core = actions.filter(function (item) { return item.fields.track === "B" })
      const other = actions.filter(function (item) { return item.fields.track !== "A" && item.fields.track !== "B" })
      const split = el("div", "split")
      split.appendChild(actionColumn("Quick wins", quick))
      split.appendChild(actionColumn("Core investigations", core))
      wrap.appendChild(split)
      if (other.length > 0) wrap.appendChild(actionColumn("Other generated tracks", other))
    }
    const report = el("section", "panel")
    report.appendChild(el("h3", "", "Engine report"))
    const body = el("div")
    view.paintReport(body, markdown, document)
    report.appendChild(body)
    wrap.appendChild(report)
    return wrap
  }

  function actionColumn(title, actions) {
    const column = el("section", "panel")
    column.appendChild(el("h3", "", title))
    if (actions.length === 0) {
      column.appendChild(el("p", "empty", "None in this run."))
      return column
    }
    for (const action of actions) {
      const card = el("article", "evidence-card")
      card.appendChild(el("p", "evidence-title", action.title))
      const table = el("table", "field-table")
      for (const key of ["id", "track", "severity", "complexity", "ownership", "follow-up", "acceptance"]) {
        if (!action.fields[key]) continue
        const row = el("tr")
        row.appendChild(el("th", "", key))
        row.appendChild(el("td", "", action.fields[key]))
        table.appendChild(row)
      }
      card.appendChild(table)
      column.appendChild(card)
    }
    return column
  }

  function renderMain(summary) {
    main.replaceChildren()
    if (!payload) {
      main.appendChild(el("p", "empty", "Run the playbook to load engine output for the selected scenario."))
      return
    }
    const current = summary || view.summarize(payload)
    const section = view.SECTIONS.filter(function (item) { return item.id === sectionId })[0]
    main.appendChild(section.id === "overview" ? renderOverview(current) : renderSection(section, current))
  }

  function loadScenarios() {
    return fetch("/api/scenarios").then(function (response) {
      return response.json()
    }).then(function (body) {
      scenarioSelect.replaceChildren()
      for (const scenario of body.scenarios) {
        const option = el("option", "", scenario.title)
        option.value = scenario.id
        scenarioSelect.appendChild(option)
      }
    })
  }

  runButton.addEventListener("click", function () {
    runButton.disabled = true
    showBanner("Running the selected fictional fixture. The engine is producing this run.")
    fetch("/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: scenarioSelect.value }),
    }).then(function (response) {
      return response.json()
    }).then(function (body) {
      if (!body.ok) {
        payload = null
        showBanner("The engine rejected this run. " + (body.errors || []).join(" "))
        renderNav()
        renderMain()
        return
      }
      payload = body
      const summary = view.summarize(body)
      showBanner(summary.banner || "Fictional data. This run is a simulation. Gate 2 remains open.")
      runMeta.textContent = body.scenarioId + " · " + body.runId + " · " + body.stoppingPoint
      renderNav()
      renderMain(summary)
    }).catch(function () {
      showBanner("The local server did not return a run.")
    }).then(function () {
      runButton.disabled = false
    })
  })

  renderNav()
  renderMain()
  loadScenarios().catch(function () {
    showBanner("The scenario list could not be loaded from the local server.")
  })
})()
