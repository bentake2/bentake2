(function () {
  const view = globalThis.SentinelView
  const scenarioSelect = document.querySelector("#scenario")
  const agencySelect = document.querySelector("#agency")
  const runButton = document.querySelector("#run")
  const createButton = document.querySelector("#create")
  const resumeButton = document.querySelector("#resume")
  const directoryBack = document.querySelector("#directory-back")
  const directory = document.querySelector("#directory")
  const workspaceList = document.querySelector("#workspace-list")
  const nav = document.querySelector("#nav")
  const main = document.querySelector("#main")
  const banner = document.querySelector("#banner")
  const runMeta = document.querySelector("#run-meta")
  const lifecycle = document.querySelector("#lifecycle")
  const stage = document.querySelector("#stage")
  const profileBox = document.querySelector("#profile-box")
  const sources = document.querySelector("#sources")
  const intelligence = document.querySelector("#intelligence")
  const desk = document.querySelector("#desk")
  const reports = document.querySelector("#reports")
  let deskCategory = "all"
  let deskStatus = "all"
  const handoffNote = document.querySelector("#handoff-note")
  const activities = document.querySelector("#activities")
  const decisions = document.querySelector("#decisions")
  let profiles = []
  let payload = null
  let sectionId = "overview"
  let scenarioTitles = {}
  let agencyTitles = {}
  let directoryRows = []
  let csrfToken = ""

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
      else mark.textContent = "Report"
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
    const outcome = el("section", "panel")
    outcome.appendChild(el("h2", "", "Operational outcome"))
    const headline = summary.operationalAssessment ? view.label(summary.operationalAssessment) : "Run the playbook to see an outcome."
    outcome.appendChild(el("p", summary.operationalAssessment === "supported" ? "callout" : "callout caution", headline))
    if (payload && payload.workspaceSaved) {
      outcome.appendChild(el("p", "", payload.recomputed
        ? "This assessment was recomputed by the engine. A stored report snapshot is history and is not the result. This file is not a production ledger or an archive."
        : "Saved as a local fictional workspace. This file is not a production ledger or an archive."))
    }
    if (summary.closureDecision) outcome.appendChild(el("p", "", "Closure decision: " + view.label(summary.closureDecision) + "."))
    if (summary.satisfaction) {
      const satisfactionText = summary.satisfaction.outcome === "unknown" ? "Unknown" : view.label(summary.satisfaction.outcome)
    outcome.appendChild(el("p", "", "Satisfaction review recorded: " + (summary.satisfaction.reviewRecorded ? "yes" : "no") + ". Outcome: " + satisfactionText + ". The review act is not proof of satisfaction."))
    }
    if (summary.blockers && summary.blockers.length > 0) {
      outcome.appendChild(el("h3", "", "Closure blockers"))
      for (const blocker of summary.blockers) outcome.appendChild(el("p", "", blocker))
    }
    wrap.appendChild(outcome)

    const stats = el("section", "stats")
    stats.appendChild(stat("Lifecycle", view.label(summary.stoppingPoint)))
    stats.appendChild(stat("Recommendation", displayValue(summary.recommendation)))
    stats.appendChild(stat("Escalation cases", displayValue(summary.escalationCases)))
    stats.appendChild(stat("Routine cases", displayValue(summary.routineCases)))
    stats.appendChild(stat("Quick wins", displayValue(summary.quickWins)))
    stats.appendChild(stat("Core investigations", displayValue(summary.coreInvestigations)))
    stats.appendChild(stat("Routine support", displayValue(summary.routineSupport)))
    stats.appendChild(stat("Unresolved decisions", summary.unresolved ? String(summary.unresolved.length) : "Unavailable"))
    wrap.appendChild(stats)

    const stages = [
      ["activation", "Activation"],
      ["identity", "Identity"],
      ["qualification", "Qualification"],
      ["formal", "Formal escalation"],
      ["closureReadiness", "Closure readiness"],
      ["closure", "Closure decision"],
      ["standing", "Standing assessment"],
    ]
    const steps = el("section", "steps")
    for (const pair of stages) {
      const value = summary.lifecycle ? summary.lifecycle[pair[0]] : ""
      const step = el("article", "card step " + (value === "completed" ? "ready" : value === "blocked" ? "blocked" : ""))
      step.appendChild(el("strong", "", pair[1]))
      step.appendChild(el("p", "", value ? view.label(value) : "Not in this run"))
      steps.appendChild(step)
    }
    wrap.appendChild(steps)

    if (summary.intelligence) wrap.appendChild(intelligencePanel(summary.intelligence))

    if (summary.concerns && summary.concerns.length > 0) {
      const concerns = el("section", "panel")
      concerns.appendChild(el("h2", "", "Operational concerns"))
      const tableRows = summary.concerns.map(function (row) {
        return [row.id, view.label(row.disposition), row.reason.replace(/_/g, " "), (row.evidenceIds || []).join(", ")]
      })
      view.paintTable(concerns, ["Concern", "Disposition", "Reason", "Evidence"], tableRows, document)
      wrap.appendChild(concerns)
    }

    if (summary.responsibilities && summary.responsibilities.length > 0) {
      const duties = el("section", "panel")
      duties.appendChild(el("h2", "", "Stakeholder responsibilities"))
      view.paintTable(duties, ["Duty", "Status", "Role"], summary.responsibilities.map(function (row) {
        return [row.duty, view.label(row.status), row.role]
      }), document)
      duties.appendChild(el("p", "muted", "Technical Support confirmation does not confirm Engineering investigation or delivery."))
      wrap.appendChild(duties)
    }

    const work = el("section", "panel")
    work.appendChild(el("h2", "", "Work status"))
    work.appendChild(el("p", "", "No generated action is marked complete. Quick wins, core investigations, and routine support are counted separately."))
    work.appendChild(el("p", "", "Quick wins " + displayValue(summary.quickWins) + ". Core investigations " + displayValue(summary.coreInvestigations) + ". Routine support " + displayValue(summary.routineSupport) + "."))
    wrap.appendChild(work)

    const reports = el("section", "panel")
    reports.appendChild(el("h2", "", "Report availability"))
    reports.appendChild(el("p", "muted", "A report file is evidence the engine wrote that section. It is not completed work."))
    const names = view.SECTIONS.filter(function (section) { return section.file }).map(function (section) {
      const present = payload.files && payload.files[section.file]
      return section.label + ": " + (present ? "available" : "unavailable")
    })
    reports.appendChild(el("p", "", names.join(". ") + "."))
    wrap.appendChild(reports)

    if (summary.unresolved && summary.unresolved.length > 0) {
      const open = el("section", "panel")
      open.appendChild(el("h2", "", "Unresolved management decisions"))
      open.appendChild(el("p", "", summary.unresolved.join(", ")))
      wrap.appendChild(open)
    }

    const details = document.createElement("details")
    details.className = "panel"
    const summaryEl = document.createElement("summary")
    summaryEl.textContent = "Technical details"
    details.appendChild(summaryEl)
    details.appendChild(el("p", "", "Stopping point: " + displayValue(summary.stoppingPoint) + ". Operational assessment: " + displayValue(summary.operationalAssessment) + ". Closure decision: " + displayValue(summary.closureDecision) + "."))
    wrap.appendChild(details)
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

  function showDirectory() {
    directory.hidden = false
    main.hidden = true
    lifecycle.hidden = true
    directoryBack.hidden = true
    runMeta.textContent = "Workspace directory"
  }

  function showWorkspace() {
    directory.hidden = true
    main.hidden = false
    directoryBack.hidden = false
  }

  function authHeaders() {
    return {
      "Content-Type": "application/json",
      "X-Sentinel-CSRF": csrfToken,
    }
  }

  function renderDirectory(rows) {
    directoryRows = rows || []
    workspaceList.replaceChildren()
    const count = directoryRows.length === 1 ? "1 workspace in this directory." : directoryRows.length + " workspaces in this directory."
    workspaceList.appendChild(el("p", "", count))
    if (directoryRows.length === 0) {
      workspaceList.appendChild(el("p", "empty", "No saved workspaces yet. Create a new workspace or run a fictional scenario."))
      return
    }
    for (const item of directoryRows) {
      const row = el("article", "workspace-row")
      const copy = el("div")
      const title = item.mode === "coordination"
        ? (agencyTitles[item.agencyId] || item.agencyId) + (item.fixtureId && item.fixtureId !== "preliminary" ? " — dataset " + item.fixtureId : " — preliminary coordination")
        : (scenarioTitles[item.fixtureId] || item.fixtureId)
      copy.appendChild(el("strong", "", title || item.workspaceId))
      copy.appendChild(el("p", "muted", item.available
        ? item.workspaceId + " · agency " + item.agencyId + " · fixture " + item.fixtureId
        : item.workspaceId + " · unavailable"))
      const open = el("button", "", "Open")
      open.type = "button"
      open.disabled = item.available !== true
      open.addEventListener("click", function () {
        openWorkspace(item.workspaceId)
      })
      row.appendChild(copy)
      row.appendChild(open)
      workspaceList.appendChild(row)
    }
  }

  function loadWorkspaces() {
    return fetch("/api/workspaces").then(function (response) {
      return response.json()
    }).then(function (body) {
      if (body.csrfToken) csrfToken = body.csrfToken
      renderDirectory(body.workspaces || [])
    })
  }

  function applyWorkspace(body, opened) {
    payload = body
    const summary = view.summarize(body)
    const coordination = body.mode === "coordination"
    showBanner(coordination
      ? "Opened " + body.workspaceId + ". Stage " + body.stoppingPoint + ". The agency candidate is not an identity confirmation. Gate 2 remains open."
      : opened
        ? "Opened " + body.workspaceId + " from the workspace directory and recomputed by the engine. Gate 2 remains open."
        : "Resumed " + body.workspaceId + " and recomputed by the engine. Gate 2 remains open.")
    runMeta.textContent = body.scenarioId + " · " + body.runId + " · " + body.stoppingPoint
    showWorkspace()
    renderNav()
    renderMain(summary)
    if (coordination) loadLifecycle(body.workspaceId)
    else lifecycle.hidden = true
  }

  function requestId() {
    const bytes = new Uint8Array(8)
    crypto.getRandomValues(bytes)
    return "req-" + Array.from(bytes).map(function (item) { return item.toString(16).padStart(2, "0") }).join("")
  }

  function loadLifecycle(workspaceId) {
    return fetch("/api/activities?workspaceId=" + encodeURIComponent(workspaceId)).then(function (response) {
      return response.json()
    }).then(function (body) {
      return fetch("/api/profiles").then(function (response) {
        return response.json()
      }).then(function (catalog) {
        if (catalog.csrfToken) csrfToken = catalog.csrfToken
        profiles = catalog.profiles || []
        renderLifecycle(body)
      })
    })
  }

  function renderLifecycle(body) {
    lifecycle.hidden = false
    const stopping = body.state && body.state.stoppingPoint ? body.state.stoppingPoint : "unknown"
    stage.textContent = "Current stage: " + stopping + ". Revision " + (body.revision || "unknown") + ". The page does not decide this stage."
    profileBox.replaceChildren()
    if (!body.profileReady) {
      const select = el("select")
      select.id = "profile"
      const agencyId = payload && payload.agencyId
      profiles.filter(function (item) { return item.agencyId === agencyId }).forEach(function (item) {
        const option = el("option", "", item.profileId + " (" + item.purpose + ")")
        option.value = item.profileId
        select.appendChild(option)
      })
      const button = el("button", "", "Use fictional source dataset")
      button.type = "button"
      button.addEventListener("click", function () { attachSelectedProfile(body.revision, select.value) })
      profileBox.appendChild(el("p", "control-note", "This selects a fictional dataset. It does not confirm identity, and it does not retrieve Salesforce cases or Jira issues."))
      profileBox.appendChild(select)
      profileBox.appendChild(button)
    }
    renderSources(body.sources)
    renderIntelligence(body.state && body.state.intelligence)
    renderDesk(body)
    renderReports(body)
    handoffNote.replaceChildren()
    if (payload && payload.files && payload.files["urgent-handoff.md"]) {
      const accepted = (body.decisions || []).some(function (item) {
        return item.action === "urgent_handoff_acceptance" && item.outcome === "applied"
      })
      handoffNote.appendChild(el("p", "", !body.handoffGenerated
        ? "A handoff report is present."
        : accepted
          ? "Urgent handoff was generated from the conversation before identity confirmation. Acceptance is recorded. Generation did not open Salesforce or Jira."
          : "Urgent handoff generated from the conversation. It is not accepted, and it does not open Salesforce or Jira."))
    }
    activities.replaceChildren()
    ;(body.activities || []).forEach(function (activity) { activities.appendChild(activityCard(activity, body)) })
    decisions.replaceChildren()
    if (!body.decisions || !body.decisions.length) {
      decisions.appendChild(el("p", "muted", "No decisions recorded."))
      return
    }
    body.decisions.forEach(function (item) {
      const line = el("p", item.outcome === "refused" ? "refused" : "applied")
      line.textContent = item.actId + " " + item.action + " " + item.outcome + " at " + item.at + (item.refusalReason ? " — " + item.refusalReason : "") + ". Received " + item.receivedAt + "."
      decisions.appendChild(line)
    })
  }

  function activityCard(activity, body) {
    const card = el("article", "activity" + (activity.available ? "" : " blocked"))
    card.appendChild(el("h3", "", activity.action))
    card.appendChild(el("p", "", activity.reason))
    card.appendChild(el("p", "muted", activity.available ? "Available." : "Not available for submission. A direct request is still checked by the server."))
    const role = el("select")
    activity.roles.forEach(function (item) {
      const option = el("option", "", item)
      option.value = item
      role.appendChild(option)
    })
    const target = el("select")
    const targets = activity.targets || []
    targets.forEach(function (item, index) {
      const option = el("option", "", (item.id || "none") + " evidence " + item.evidenceIds.join(", "))
      option.value = String(index)
      target.appendChild(option)
    })
    const override = el("input")
    override.value = targets[0] ? targets[0].id : ""
    target.addEventListener("change", function () {
      const chosen = targets[Number(target.value)]
      override.value = chosen ? chosen.id : ""
    })
    const satisfaction = el("select")
    ;["conditional_acceptance", "satisfied", "dissatisfied", "unknown"].forEach(function (item) {
      const option = el("option", "", item)
      option.value = item
      satisfaction.appendChild(option)
    })
    const button = el("button", "", "Submit to engine")
    button.type = "button"
    button.disabled = !activity.available || targets.length === 0
    button.addEventListener("click", function () {
      const chosen = targets[Number(target.value)] || { targetType: activity.targetType, evidenceIds: [] }
      submitActivity(body.revision, {
        action: activity.action,
        actorRole: role.value,
        evidenceIds: chosen.evidenceIds,
        targetType: chosen.targetType || activity.targetType,
        targetId: override.value ? override.value : null,
        satisfactionOutcome: activity.action === "satisfaction_review" ? satisfaction.value : undefined,
      })
    })
    card.appendChild(labeled("Fictional role", role))
    if (targets.length) card.appendChild(labeled("Evidence reference", target))
    card.appendChild(labeled("Target sent to the engine", override))
    if (activity.action === "satisfaction_review") card.appendChild(labeled("Satisfaction outcome on the act", satisfaction))
    card.appendChild(button)
    return card
  }

  function labeled(text, control) {
    const wrap = el("label", "", text)
    wrap.appendChild(control)
    return wrap
  }

  function renderDesk(body) {
    desk.replaceChildren()
    const record = body && body.desk
    if (!record || !body.profileReady) return
    const identified = (body.decisions || []).some(function (item) { return item.action === "identity_confirmation" && item.outcome === "applied" })
    const panel = el("section", "panel")
    panel.appendChild(el("h2", "", "Operational desk"))
    panel.appendChild(el("p", "callout", record.limitation || "An operator record does not authorize closure."))
    panel.appendChild(el("p", "muted", "Lifecycle " + (record.lifecycle || "unknown") + ". Closure readiness " + (record.closureReadiness || "not assessed") + ". Operator notes are not source-system evidence."))
    const filters = el("div", "controls")
    ;[["all", "All work"], ["quick_win", "Quick wins"], ["core_investigation", "Core investigations"], ["routine_support", "Routine support"], ["concern", "Concerns"], ["engineering", "Engineering"], ["commitment", "Commitments"]].forEach(function (pair) {
      const button = el("button", "", pair[1])
      button.type = "button"
      button.addEventListener("click", function () { deskCategory = pair[0]; renderDesk(body) })
      filters.appendChild(button)
    })
    ;[["all", "Any status"], ["pending", "Pending"], ["in_progress", "In progress"], ["blocked", "Blocked"], ["completed", "Completed"]].forEach(function (pair) {
      const button = el("button", "", pair[1])
      button.type = "button"
      button.addEventListener("click", function () { deskStatus = pair[0]; renderDesk(body) })
      filters.appendChild(button)
    })
    panel.appendChild(filters)
    const tasks = (record.tasks || []).filter(function (task) {
      return (deskCategory === "all" || task.category === deskCategory) && (deskStatus === "all" || task.status === deskStatus)
    })
    if (!tasks.length) panel.appendChild(el("p", "muted", "No operational items match this filter."))
    tasks.forEach(function (task) {
      const card = el("article", "activity")
      card.appendChild(el("h3", "", task.label))
      card.appendChild(el("p", "", task.categoryLabel + ". Status " + task.status.replace(/_/g, " ") + "."))
      const details = document.createElement("details")
      details.appendChild(Object.assign(document.createElement("summary"), { textContent: "Technical details" }))
      details.appendChild(el("p", "muted", "Identifier " + task.id + ". Evidence " + ((task.evidenceIds || []).join(", ") || "none") + "."))
      card.appendChild(details)
      panel.appendChild(card)
    })
    panel.appendChild(el("h3", "", "Responsibilities"))
    ;(record.responsibilities || []).forEach(function (duty) {
      const confirmed = duty.confirmed ? "Confirmed owner" : duty.pending ? "Pending acceptance" : "Proposed owner"
      panel.appendChild(el("p", "", duty.duty + ". " + confirmed + ". Role " + duty.role + ". A follow-up does not confirm this responsibility."))
    })
    if (identified) {
      panel.appendChild(taskForm(body, tasks.length ? tasks : record.tasks || []))
      panel.appendChild(noteForm(body, record.tasks || []))
      panel.appendChild(blockerForm(body, record.tasks || []))
      panel.appendChild(followForm(body, record.tasks || []))
      const later = el("button", "", "Append later fictional evidence")
      later.type = "button"
      later.addEventListener("click", function () { appendLater(body.revision) })
      panel.appendChild(later)
    } else {
      panel.appendChild(el("p", "muted", "Operational records wait for identity confirmation."))
    }
    panel.appendChild(el("h3", "", "Open blockers"))
    const openBlockers = (record.blockers || []).filter(function (item) { return item.status === "open" })
    if (!openBlockers.length) panel.appendChild(el("p", "muted", "No open blockers. A blocker is not a closure prerequisite."))
    openBlockers.forEach(function (item) { panel.appendChild(blockerLine(body, item)) })
    panel.appendChild(el("h3", "", "Upcoming follow-ups"))
    const openFollows = (record.followUps || []).filter(function (item) { return item.status === "open" })
    if (!openFollows.length) panel.appendChild(el("p", "muted", "No open follow-ups."))
    openFollows.forEach(function (item) { panel.appendChild(followLine(body, item)) })
    panel.appendChild(el("h3", "", "Notes"))
    if (!(record.notes || []).length) panel.appendChild(el("p", "muted", "No operator notes."))
    ;(record.notes || []).forEach(function (note) {
      panel.appendChild(el("p", "", note.actorRole + " on " + note.targetId + ": " + note.text + " Recorded " + note.receivedAt + ". Fictional time " + note.fictionalAt + ". Revision " + note.recordedRevision + "."))
    })
    panel.appendChild(el("h3", "", "Recent activity"))
    ;(record.contributions || []).slice(-8).forEach(function (item) {
      panel.appendChild(el("p", "", item.role + " " + item.activity.replace(/_/g, " ") + " on " + item.target + ". Outcome " + item.outcome + ". " + item.at + "."))
    })
    desk.appendChild(panel)
  }

  function taskForm(body, tasks) {
    const wrap = el("div", "controls")
    const target = taskSelect(tasks)
    const status = el("select")
    ;[["pending", "Pending"], ["in_progress", "In progress"], ["blocked", "Blocked"], ["completed", "Completed"]].forEach(function (pair) {
      const option = el("option", "", pair[1])
      option.value = pair[0]
      status.appendChild(option)
    })
    const button = el("button", "", "Update task status")
    button.type = "button"
    button.addEventListener("click", function () {
      const chosen = tasks[Number(target.value)]
      if (!chosen) return
      postDesk(body, { command: "task_status", actorRole: "technical_support", targetType: "action", targetId: chosen.id, text: "", evidenceIds: [], status: status.value, dueAt: null })
    })
    wrap.appendChild(labeled("Action", target))
    wrap.appendChild(labeled("Operational status", status))
    wrap.appendChild(button)
    return wrap
  }

  function noteForm(body, tasks) {
    const wrap = el("div", "controls")
    const target = taskSelect(tasks)
    const text = document.createElement("textarea")
    text.maxLength = 400
    const button = el("button", "", "Add operational note")
    button.type = "button"
    button.addEventListener("click", function () {
      const chosen = tasks[Number(target.value)] || { id: payload.workspaceId, evidenceIds: [] }
      postDesk(body, { command: "note", actorRole: "technical_support", targetType: chosen.id === payload.workspaceId ? "workspace" : "action", targetId: chosen.id, text: text.value, evidenceIds: [], status: "", dueAt: null })
    })
    wrap.appendChild(labeled("Note target", target))
    wrap.appendChild(labeled("Note", text))
    wrap.appendChild(button)
    return wrap
  }

  function blockerForm(body, tasks) {
    const wrap = el("div", "controls")
    const target = taskSelect(tasks)
    const text = document.createElement("textarea")
    text.maxLength = 400
    const button = el("button", "", "Create blocker")
    button.type = "button"
    button.addEventListener("click", function () {
      const chosen = tasks[Number(target.value)]
      if (!chosen || !(chosen.evidenceIds || []).length) {
        showBanner("A blocker needs an item that already has evidence.")
        return
      }
      postDesk(body, { command: "blocker", actorRole: "technical_support", targetType: "action", targetId: chosen.id, text: text.value, evidenceIds: chosen.evidenceIds.slice(0, 1), status: "", dueAt: null })
    })
    wrap.appendChild(labeled("Blocker target", target))
    wrap.appendChild(labeled("Blocker", text))
    wrap.appendChild(button)
    return wrap
  }

  function followForm(body, tasks) {
    const wrap = el("div", "controls")
    const target = taskSelect(tasks)
    const text = document.createElement("textarea")
    text.maxLength = 400
    const due = document.createElement("input")
    due.placeholder = "Optional fictional due date"
    const button = el("button", "", "Create follow-up")
    button.type = "button"
    button.addEventListener("click", function () {
      const chosen = tasks[Number(target.value)]
      if (!chosen) return
      postDesk(body, { command: "follow_up", actorRole: "technical_support", targetType: "responsibility", targetId: chosen.id, text: text.value, evidenceIds: [], status: "", dueAt: due.value || null })
    })
    wrap.appendChild(labeled("Follow-up target", target))
    wrap.appendChild(labeled("Follow-up", text))
    wrap.appendChild(labeled("Optional due date", due))
    wrap.appendChild(button)
    return wrap
  }

  function blockerLine(body, item) {
    const wrap = el("article", "activity")
    wrap.appendChild(el("p", "", "Blocker on " + item.targetId + ". " + item.text + " Proposed role " + item.role + ". Evidence " + item.evidenceIds.join(", ") + "."))
    const button = el("button", "", "Address blocker")
    button.type = "button"
    button.addEventListener("click", function () {
      postDesk(body, { command: "address_blocker", actorRole: item.role, targetType: "blocker", targetId: item.deskId, text: "", evidenceIds: [], status: "", dueAt: null })
    })
    wrap.appendChild(button)
    return wrap
  }

  function followLine(body, item) {
    const wrap = el("article", "activity")
    wrap.appendChild(el("p", "", "Follow-up on " + item.targetId + ". " + item.text + (item.dueAt ? " Due " + item.dueAt + "." : " No due date was supplied.")))
    const button = el("button", "", "Complete follow-up")
    button.type = "button"
    button.addEventListener("click", function () {
      postDesk(body, { command: "complete_follow_up", actorRole: item.role, targetType: "follow_up", targetId: item.deskId, text: "", evidenceIds: [], status: "", dueAt: null })
    })
    wrap.appendChild(button)
    return wrap
  }

  function taskSelect(tasks) {
    const select = el("select")
    tasks.forEach(function (task, index) {
      const option = el("option", "", task.label + " (" + task.status.replace(/_/g, " ") + ")")
      option.value = String(index)
      select.appendChild(option)
    })
    return select
  }

  function postDesk(body, fields) {
    showBanner("Recording an operational item. This does not change concern disposition or closure.")
    return fetch("/api/desk", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        workspaceId: payload.workspaceId,
        expectedRevision: body.revision,
        requestId: requestId(),
        command: fields.command,
        actorRole: fields.actorRole,
        targetType: fields.targetType,
        targetId: fields.targetId,
        text: fields.text,
        evidenceIds: fields.evidenceIds,
        status: fields.status,
        dueAt: fields.dueAt,
      }),
    }).then(function (response) { return response.json() }).then(function (result) {
      if (!result.ok) showBanner("The operational record was not saved. " + (result.errors || []).join(" "))
      else showBanner("Recorded " + result.deskId + ". Closure readiness is unchanged by this record.")
      return loadLifecycle(payload.workspaceId)
    })
  }

  function appendLater(revision) {
    showBanner("Appending a later fictional status. This is not a writeback to Salesforce or Jira.")
    return fetch("/api/evidence", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ workspaceId: payload.workspaceId, expectedRevision: revision, requestId: requestId() }),
    }).then(function (response) { return response.json() }).then(function (result) {
      if (!result.ok) showBanner("Later evidence was not appended. " + (result.errors || []).join(" "))
      else showBanner("Later fictional evidence was appended. The earlier assessment snapshot was kept.")
      if (result.ok && result.files) applyWorkspace(result, true)
      return loadLifecycle(payload.workspaceId)
    })
  }

  function renderReports(body) {
    reports.replaceChildren()
    if (!body || !body.profileReady) return
    const identified = (body.decisions || []).some(function (item) { return item.action === "identity_confirmation" && item.outcome === "applied" })
    const panel = el("section", "panel")
    panel.appendChild(el("h2", "", "Reporting center"))
    panel.appendChild(el("p", "muted", "A saved report is a fictional local snapshot. Generating one does not advance the lifecycle, send the file, or archive it."))
    if (!identified) {
      panel.appendChild(el("p", "", "Reports wait for identity confirmation."))
      reports.appendChild(panel)
      return
    }
    const type = el("select")
    ;[
      ["executive", "Executive escalation summary"],
      ["progress", "Progress report"],
      ["responsibility", "Stakeholder responsibility report"],
      ["concerns", "Operational concerns and engineering dependencies"],
      ["closure_readiness", "Closure readiness report"],
      ["final", "Final escalation report"],
      ["historical", "Historical escalation report"],
      ["agency_history", "Agency escalation history"],
    ].forEach(function (pair) {
      const option = el("option", "", pair[1])
      option.value = pair[0]
      type.appendChild(option)
    })
    const cutoff = el("select")
    ;(body.cutoffs || []).forEach(function (stamp) {
      const option = el("option", "", stamp)
      option.value = stamp
      cutoff.appendChild(option)
    })
    const button = el("button", "", "Generate report")
    button.type = "button"
    button.disabled = cutoff.options.length === 0
    button.addEventListener("click", function () {
      if (!cutoff.value) {
        showBanner("Choose a fictional cutoff before generating a report.")
        return
      }
      generateSaved(body, type.value, cutoff.value)
    })
    const preview = el("div", "stack")
    const history = el("div", "stack")
    ;(body.savedReports || []).forEach(function (item) {
      const row = el("p", "", item.reportId + " " + item.reportType + " cutoff " + item.cutoff + " status " + item.status)
      const open = el("button", "", "Reopen")
      open.type = "button"
      open.addEventListener("click", function () { reopenReport(item.reportId, preview) })
      const link = el("a", "", "Download fictional Markdown")
      link.href = "/api/report/export?workspaceId=" + encodeURIComponent(payload.workspaceId) + "&reportId=" + encodeURIComponent(item.reportId)
      row.appendChild(document.createTextNode(" "))
      row.appendChild(open)
      row.appendChild(document.createTextNode(" "))
      row.appendChild(link)
      history.appendChild(row)
    })
    panel.appendChild(labeled("Report type", type))
    panel.appendChild(labeled("Fictional cutoff", cutoff))
    panel.appendChild(button)
    panel.appendChild(el("h3", "", "Saved reports"))
    if ((body.savedReports || []).length === 0) history.appendChild(el("p", "empty", "No saved report yet."))
    panel.appendChild(history)
    panel.appendChild(el("h3", "", "Preview"))
    panel.appendChild(preview)
    reports.appendChild(panel)
  }

  function generateSaved(body, reportType, cutoff) {
    showBanner("Generating a fictional report. This does not change the lifecycle.")
    return fetch("/api/report", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        workspaceId: payload.workspaceId,
        expectedRevision: body.revision,
        requestId: requestId(),
        reportType: reportType,
        cutoff: cutoff,
      }),
    }).then(function (response) { return response.json() }).then(function (result) {
      if (!result.ok) showBanner("The report was not saved. " + (result.errors || []).join(" "))
      else showBanner("Saved " + result.reportId + " as " + result.status + ". The lifecycle was not advanced.")
      return loadLifecycle(payload.workspaceId)
    })
  }

  function reopenReport(reportId, preview) {
    const target = "/api/report?workspaceId=" + encodeURIComponent(payload.workspaceId) + "&reportId=" + encodeURIComponent(reportId)
    return fetch(target).then(function (response) { return response.json() }).then(function (result) {
      preview.replaceChildren()
      if (!result.ok) {
        preview.appendChild(el("p", "", (result.errors || ["report was not found"]).join(" ")))
        return
      }
      preview.appendChild(el("p", "muted", result.reportId + " " + result.status + " cutoff " + result.cutoff))
      view.paintReport(preview, result.content, document)
    })
  }

  function renderIntelligence(record) {
    intelligence.replaceChildren()
    if (!record) return
    intelligence.appendChild(intelligencePanel(record))
  }

  function intelligencePanel(record) {
    const panel = el("section", "panel")
    panel.appendChild(el("h2", "", "Intelligence proposals"))
    panel.appendChild(el("p", "callout", "Deterministic structured-evidence analysis. This is not AI-powered natural-language reasoning."))
    panel.appendChild(el("p", "", "Recommendations are not confirmed decisions. The engine applies or refuses lifecycle acts."))
    panel.appendChild(el("p", "muted", "Proposer " + (record.proposerId || "none") + " " + (record.proposerVersion || "") + ". Cutoff " + (record.cutoff || "not assessed") + "."))
    panel.appendChild(el("p", "", "Recommendation: " + (record.recommendation || "Unavailable") + "."))
    if (record.rejected || (record.failures && record.failures.length)) {
      panel.appendChild(el("p", "refused", "Proposal processing failed. " + (record.failures || []).join(" ")))
    }
    const lines = []
    ;(record.conditions || []).forEach(function (condition) {
      lines.push("Proposed condition " + condition.name + ": " + condition.result + ". Evidence " + ((condition.evidenceIds || []).join(", ") || "none") + ".")
    })
    ;(record.quickWins || []).forEach(function (item) { lines.push(proposalLine("Quick win", item)) })
    ;(record.coreInvestigations || []).forEach(function (item) { lines.push(proposalLine("Core investigation", item)) })
    ;(record.routineSupport || []).forEach(function (item) { lines.push(proposalLine("Routine support", item)) })
    ;(record.proposedResponsibilities || []).forEach(function (item) {
      lines.push("Proposed responsibility " + item.role + ". Evidence " + ((item.evidenceIds || []).join(", ") || "none") + ". Not a confirmed owner.")
    })
    ;(record.missing || []).forEach(function (item) { lines.push("Missing information: " + item + ".") })
    ;(record.questions || []).forEach(function (item) { lines.push("Unresolved question: " + item) })
    ;(record.limitations || []).forEach(function (item) { lines.push("Limitation: " + item) })
    if (!lines.length) lines.push("No proposal is available.")
    lines.forEach(function (line) { panel.appendChild(el("p", "", line)) })
    return panel
  }

  function proposalLine(kind, item) {
    return kind + " " + item.sourceId + ". Severity " + (item.severity || "unknown") + ". Impact " + (item.impact || "unknown") + ". Evidence " + ((item.evidenceIds || []).join(", ") || "none") + "."
  }

  function renderSources(rows) {
    sources.replaceChildren()
    ;(rows || []).forEach(function (item) {
      const card = el("article", "activity")
      card.appendChild(el("h3", "", item.source))
      card.appendChild(el("p", "", item.availability))
      const count = item.coverage === "empty"
        ? "Records: 0. This is a confirmed empty result."
        : item.coverage === "unavailable" || item.coverage === "failed"
          ? "No record count. This is not a confirmed empty result."
          : item.recordCount === null
            ? "Not retrieved. This is not zero records."
            : "Records: " + item.recordCount
      card.appendChild(el("p", "muted", "Coverage: " + item.coverage + ". " + count))
      if (item.excludedCount) card.appendChild(el("p", "", "Excluded records: " + item.excludedCount + ". Identifiers from outside this agency are not shown."))
      if (item.snapshotId) card.appendChild(el("p", "muted", "Snapshot " + item.snapshotId))
      if (item.missing && item.missing.length) card.appendChild(el("p", "", "Missing: " + item.missing.join(", ")))
      if (item.errors && item.errors.length) card.appendChild(el("p", "refused", item.errors.join(" ")))
      if (item.evidenceRefs && item.evidenceRefs.length) card.appendChild(el("p", "", "Evidence: " + item.evidenceRefs.join(", ")))
      sources.appendChild(card)
    })
  }

  function attachSelectedProfile(revision, datasetId) {
    showBanner("Selecting the fictional source dataset. This does not confirm identity.")
    return fetch("/api/sources", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        workspaceId: payload.workspaceId,
        expectedRevision: revision,
        datasetId: datasetId,
        requestId: requestId(),
      }),
    }).then(function (response) { return response.json() }).then(function (body) {
      if (!body.ok) {
        showBanner("The dataset was not selected. " + (body.errors || []).join(" "))
        return
      }
      applyWorkspace(body, true)
    })
  }

  function submitActivity(revision, attempt) {
    const body = {
      workspaceId: payload.workspaceId,
      expectedRevision: revision,
      requestId: requestId(),
      action: attempt.action,
      actorRole: attempt.actorRole,
      evidenceIds: attempt.evidenceIds,
      targetType: attempt.targetType,
      targetId: attempt.targetId,
    }
    if (attempt.satisfactionOutcome) body.satisfactionOutcome = attempt.satisfactionOutcome
    showBanner("Submitting " + attempt.action + ". The engine will apply or refuse it.")
    return fetch("/api/acts", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body),
    }).then(function (response) { return response.json() }).then(function (result) {
      const follow = result.ok && result.files ? applyWorkspace(result, true) : (payload ? loadLifecycle(payload.workspaceId) : null)
      if (result.outcome === "applied") showBanner("The engine applied " + result.actId + " at fictional time " + result.fictionalAt + ".")
      else if (result.outcome === "refused") showBanner("The engine refused " + (result.actId || "the attempt") + ". " + (result.refusalReason || ""))
      else showBanner("The engine did not record the attempt. " + (result.errors || []).join(" "))
      return follow
    })
  }

  function openWorkspace(id) {
    showBanner("Opening " + id + ". The engine is recomputing this workspace.")
    return fetch("/api/resume", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ workspaceId: id }),
    }).then(function (response) {
      return response.json()
    }).then(function (body) {
      if (!body.ok) {
        showBanner("The engine rejected this workspace. " + (body.errors || []).join(" "))
        showDirectory()
        return
      }
      applyWorkspace(body, true)
    })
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
      if (body.csrfToken) csrfToken = body.csrfToken
      scenarioSelect.replaceChildren()
      agencySelect.replaceChildren()
      scenarioTitles = {}
      agencyTitles = {}
      for (const scenario of body.scenarios) {
        scenarioTitles[scenario.id] = scenario.title
        const option = el("option", "", scenario.title)
        option.value = scenario.id
        scenarioSelect.appendChild(option)
      }
      for (const agency of body.agencies || []) {
        agencyTitles[agency.agencyId] = agency.label
        const option = el("option", "", agency.label)
        option.value = agency.agencyId
        agencySelect.appendChild(option)
      }
    })
  }

  resumeButton.addEventListener("click", function () {
    resumeButton.disabled = true
    showBanner("Resuming the saved fictional workspace. The engine is recomputing this run.")
    const chosen = directoryRows.filter(function (item) {
      return item.fixtureId === scenarioSelect.value && item.available
    }).sort(function (left, right) {
      return left.createdAt < right.createdAt ? -1 : 1
    }).pop()
    if (!chosen) {
      showBanner("Run this scenario before resuming it. The fixture id is not a workspace id.")
      resumeButton.disabled = false
      return
    }
    fetch("/api/resume", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ workspaceId: chosen.workspaceId }),
    }).then(function (response) {
      return response.json()
    }).then(function (body) {
      if (!body.ok) {
        payload = null
        showBanner("The engine rejected this resume. " + (body.errors || []).join(" "))
        renderNav()
        renderMain()
        return
      }
      applyWorkspace(body, false)
    }).catch(function () {
      showBanner("The local server did not return a resumed workspace.")
    }).then(function () {
      resumeButton.disabled = false
    })
  })

  runButton.addEventListener("click", function () {
    runButton.disabled = true
    showBanner("Running the selected fictional fixture. The engine is producing this run.")
    fetch("/api/run", {
      method: "POST",
      headers: authHeaders(),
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
      payload = null
      showBanner("Saved workspace " + body.workspaceId + " for fixture " + body.fixtureId + ". The fixture id is not the workspace id. Open it from the directory. This file is not a production ledger or an archive.")
      runMeta.textContent = "Workspace directory"
      return loadWorkspaces().then(function () { showDirectory() })
    }).catch(function () {
      showBanner("The local server did not return a run.")
    }).then(function () {
      runButton.disabled = false
    })
  })

  createButton.addEventListener("click", function () {
    createButton.disabled = true
    showBanner("Creating a preliminary workspace for the selected fictional candidate.")
    fetch("/api/workspaces", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ agencyId: agencySelect.value }),
    }).then(function (response) {
      return response.json()
    }).then(function (body) {
      if (!body.ok) {
        showBanner("The workspace was not created. " + (body.errors || []).join(" "))
        showDirectory()
        return
      }
      applyWorkspace(body, true)
      return loadWorkspaces()
    }).catch(function () {
      showBanner("The local server did not return a new workspace.")
    }).then(function () {
      createButton.disabled = false
    })
  })

  directoryBack.addEventListener("click", function () {
    showDirectory()
    loadWorkspaces().catch(function () {
      showBanner("The workspace directory could not be loaded from the local server.")
    })
  })

  renderNav()
  showDirectory()
  loadScenarios().then(loadWorkspaces).catch(function () {
    showBanner("The scenario list could not be loaded from the local server.")
  })
})()
