(function () {
  const view = globalThis.SentinelView
  const scenarioSelect = document.querySelector("#scenario")
  const agencySelect = document.querySelector("#agency")
  const runButton = document.querySelector("#run")
  const createButton = document.querySelector("#create")
  const resumeButton = document.querySelector("#resume")
  const directory = document.querySelector("#view-directory")
  const workspaceList = document.querySelector("#workspace-list")
  const directorySearch = document.querySelector("#directory-search")
  const directoryMode = document.querySelector("#directory-mode")
  const directorySort = document.querySelector("#directory-sort")
  const viewTitle = document.querySelector("#view-title")
  const shellAgency = document.querySelector("#shell-agency")
  const shellWorkspace = document.querySelector("#shell-workspace")
  const shellStage = document.querySelector("#shell-stage")
  const overview = document.querySelector("#overview")
  const responsibilities = document.querySelector("#responsibilities")
  const agencyHistory = document.querySelector("#agency-history")
  const nav = document.querySelector("#nav")
  const main = document.querySelector("#main")
  const banner = document.querySelector("#banner")
  const runMeta = document.querySelector("#run-meta")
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
  let lifecycleBody = null
  let sectionId = "directory"
  let scenarioTitles = {}
  let agencyTitles = {}
  let directoryRows = []
  let csrfToken = ""
  const drafts = { note: "", blocker: "", follow: "", due: "", status: "pending" }

  function el(tag, className, text) {
    return view.create(document, tag, className, text)
  }

  function showBanner(text, tone) {
    banner.textContent = text
    banner.className = "banner" + (tone ? " " + tone : "")
  }

  function showView(id) {
    sectionId = id
    view.APP_VIEWS.forEach(function (item) {
      const node = document.querySelector("#view-" + item.id)
      if (node) node.hidden = item.id !== id
    })
    main.hidden = true
    const current = view.APP_VIEWS.filter(function (item) { return item.id === id })[0]
    viewTitle.textContent = current ? current.label : "Project Sentinel"
    renderNav()
    if (id === "directory") loadWorkspaces().catch(function () { showBanner("The workspace directory could not be loaded from the local server.", "error") })
    if (id === "overview") renderOverviewPanel()
    if (id === "history") renderAgencyHistory(lifecycleBody)
    if (id === "integrations") loadIntegrations()
    if (id === "actions") loadInterventions()
    if (payload && payload.mode !== "coordination") paintScenario(id)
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

  function concernDisposition(value) {
    if (value === "unknown") return "Unknown"
    return view.label(value)
  }

  function displayValue(value) {
    return value === null || value === undefined || value === "" ? "Unavailable" : String(value)
  }

  function renderNav() {
    nav.replaceChildren()
    view.APP_VIEWS.forEach(function (item) {
      const button = el("button", "nav-button" + (item.id === sectionId ? " active" : ""))
      button.type = "button"
      button.textContent = item.label
      if (item.id === sectionId) button.setAttribute("aria-current", "page")
      button.addEventListener("click", function () { showView(item.id) })
      nav.appendChild(button)
    })
  }

  function renderOverview(summary) {
    const wrap = el("div")
    const outcome = el("section", "panel")
    outcome.appendChild(el("h2", "", "Latest operational assessment"))
    const latestName = summary.latestOperationalAssessment || summary.operationalAssessment
    const headline = latestName ? view.label(latestName) : "Run the playbook to see an outcome."
    outcome.appendChild(el("p", latestName === "supported" ? "callout" : "callout caution", headline))
    if (summary.latestAsOf) outcome.appendChild(el("p", "", "Latest operational assessment as of " + summary.latestAsOf + ". This uses evidence available at the final report clock. It is not closure readiness, not the recorded closure, and not standing."))
    if (summary.initialAsOf) outcome.appendChild(el("p", "", "Initial assessment cutoff: " + summary.initialAsOf + "."))
    if (summary.readinessAsOf) outcome.appendChild(el("p", "", "Historical closure readiness cutoff: " + summary.readinessAsOf + "."))
    if (summary.assessmentAsOf && summary.concerns) {
      const recorded = {}
      summary.concerns.forEach(function (row) { recorded[row.disposition] = (recorded[row.disposition] || 0) + 1 })
      outcome.appendChild(el("p", "", "Recorded closure assessment as of " + summary.assessmentAsOf + (summary.recordedClosureAt ? " (closure attempt " + summary.recordedClosureAt + ")" : "") + ". " + ["mitigated", "resolved", "transferred", "outstanding", "unknown"].map(function (name) {
        return concernDisposition(name) + " " + (recorded[name] || 0)
      }).join(". ") + "."))
    }
    if (summary.workaroundLine) outcome.appendChild(el("p", "", "Workaround validation: " + summary.workaroundLine))
    if (summary.standingLine) outcome.appendChild(el("p", "", summary.standingLine))
    const shownConcerns = summary.latestConcerns && summary.latestConcerns.length ? summary.latestConcerns : summary.concerns
    if (shownConcerns && shownConcerns.length) {
      const tally = {}
      shownConcerns.forEach(function (row) { tally[row.disposition] = (tally[row.disposition] || 0) + 1 })
      outcome.appendChild(el("p", "", "Latest concern dispositions. " + ["mitigated", "resolved", "transferred", "outstanding", "unknown"].map(function (name) {
        return concernDisposition(name) + " " + (tally[name] || 0)
      }).join(". ") + "."))
    }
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
    stats.appendChild(stat("Open management questions", summary.unresolved ? String(summary.unresolved.length) : "Unavailable"))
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
    wrap.appendChild(el("p", "muted", "Closure readiness stays active once a formal escalation exists. That word is not the closure decision, and standing is a separate act."))

    if (shownConcerns && shownConcerns.length > 0) {
      const concerns = el("section", "panel")
      concerns.appendChild(el("h2", "", "Latest operational concerns"))
      concerns.appendChild(el("p", "muted", "A concern disposition is computed from evidence. It is not a task status, not closure readiness, and not standing."))
      const tableRows = shownConcerns.map(function (row) {
        return [row.id, concernDisposition(row.disposition), row.reason.replace(/_/g, " "), (row.evidenceIds || []).join(", ")]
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
    showView("directory")
    runMeta.textContent = "Workspace directory"
  }

  function refreshShell() {
    const summary = currentSummary()
    const agencyId = payload && payload.agencyId
    shellAgency.textContent = payload ? (agencyTitles[agencyId] || agencyId || "Agency unavailable") : "No agency selected"
    shellWorkspace.textContent = payload ? payload.workspaceId + (payload.mode === "scenario" ? " · demonstration" : " · interactive") : "No workspace open"
    const stageName = summary && summary.stoppingPoint ? view.label(summary.stoppingPoint) : "No lifecycle stage"
    shellStage.textContent = payload ? stageName : "No lifecycle stage"
    if (summary && summary.stoppingPoint) runMeta.textContent = payload.workspaceId + " · " + summary.stoppingPoint
  }

  function currentSummary() {
    if (!payload) return null
    const base = view.summarize(payload)
    const state = lifecycleBody && lifecycleBody.state
    if (!state) return base
    if (state.stoppingPoint) base.stoppingPoint = state.stoppingPoint
    if (state.operationalAssessment) base.operationalAssessment = state.operationalAssessment
    if (state.concerns) base.concerns = state.concerns
    if (state.latestConcerns) base.latestConcerns = state.latestConcerns
    if (state.latestOperationalAssessment) base.latestOperationalAssessment = state.latestOperationalAssessment
    if (state.latestAsOf) base.latestAsOf = state.latestAsOf
    if (state.assessmentAsOf) base.assessmentAsOf = state.assessmentAsOf
    if (state.initialAsOf) base.initialAsOf = state.initialAsOf
    if (state.readinessAsOf) base.readinessAsOf = state.readinessAsOf
    if (state.recordedClosureAt) base.recordedClosureAt = state.recordedClosureAt
    if (state.responsibilities) base.responsibilities = state.responsibilities
    if (state.lifecycle) base.lifecycle = state.lifecycle
    if (state.intelligence) base.intelligence = state.intelligence
    if (state.closure) {
      base.closureDecision = state.closure.decision || base.closureDecision
      base.blockers = state.closure.blockers || base.blockers
    }
    if (state.satisfaction) base.satisfaction = state.satisfaction
    return base
  }

  function authHeaders() {
    return {
      "Content-Type": "application/json",
      "X-Sentinel-CSRF": csrfToken,
    }
  }

  function renderDirectory(rows) {
    directoryRows = rows || []
    paintDirectory()
  }

  function paintDirectory() {
    workspaceList.replaceChildren()
    const shown = view.sortDirectory(view.filterDirectory(directoryRows, directorySearch.value, directoryMode.value), directorySort.value)
    workspaceList.appendChild(el("p", "muted", shown.length + " of " + directoryRows.length + " local files. This is not a formal escalation count."))
    if (directoryRows.length === 0) {
      workspaceList.appendChild(el("p", "empty", "No saved workspaces yet. Create a new workspace or run a fictional demonstration."))
      return
    }
    if (shown.length === 0) {
      workspaceList.appendChild(el("p", "empty", "No workspace matches this search."))
      return
    }
    const table = el("table", "data-table directory-table")
    const head = el("tr")
    ;["Agency", "Workspace", "Mode", "Last recorded activity", "Revision", ""].forEach(function (name) {
      head.appendChild(el("th", "", name))
    })
    table.appendChild(head)
    shown.forEach(function (item) {
      const row = el("tr")
      const agency = item.mode === "coordination"
        ? (agencyTitles[item.agencyId] || item.agencyId || "Unavailable")
        : (scenarioTitles[item.fixtureId] || item.fixtureId || "Demonstration")
      row.appendChild(el("td", "", agency))
      row.appendChild(el("td", "", item.workspaceId))
      const mode = el("td")
      mode.appendChild(el("span", item.mode === "scenario" ? "pill demo" : "pill", item.mode === "scenario" ? "Demonstration" : "Interactive"))
      row.appendChild(mode)
      row.appendChild(el("td", "", item.available ? (item.lastActivity || "Unavailable") : "Unavailable"))
      row.appendChild(el("td", "", item.revision || "Unavailable"))
      const action = el("td")
      const open = el("button", "", "Open workspace")
      open.type = "button"
      open.disabled = item.available !== true
      open.addEventListener("click", function () { openWorkspace(item.workspaceId) })
      action.appendChild(open)
      row.appendChild(action)
      table.appendChild(row)
    })
    workspaceList.appendChild(table)
  }

  function loadWorkspaces() {
    return fetch("/api/workspaces").then(function (response) {
      return response.json()
    }).then(function (body) {
      if (body.csrfToken) csrfToken = body.csrfToken
      renderDirectory(body.workspaces || [])
    })
  }

  function applyWorkspace(body, opened, notice) {
    const same = payload && payload.workspaceId === body.workspaceId
    payload = body
    if (!same) {
      lifecycleBody = null
      drafts.note = ""
      drafts.blocker = ""
      drafts.follow = ""
      drafts.due = ""
    }
    const coordination = body.mode === "coordination"
    showBanner(notice || (coordination
      ? "Opened " + body.workspaceId + ". Stage " + (body.stoppingPoint || "unknown") + ". The agency candidate is not an identity confirmation. Gate 2 remains open."
      : "Opened read-only demonstration " + body.workspaceId + ". Demonstrations do not take operational records. Gate 2 remains open."), notice ? "ok" : coordination ? "" : "warn")
    refreshShell()
    showView(same && sectionId !== "directory" ? sectionId : "overview")
    renderOverviewPanel()
    if (coordination) return loadLifecycle(body.workspaceId)
    paintScenario(sectionId)
    return null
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
    lifecycleBody = body
    const stopping = body.state && body.state.stoppingPoint ? body.state.stoppingPoint : "unknown"
    stage.textContent = "Current stage: " + view.label(stopping) + ". Revision " + (body.revision || "unknown") + ". The page does not decide this stage."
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
    renderResponsibilities(body)
    renderAgencyHistory(body)
    renderOverviewPanel()
    refreshShell()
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
    const available = (body.activities || []).filter(function (activity) { return activity.available })
    const unavailable = (body.activities || []).filter(function (activity) { return !activity.available })
    activities.appendChild(el("h2", "", "Available activities"))
    if (!available.length) activities.appendChild(el("p", "empty", "No activity is available at this stage."))
    available.forEach(function (activity) { activities.appendChild(activityCard(activity, body)) })
    activities.appendChild(el("h2", "", "Unavailable activities"))
    if (!unavailable.length) activities.appendChild(el("p", "muted", "Every listed activity is available."))
    unavailable.forEach(function (activity) { activities.appendChild(activityCard(activity, body)) })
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
    card.appendChild(el("h3", "", view.label(activity.action)))
    const details = document.createElement("details")
    details.appendChild(Object.assign(document.createElement("summary"), { textContent: "Technical details" }))
    details.appendChild(el("p", "muted", activity.action))
    card.appendChild(details)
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

  function renderOverviewPanel() {
    overview.replaceChildren()
    if (!payload) {
      overview.appendChild(el("p", "empty", "Open a workspace to see the operational outcome."))
      return
    }
    const summary = currentSummary()
    overview.appendChild(renderOverview(summary))
    const record = lifecycleBody && lifecycleBody.desk
    const counts = el("section", "stats")
    const tasks = record && record.tasks ? record.tasks : []
    const byStatus = function (status) { return tasks.filter(function (task) { return task.status === status }).length }
    counts.appendChild(stat("Tasks pending", tasks.length ? String(byStatus("pending")) : "Unavailable"))
    counts.appendChild(stat("Tasks completed", tasks.length ? String(byStatus("completed")) : "Unavailable"))
    counts.appendChild(stat("Open blockers", record && record.blockers ? String(record.blockers.filter(function (item) { return item.status === "open" }).length) : "Unavailable"))
    const outstanding = summary.responsibilities ? summary.responsibilities.filter(function (row) { return row.status === "outstanding" || row.status === "proposed" }).length : null
    counts.appendChild(stat("Outstanding responsibilities", outstanding === null ? "Unavailable" : String(outstanding)))
    overview.appendChild(counts)
    overview.appendChild(el("p", "muted", "Task status is an operator record. It does not restore a concern, and these rows are not a formal escalation count."))
    const latestRows = summary.latestConcerns && summary.latestConcerns.length ? summary.latestConcerns : summary.concerns
    if (latestRows && latestRows.length) {
      const tally = {}
      latestRows.forEach(function (row) { tally[row.disposition] = (tally[row.disposition] || 0) + 1 })
      const concernStats = el("section", "stats")
      ;["mitigated", "resolved", "transferred", "outstanding", "unknown"].forEach(function (name) {
        concernStats.appendChild(stat(concernDisposition(name), String(tally[name] || 0)))
      })
      overview.appendChild(concernStats)
    } else {
      overview.appendChild(el("p", "muted", "Concern dispositions are unavailable until the engine returns them."))
    }
    const next = lifecycleBody && (lifecycleBody.activities || []).filter(function (item) { return item.available })
    const upcoming = el("section", "panel")
    upcoming.appendChild(el("h2", "", "Next available activities"))
    if (!next || !next.length) upcoming.appendChild(el("p", "empty", next ? "No activity is available." : "Unavailable until the workspace is interactive."))
    else next.slice(0, 4).forEach(function (item) { upcoming.appendChild(el("p", "", view.label(item.action) + ". " + item.reason)) })
    overview.appendChild(upcoming)
    overview.appendChild(el("p", "muted", "Task completion is an operator record. It does not resolve a concern, confirm an owner, or close the escalation. No score is calculated."))
  }

  function renderResponsibilities(body) {
    responsibilities.replaceChildren()
    const panel = el("section", "panel")
    panel.appendChild(el("h2", "", "Stakeholder responsibility matrix"))
    panel.appendChild(el("p", "muted", "Proposed is not confirmed. A simulated closure does not confirm an owner. Technical Support coordination does not confirm Engineering investigation or Engineering delivery."))
    const rows = (body && body.desk && body.desk.responsibilities) || []
    if (!rows.length) {
      panel.appendChild(el("p", "empty", "Responsibilities are unavailable until the engine returns them."))
      responsibilities.appendChild(panel)
      return
    }
    const groups = [
      ["Technical Support coordination", function (duty) { return duty.role === "technical_support" || String(duty.duty).toLowerCase().indexOf("technical support") !== -1 }],
      ["Engineering investigation", function (duty) { return duty.role === "engineering_contact" && String(duty.duty).toLowerCase().indexOf("delivery") === -1 }],
      ["Engineering delivery", function (duty) { return String(duty.duty).toLowerCase().indexOf("delivery") !== -1 }],
    ]
    const used = {}
    groups.forEach(function (group) {
      const found = rows.filter(group[1])
      found.forEach(function (duty) { used[duty.duty + duty.role] = true })
      panel.appendChild(el("h3", "", group[0]))
      if (!found.length) {
        panel.appendChild(el("p", "empty", "None returned for this group."))
        return
      }
      view.paintTable(panel, ["Duty", "Role", "Proposed", "Confirmed", "Status"], found.map(function (duty) {
        return [duty.duty, duty.role, duty.proposed ? "Proposed" : "Not proposed", duty.confirmed ? "Confirmed" : "Not confirmed", duty.pending ? "Outstanding" : duty.confirmed ? "Confirmed" : "Unknown"]
      }), document)
    })
    const rest = rows.filter(function (duty) { return !used[duty.duty + duty.role] })
    if (rest.length) {
      panel.appendChild(el("h3", "", "Other responsibilities"))
      view.paintTable(panel, ["Duty", "Role", "Proposed", "Confirmed", "Status"], rest.map(function (duty) {
        return [duty.duty, duty.role, duty.proposed ? "Proposed" : "Not proposed", duty.confirmed ? "Confirmed" : "Not confirmed", duty.pending ? "Outstanding" : "Unknown"]
      }), document)
    }
    responsibilities.appendChild(panel)
  }

  function renderAgencyHistory(body) {
    agencyHistory.replaceChildren()
    const panel = el("section", "panel")
    panel.appendChild(el("h2", "", "Agency escalation history"))
    panel.appendChild(el("p", "muted", "The verified count is the cited formal source records. The actual total stays unknown. Saved workspaces and repeated demonstrations are not added to that count."))
    if (!payload || payload.mode !== "coordination") {
      panel.appendChild(el("p", "empty", "Open an interactive workspace. A demonstration is not agency history."))
      agencyHistory.appendChild(panel)
      return
    }
    const saved = (body && body.savedReports || []).filter(function (item) { return item.reportType === "agency_history" })
    if (!saved.length) panel.appendChild(el("p", "empty", "No agency history report has been saved. Generate one from the reporting center. Availability is not a completed escalation."))
    saved.forEach(function (item) {
      const row = el("p", "", item.reportId + " cutoff " + item.cutoff + " status " + item.status + " revision " + item.sourceRevision)
      const open = el("button", "secondary", "Reopen")
      open.type = "button"
      open.addEventListener("click", function () {
        const preview = el("div", "stack")
        panel.appendChild(preview)
        reopenReport(item.reportId, preview)
      })
      row.appendChild(document.createTextNode(" "))
      row.appendChild(open)
      panel.appendChild(row)
    })
    agencyHistory.appendChild(panel)
  }

  function paintScenario(viewId) {
    if (!payload || payload.mode === "coordination") return
    const slot = {
      overview: null,
      intelligence: document.querySelector("#engine-intelligence"),
      sources: document.querySelector("#engine-sources"),
      reports: reports,
      history: agencyHistory,
    }[viewId]
    if (viewId === "desk") {
      desk.replaceChildren()
      desk.appendChild(el("p", "callout caution", "This is a read-only demonstration. Operational notes, task updates, and later evidence are not accepted."))
      return
    }
    if (viewId === "lifecycle") {
      stage.textContent = "Demonstration stage: " + view.label(payload.stoppingPoint) + ". The page cannot submit a lifecycle act here."
      activities.replaceChildren()
      activities.appendChild(el("p", "empty", "Lifecycle acts are available in an interactive workspace. This demonstration stays read-only."))
      return
    }
    if (!slot) return
    const files = {
      intelligence: ["assessment.md", "qualification.md"],
      sources: ["cases.md", "jira.md"],
      reports: ["progress.md", "closure-report.md"],
      history: ["history.md"],
    }[viewId] || []
    slot.replaceChildren()
    if (viewId === "reports") {
      slot.appendChild(el("p", "callout caution", "A demonstration does not generate a saved report. The text below is the engine scenario file. It is not a reporting-center snapshot."))
    }
    files.forEach(function (name) {
      const section = el("section", "panel")
      section.appendChild(el("h2", "", name))
      if (!payload.files || !payload.files[name]) {
        section.appendChild(el("p", "empty", view.unavailable(payload.stoppingPoint)))
      } else {
        const body = el("div")
        view.paintReport(body, payload.files[name], document)
        section.appendChild(body)
      }
      slot.appendChild(section)
    })
  }

  function renderDesk(body) {
    desk.replaceChildren()
    const record = body && body.desk
    if (!record || !body.profileReady) {
      desk.appendChild(el("p", "empty", "The operational desk waits for a fictional source dataset."))
      return
    }
    const identified = (body.decisions || []).some(function (item) { return item.action === "identity_confirmation" && item.outcome === "applied" })
    const panel = el("section", "panel")
    panel.appendChild(el("h2", "", "Operational desk"))
    panel.appendChild(el("p", "callout", record.limitation || "An operator record does not authorize closure."))
    panel.appendChild(el("p", "muted", "Lifecycle " + (record.lifecycle || "unknown") + ". Closure readiness " + (record.closureReadiness || "not assessed") + ". A completed task is not a resolved concern. Operator notes are not source-system evidence."))
    const filters = el("div", "controls")
    ;[["all", "All work"], ["quick_win", "Quick wins"], ["core_investigation", "Core investigations"], ["routine_support", "Routine support"], ["concern", "Concerns"], ["engineering", "Engineering"], ["commitment", "Commitments"]].forEach(function (pair) {
      const button = el("button", "secondary" + (deskCategory === pair[0] ? " active" : ""), pair[1])
      button.type = "button"
      button.addEventListener("click", function () { deskCategory = pair[0]; renderDesk(body) })
      filters.appendChild(button)
    })
    ;[["all", "Any status"], ["pending", "Pending"], ["in_progress", "In progress"], ["blocked", "Blocked"], ["completed", "Completed"]].forEach(function (pair) {
      const button = el("button", "secondary" + (deskStatus === pair[0] ? " active" : ""), pair[1])
      button.type = "button"
      button.addEventListener("click", function () { deskStatus = pair[0]; renderDesk(body) })
      filters.appendChild(button)
    })
    panel.appendChild(filters)
    const tasks = (record.tasks || []).filter(function (task) {
      return (deskCategory === "all" || task.category === deskCategory) && (deskStatus === "all" || task.status === deskStatus)
    })
    if (!tasks.length) panel.appendChild(el("p", "muted", "No operational items match this filter."))
    else {
      view.paintTable(panel, ["Work", "Group", "Operator status"], tasks.map(function (task) {
        return [task.label, task.categoryLabel, task.status.replace(/_/g, " ")]
      }), document)
      const details = document.createElement("details")
      details.appendChild(Object.assign(document.createElement("summary"), { textContent: "Technical identifiers" }))
      tasks.forEach(function (task) {
        details.appendChild(el("p", "muted", task.label + " · " + task.id + " · evidence " + ((task.evidenceIds || []).join(", ") || "none")))
      })
      panel.appendChild(details)
    }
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
      if (pair[0] === drafts.status) option.selected = true
      status.appendChild(option)
    })
    status.addEventListener("change", function () { drafts.status = status.value })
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
    text.value = drafts.note
    text.addEventListener("input", function () { drafts.note = text.value })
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
    text.value = drafts.blocker
    text.addEventListener("input", function () { drafts.blocker = text.value })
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
    text.value = drafts.follow
    text.addEventListener("input", function () { drafts.follow = text.value })
    const due = document.createElement("input")
    due.placeholder = "Optional fictional due date"
    due.value = drafts.due
    due.addEventListener("input", function () { drafts.due = due.value })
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
      if (!result.ok) showBanner("The operational record was not saved. " + (result.errors || []).join(" "), "error")
      else {
        if (fields.command === "note") drafts.note = ""
        if (fields.command === "blocker") drafts.blocker = ""
        if (fields.command === "follow_up") { drafts.follow = ""; drafts.due = "" }
        showBanner("Recorded " + result.deskId + ". A task or note does not resolve a concern, and closure readiness is unchanged.", "ok")
      }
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
      if (!result.ok) showBanner("Later evidence was not appended. " + (result.errors || []).join(" "), "error")
      else if (result.files) applyWorkspace(result, true, "Later fictional evidence was appended. The earlier assessment snapshot was kept. This did not close the escalation.")
      else showBanner("Later fictional evidence was appended. The earlier assessment snapshot was kept.", "ok")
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
    if (!(body.savedReports || []).length) history.appendChild(el("p", "empty", "No saved report yet. A missing report is not a completed escalation."))
    else {
      const table = el("table", "data-table")
      const head = el("tr")
      ;["Report", "Type", "Cutoff", "Source revision", "Generated", "Status", ""].forEach(function (name) { head.appendChild(el("th", "", name)) })
      table.appendChild(head)
      body.savedReports.forEach(function (item) {
        const row = el("tr")
        row.appendChild(el("td", "", item.reportId))
        row.appendChild(el("td", "", item.reportType))
        row.appendChild(el("td", "", item.cutoff))
        row.appendChild(el("td", "", item.sourceRevision || "Unavailable"))
        row.appendChild(el("td", "", item.generatedAt || "Unavailable"))
        const status = el("td")
        status.appendChild(el("span", item.status === "simulated" ? "pill ok" : "pill warn", item.status))
        row.appendChild(status)
        const tools = el("td")
        const open = el("button", "secondary", "Reopen")
        open.type = "button"
        open.addEventListener("click", function () { reopenReport(item.reportId, preview) })
        const link = el("a", "", "Download Markdown")
        link.href = "/api/report/export?workspaceId=" + encodeURIComponent(payload.workspaceId) + "&reportId=" + encodeURIComponent(item.reportId)
        tools.appendChild(open)
        tools.appendChild(document.createTextNode(" "))
        tools.appendChild(link)
        row.appendChild(tools)
        table.appendChild(row)
      })
      history.appendChild(table)
    }
    panel.appendChild(labeled("Report type", type))
    panel.appendChild(labeled("Fictional cutoff", cutoff))
    panel.appendChild(button)
    panel.appendChild(el("h3", "", "Saved reports"))
    panel.appendChild(el("p", "muted", "An earlier report stays immutable. Reopening it does not replace it with the current assessment."))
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
      showBanner("Reopened " + result.reportId + " (" + result.status + "). The saved report was not rewritten.", "ok")
      preview.appendChild(el("p", "muted", result.reportId + " · " + result.reportType + " · " + result.status + " · cutoff " + result.cutoff + " · source revision " + (result.sourceRevision || "Unavailable")))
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
    panel.appendChild(el("p", "", "Recommendation: " + (record.recommendation || "Unavailable") + "."))
    const summary = currentSummary()
    if (summary && summary.initialAsOf) panel.appendChild(el("p", "muted", "Initial assessment cutoff " + summary.initialAsOf + ". Latest operational assessment " + (summary.latestAsOf || "unavailable") + ". Historical closure readiness " + (summary.readinessAsOf || "unavailable") + ". Recorded closure " + (summary.recordedClosureAt || "not attempted") + "."))
    if (record.rejected || (record.failures && record.failures.length)) {
      panel.appendChild(el("p", "refused", "Proposal processing failed. " + (record.failures || []).join(" ")))
    }
    const proposalRows = function (items) {
      return (items || []).map(function (item) {
        return [item.sourceId || "Unavailable", item.severity || "unknown", item.impact || "unknown", (item.evidenceIds || []).join(", ") || "none"]
      })
    }
    panel.appendChild(el("h3", "", "Proposed conditions"))
    if (!(record.conditions || []).length) panel.appendChild(el("p", "empty", "No proposed condition."))
    else view.paintTable(panel, ["Condition", "Result", "Evidence"], record.conditions.map(function (condition) {
      return [condition.name, condition.result, (condition.evidenceIds || []).join(", ") || "none"]
    }), document)
    panel.appendChild(el("h3", "", "Quick wins"))
    if (!(record.quickWins || []).length) panel.appendChild(el("p", "empty", "None proposed."))
    else view.paintTable(panel, ["Source", "Severity", "Impact", "Evidence"], proposalRows(record.quickWins), document)
    panel.appendChild(el("h3", "", "Core investigations"))
    if (!(record.coreInvestigations || []).length) panel.appendChild(el("p", "empty", "None proposed."))
    else view.paintTable(panel, ["Source", "Severity", "Impact", "Evidence"], proposalRows(record.coreInvestigations), document)
    panel.appendChild(el("h3", "", "Routine support"))
    if (!(record.routineSupport || []).length) panel.appendChild(el("p", "empty", "None proposed."))
    else view.paintTable(panel, ["Source", "Severity", "Impact", "Evidence"], proposalRows(record.routineSupport), document)
    panel.appendChild(el("h3", "", "Proposed responsibilities"))
    if (!(record.proposedResponsibilities || []).length) panel.appendChild(el("p", "empty", "None proposed."))
    else view.paintTable(panel, ["Role", "Evidence", "Decision"], record.proposedResponsibilities.map(function (item) {
      return [item.role, (item.evidenceIds || []).join(", ") || "none", "Proposed. Not a confirmed owner."]
    }), document)
    panel.appendChild(el("h3", "", "Missing information"))
    if (!(record.missing || []).length) panel.appendChild(el("p", "empty", "None listed."))
    else record.missing.forEach(function (item) { panel.appendChild(el("p", "", item)) })
    ;(record.questions || []).forEach(function (item) { panel.appendChild(el("p", "", "Unresolved question: " + item)) })
    ;(record.limitations || []).forEach(function (item) { panel.appendChild(el("p", "", "Limitation: " + item)) })
    const technical = document.createElement("details")
    technical.appendChild(Object.assign(document.createElement("summary"), { textContent: "Technical details" }))
    technical.appendChild(el("p", "muted", "Proposer " + (record.proposerId || "none") + " " + (record.proposerVersion || "") + ". Cutoff " + (record.cutoff || "not assessed") + "."))
    panel.appendChild(technical)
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
        showBanner("The dataset was not selected. " + (body.errors || []).join(" "), "error")
        return
      }
      applyWorkspace(body, true, "Fictional dataset selected. Identity is not confirmed, and Salesforce and Jira are not opened.")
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
      if (result.outcome === "applied") showBanner("The engine applied " + result.actId + " at fictional time " + result.fictionalAt + ".", "applied")
      else if (result.outcome === "refused") showBanner("The engine refused " + (result.actId || "the attempt") + ". " + (result.refusalReason || "The attempt stays refused."), "refused")
      else showBanner("The engine did not record the attempt. " + (result.errors || []).join(" "), "error")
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
        showView("directory")
        return
      }
      applyWorkspace(body, false)
    }).catch(function () {
      showBanner("The local server did not return a resumed workspace.")
    }).then(function () {
      resumeButton.disabled = false
    })
  })

  function providerLine(card) {
    const article = el("article", "card")
    article.appendChild(el("h2", "", card.label))
    article.appendChild(el("p", "", "Mode: " + card.mode + ". Method: " + card.method + ". Runtime: standalone."))
    article.appendChild(el("p", "", "MCP client: " + (card.mcpClient || "not registered").replaceAll("_", " ") + ". Live reads stay disabled."))
    article.appendChild(el("p", "", "Status: " + card.connectionState.replaceAll("_", " ") + ". Authorization: " + card.authorizationStatus.replaceAll("_", " ") + "."))
    article.appendChild(el("p", "", "Last attempt: " + (card.lastAttemptAt || "none") + ". Last success: " + (card.lastSuccessAt || "none") + ". Freshness: " + card.freshness + "."))
    if (card.blocker) article.appendChild(el("p", "callout caution", card.blocker))
    article.appendChild(el("p", "muted", card.connectionState === "connected" ? "Connected." : "This card is not a verified live connection."))
    return article
  }

  function loadIntegrations() {
    const cards = document.querySelector("#integration-cards")
    const jobs = document.querySelector("#integration-jobs")
    if (!cards || !jobs) return
    fetch("/api/integrations").then(function (response) { return response.json() }).then(function (body) {
      cards.replaceChildren()
      jobs.replaceChildren()
      ;(body.providers || []).forEach(function (card) { cards.appendChild(providerLine(card)) })
      if (!(body.jobs || []).length) jobs.appendChild(el("p", "empty", "No background jobs yet."))
      ;(body.jobs || []).forEach(function (job) {
        jobs.appendChild(el("p", "", job.jobId + " " + job.providerId + " " + job.status + " " + (job.outcome || "pending") + (job.error ? " " + job.error : "")))
      })
    }).catch(function () {
      showBanner("The integration center could not be loaded from the local server.", "error")
    })
  }

  function loadInterventions() {
    const list = document.querySelector("#intervention-list")
    if (!list) return
    fetch("/api/interventions").then(function (response) { return response.json() }).then(function (body) {
      list.replaceChildren()
      const open = body.interventions || []
      if (!open.length) list.appendChild(el("p", "empty", "No open intervention."))
      open.forEach(function (item) {
        const article = el("article", "card")
        article.appendChild(el("h2", "", item.interventionId))
        article.appendChild(el("p", "", item.reason))
        article.appendChild(el("p", "", "Blocker: " + item.blocker))
        article.appendChild(el("p", "", "Minimum action: " + item.minimumAction))
        article.appendChild(el("p", "", "Continues: " + item.continues))
        article.appendChild(el("p", "", "Resumes: " + item.resumes))
        list.appendChild(article)
      })
    }).catch(function () {
      showBanner("Action Required could not be loaded from the local server.", "error")
    })
  }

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
        showView("directory")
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

  ;[directorySearch, directoryMode, directorySort].forEach(function (control) {
    control.addEventListener("input", paintDirectory)
    control.addEventListener("change", paintDirectory)
  })

  renderNav()
  showDirectory()
  loadScenarios().then(loadWorkspaces).catch(function () {
    showBanner("The scenario list could not be loaded from the local server.")
  })
})()
