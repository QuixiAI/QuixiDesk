/* Copyright (c) 2026 QuixiAI. MIT license. Original QuixiDesk workspace. */
(() => {
  "use strict";
  const { api, rpc, copy } = window.quixi;
  const root = document.getElementById("app");
  const state = {
    page: "new",
    id: null,
    sessions: [],
    pendingMessages: new Map(),
    projects: [],
    artifacts: [],
    schedules: [],
    providers: null,
    draft: "",
    attachments: [],
    folder: "",
    project: null,
    permission: "default",
    browser: false,
    browserState: null,
    streams: new Map(),
    transcripts: new Map(),
    drafts: new Map(),
    attachmentDrafts: new Map(),
    stopped: new Set(),
    approvals: new Map(),
    subagents: new Map(),
    collab: new Map(),
    jobs: new Map(),
    turnActivities: new Map(),
    closedActivityGroups: new Set(),
    draftPlanMode: false,
    dockTab: "files",
    collapsed: localStorage.getItem("quixi.sidebar") === "closed",
    settingsTab: "general",
  };
  const icons = {
    plus: "M12 5v14M5 12h14",
    trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
    search: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
    projects: "M3 6h7l2 3h9v11H3zM3 6V4h7l2 2",
    artifacts: "M4 3h12l4 4v14H4zM8 12h8M8 16h5",
    schedule: "M12 7v5l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
    tools: "M4 6h16M4 12h10M4 18h16M17 10v4",
    settings: "M4 7h16M4 17h16M8 4v6M16 14v6",
    sidebar: "M3 4h18v16H3zM9 4v16",
    arrow: "M5 12h14M13 6l6 6-6 6",
    stop: "M6 6h12v12H6z",
    browser: "M3 4h18v16H3zM3 9h18M7 6h.01M10 6h.01",
    folder: "M3 6h7l2 3h9v11H3z",
    close: "M6 6l12 12M18 6L6 18",
    file: "M5 3h9l5 5v13H5zM14 3v6h5",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    check: "M4 12l5 5L20 6",
    back: "M15 5l-7 7 7 7",
    forward: "M9 5l7 7-7 7",
    up: "M12 19V5M6 11l6-6 6 6",
    down: "M12 5v14M6 13l6 6 6-6",
    chat: "M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
    star: "M12 3l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",
    code: "M8 6l-6 6 6 6M16 6l6 6-6 6",
    refresh: "M20 8a9 9 0 1 0 1 7M20 3v6h-6",
    spark: "M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z",
    bot: "M12 3v3M5 8h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM9 13h.01M15 13h.01M9 16h6",
    grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  };
  function icon(name, size = 18) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    }))
      node.setAttribute(k, v);
    const path = document.createElementNS(node.namespaceURI, "path");
    path.setAttribute("d", icons[name] || icons.file);
    node.append(path);
    return node;
  }
  function el(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on"))
        n.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "value") n.value = v;
      else if (k === "checked" || k === "disabled" || k === "selected")
        n[k] = !!v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const child of children.flat(Infinity))
      if (child !== null && child !== undefined && child !== false)
        n.append(
          child instanceof Node
            ? child
            : document.createTextNode(String(child)),
        );
    return n;
  }
  function button(label, fn, cls = "", name) {
    return el(
      "button",
      {
        type: "button",
        class: cls,
        onClick: async (event) => {
          try {
            await fn(event);
          } catch (e) {
            toast(e.message, true);
          }
        },
      },
      name ? icon(name) : null,
      label,
    );
  }
  const ib = (label, name, fn) => {
    const b = button("", fn, "icon quiet", name);
    b.setAttribute("aria-label", label);
    b.title = label;
    return b;
  };
  function toast(text, error = false) {
    const n = el("div", { class: "toast" + (error ? " error" : "") }, text);
    document.getElementById("toasts").append(n);
    setTimeout(() => n.remove(), 6500);
  }
  function select(options, value, change, attrs = {}) {
    const n = el("select", {
      ...attrs,
      onChange: (e) => change?.(e.target.value),
    });
    for (const [v, label] of options)
      n.append(
        el(
          "option",
          { value: v, selected: String(v) === String(value) },
          label,
        ),
      );
    return n;
  }
  function field(label, control, hint) {
    const id = "field-" + crypto.randomUUID();
    control.id = id;
    return el(
      "div",
      {},
      el("label", { for: id }, label),
      control,
      hint ? el("div", { class: "hint" }, hint) : null,
    );
  }
  function empty(title, description, action) {
    return el(
      "div",
      { class: "empty" },
      icon("spark", 28),
      el("h2", {}, title),
      el("p", {}, description),
      action,
    );
  }
  function date(ms) {
    return ms
      ? new Date(ms).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
        })
      : "";
  }
  function project() {
    return state.projects.find((p) => p.id === state.project);
  }
  function service(s) {
    return s?._kind === "code" ? "LocalSessions" : "LocalAgentModeSessions";
  }
  function session() {
    return state.sessions.find((s) => s.sessionId === state.id);
  }
  function running(s) {
    return s?._kind === "code" ? !!s.turnRunning : !!s?.isRunning;
  }
  function draftKey() {
    return state.page === "chat" ? state.id : "new:" + (state.project || "personal");
  }
  function saveDraft() {
    const input=document.getElementById("prompt");
    if(!input)return;
    const key=input.dataset.draftKey || draftKey();
    state.attachmentDrafts.set(key,state.attachments.slice());
    state.drafts.set(key,input.value);
    sessionStorage.setItem("quixi.draft."+key,input.value);
  }
  function getDraft() {
    return (
      state.drafts.get(draftKey()) ??
      sessionStorage.getItem("quixi.draft." + draftKey()) ??
      ""
    );
  }
  function currentFolder() {
    return (
      session() ? (session().userSelectedFolders?.[0] ?? session().cwd ?? "") : (state.folder || "")
    );
  }
  function dialog(title, body, { wide = false } = {}) {
    const opener = document.activeElement;
    const d = el("dialog", { class: wide ? "wide" : "" });
    d.append(
      el(
        "div",
        { class: "dialog-head" },
        el("h2", {}, title),
        ib("Close dialog", "close", () => d.close()),
      ),
      el("div", { class: "dialog-body" }, body),
    );
    d.addEventListener("close", () => { d.remove(); if(opener?.isConnected) opener.focus(); });
    d.addEventListener("click", (e) => {
      if (e.target === d) {
        const r = d.getBoundingClientRect();
        if (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
          d.close();
      }
    });
    document.body.append(d);
    d.showModal();
    d.setAttribute("aria-label", title);
    d.tabIndex = -1;
    const initialFocus =
      d.querySelector("input:not([type=hidden]), textarea, select") || d;
    initialFocus.focus();
    if (initialFocus instanceof HTMLTextAreaElement) {
      initialFocus.setSelectionRange(0, 0);
      initialFocus.scrollTop = 0;
    }
    return d;
  }
  function confirmDialog(title, text, action, label = "Delete") {
    let busy = false;
    const d = dialog(title, [
      el("p", {}, text),
      el(
        "div",
        { class: "form-actions" },
        button("Cancel", () => d.close(), "quiet"),
        button(
          label,
          async (event) => {
            if (busy) return;
            busy = true;
            const control = event.currentTarget;
            control.disabled = true;
            try {
              await action();
              d.close();
            } finally {
              busy = false;
              control.disabled = false;
            }
          },
          "danger",
        ),
      ),
    ]);
  }
  function formDialog(
    title,
    fields,
    save,
    { wide = false, submit = "Save" } = {},
  ) {
    const controls = {};
    const body = el("form", {});
    const error = el("div", { class: "form-error", role: "alert" });
    for (const f of fields) {
      let c;
      if (f.options) c = select(f.options, f.value, null, { name: f.name });
      else
        c = el(f.multiline ? "textarea" : "input", {
          name: f.name,
          type: f.type || "text",
          value: f.value || "",
          required: f.required,
          placeholder: f.placeholder || "",
          ...(f.attrs || {}),
        });
      controls[f.name] = c;
      body.append(field(f.label, c, f.hint));
    }
    const saveButton = el(
      "button",
      { type: "submit", class: "primary" },
      submit,
    );
    body.append(
      error,
      el(
        "div",
        { class: "form-actions" },
        button("Cancel", () => d.close(), "quiet"),
        saveButton,
      ),
    );
    body.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (saveButton.disabled) return;
      error.textContent = "";
      saveButton.disabled = true;
      try {
        await save(
          Object.fromEntries(
            Object.entries(controls).map(([k, v]) => [k, v.value]),
          ),
        );
        d.close();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        saveButton.disabled = false;
      }
    });
    const d = dialog(title, body, { wide });
    return d;
  }
  async function loadSessions() {
    const [a, b] = await Promise.all([
      rpc("LocalAgentModeSessions", "getAll"),
      rpc("LocalSessions", "getAll"),
    ]);
    state.sessions = [
      ...(a || []).map((s) => ({ ...s, _kind: "task" })),
      ...(b || []).map((s) => ({ ...s, _kind: "code" })),
    ].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    renderRecents();
  }
  async function loadProjects() {
    state.projects = (await rpc("CoworkSpaces", "getAllSpaces")) || [];
  }
  async function loadProviders() {
    state.providers = await api("/api/quixi/providers");
    if (state.providers.credentialStorageError) toast("Credentials could not be saved or unlocked: " + state.providers.credentialStorageError, true);
  }
  const navStack = [];
  let navIndex = -1;
  function navBack() {
    if (navIndex <= 0) return false;
    navIndex -= 1;
    const entry = navStack[navIndex];
    if (entry) navigate(entry.page, entry.id, { replace: true, fromNavStack: true });
    return true;
  }
  function navForward() {
    if (navIndex < 0 || navIndex >= navStack.length - 1) return false;
    navIndex += 1;
    const entry = navStack[navIndex];
    if (entry) navigate(entry.page, entry.id, { replace: true, fromNavStack: true });
    return true;
  }
  function navigate(page, id = null, { replace = false, fromNavStack = false } = {}) {
    saveDraft();
    capabilityUI?.stopAudio();
    page = String(page).replace(/^\//, "");
    if (page.startsWith("chat/")) {
      id = page.slice(5);
      page = "chat";
    }
    if (page.startsWith("cowork/")) {
      id = page.slice(7);
      page = "chat";
    }
    if (page.startsWith("project/")) { id = decodeURIComponent(page.slice(8)); page = "project"; }
    if (page.startsWith("settings/")) page = "settings";
    const pages = [
      "new",
      "chat",
      "search",
      "projects",
      "project",
      "artifacts",
      "schedules",
      "tools",
      "plugins",
      "settings",
    ];
    const hasCustomPage = Boolean(
      window.QuixiSlots?.entries("main.page")?.some((e) => e.key === page),
    );
    if (!pages.includes(page) && !hasCustomPage) page = "new";
    if (page !== "tools") clearTimeout(toolsPollTimer);
    state.page = page;
    state.id = id;
    if (page === "project") { state.project=id; state.folder=state.projects.find(p=>p.id===id)?.folders?.[0]?.path||""; }
    if (page === "chat") {
      const opened = session();
      state.project = opened?.spaceId || null;
      state.folder = opened?.userSelectedFolders?.[0] ?? opened?.cwd ?? "";
    }
    state.attachments = state.attachmentDrafts.get(draftKey())?.slice() || [];
    const path =
      page === "chat" || page === "project" ? "/" + page + "/" + encodeURIComponent(id) : "/" + page;
    if (!fromNavStack) {
      const curEntry = navStack[navIndex];
      if (!curEntry || curEntry.path !== path) {
        if (replace && navIndex >= 0) {
          navStack[navIndex] = { path, page, id };
        } else {
          navStack.splice(navIndex + 1);
          navStack.push({ path, page, id });
          if (navStack.length > 64) navStack.shift();
          navIndex = navStack.length - 1;
        }
      }
    }
    if (location.pathname !== path)
      history[replace ? "replaceState" : "pushState"]({}, "", path);
    render();
    if (page === "chat") {
      openTranscript().catch((e) => toast(e.message, true));
      if (!state.artifacts.length) void loadArtifacts();
    } else if (page === "projects" || page === "project")
      loadProjects()
        .then(() => renderPage())
        .catch((e) => toast(e.message, true));
    else if (page === "artifacts") loadArtifacts();
    else if (page === "schedules") loadSchedules();
    else if (page === "tools") loadTools();
    else if (page === "search")
      setTimeout(() => document.getElementById("search-input")?.focus(), 0);
  }
  window.quixiNavigate = (page) => navigate(page);
  addEventListener("popstate", () => {
    const path = location.pathname.slice(1);
    navigate(path, null, { replace: true });
  });
  function render() {
    const navigationButton = (label, name, action, cls = "") => {
      const control = button(
        [icon(name), el("span", { class: "nav-label" }, label)],
        action,
        cls,
      );
      control.setAttribute("aria-label", label);
      control.title = label;
      return control;
    };
    document.title =
      state.page === "chat"
        ? (session()?.title || "Task") + " · QuixiDesk"
        : "QuixiDesk";
    const nav = [
      ["search", "Search", "search"],
      ["projects", "Projects", "projects"],
      ["artifacts", "Artifacts", "artifacts"],
      ["schedules", "Schedules", "schedule"],
      ["tools", "Tools & skills", "tools"],
    ];
    const sidebar = el(
      "aside",
      { class: "sidebar" },
      el(
        "div",
        { class: "brand" },
        el("img", { src: "/quixi-mark.svg", alt: "" }),
        el(
          "span",
          {},
          "QuixiDesk",
          el("span", { class: "brand-caption" }, "Personal workspace"),
        ),
      ),
      el(
        "nav",
        { "aria-label": "Main navigation" },
        navigationButton(
          "New task",
          "plus",
          () => {
            state.project = null;
            state.folder = "";
            navigate("new");
          },
          "new-task",
        ),
        ...nav.map(([page, label, ic]) =>
          navigationButton(
            label,
            ic,
            () => navigate(page),
            state.page === page ? "active" : "",
          ),
        ),
        ...(window.QuixiSlots?.renderList("sidebar.nav", {
          navigationButton,
          state,
          navigate,
        }) || []),
      ),
      el("div", { class: "recent", id: "recents" }),
      el(
        "footer",
        {},
        navigationButton(
          "Settings",
          "settings",
          () => navigate("settings"),
          "quiet",
        ),
        ib("Toggle sidebar", "sidebar", () => {
          state.collapsed = !state.collapsed;
          localStorage.setItem(
            "quixi.sidebar",
            state.collapsed ? "closed" : "open",
          );
          render();
        }),
      ),
      !state.collapsed ? makeSidebarResizer() : null,
    );
    const crumb =
      state.page === "chat"
        ? session()?.title || "Task"
        : {
            new: "Your workspace",
            search: "Search",
            projects: "Projects",
            project: project()?.name || "Project",
            artifacts: "Private artifacts",
            schedules: "Schedules",
            tools: "Tools & skills",
            plugins: "Plugins",
            settings: "Settings",
          }[state.page] ||
          window.QuixiSlots?.entries("main.page")?.find((e) => e.key === state.page)?.label ||
          "Workspace";
    const backBtn = ib("Back", "back", () => { if (!navBack()) history.back(); });
    backBtn.disabled = navIndex <= 0 && !(state.page === "chat" || state.page === "project");
    const fwdBtn = ib("Forward", "forward", () => { navForward(); });
    fwdBtn.disabled = navIndex < 0 || navIndex >= navStack.length - 1;
    const quickJumpBtn = button(
      [icon("search", 13), "Quick jump", el("span", { class: "kbd" }, /Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌘P" : "Ctrl+P")],
      () => {
        const svc = window.QuixiCordis?._services?.get("shortcuts")?.value;
        if (svc?.openQuickLauncher) svc.openQuickLauncher();
        else navigate("search");
      },
      "quiet topbar-pill quick-jump-pill",
    );
    quickJumpBtn.setAttribute("aria-label", "Quick jump command palette");
    const top = el(
      "header",
      { class: "topbar" },
      el("div", { class: "topbar-nav", role: "group", "aria-label": "Navigation history" }, backBtn, fwdBtn),
      el("div", { class: "crumb" }, el("strong", {}, crumb)),
      quickJumpBtn,
      button(
        `Providers${state.providers?.configuredCount ? " · " + state.providers.configuredCount : ""}`,
        () => providerDirectory(),
        "quiet topbar-pill",
      ),
      ib("Toggle QuixiDesk Browser", "browser", () => toggleBrowser()),
    );
    root.replaceChildren(
      el(
        "div",
        { class: "shell" + (state.collapsed ? " collapsed" : "") },
        sidebar,
        el(
          "main",
          { class: "main" },
          top,
          el("div", {
            id: "page-host",
            class:
              state.page === "new" || state.page === "chat"
                ? "chat-layout"
                : "page",
          }),
        ),
      ),
    );
    root.removeAttribute("aria-busy");
    document.body.dataset.page = state.page;
    renderRecents();
    renderPage();
  }
  function renderRecents() {
    const target = document.getElementById("recents");
    if (!target) return;
    const visible = state.sessions.filter((s) => !s.isArchived);
    const pinned = visible.filter((s) => s.isStarred);
    const rest = visible.filter((s) => !s.isStarred).slice(0, 35);
    target.replaceChildren();
    for (const [label, list] of [
      ["Pinned", pinned],
      ["Recent", rest],
    ])
      if (list.length) {
        target.append(el("div", { class: "section-label" }, label));
        for (const s of list) {
          const fullTitle = s.title || "Untitled task";
          const linkBtn = button(
            [
              running(s) ? el("span", { class: "running-dot" }) : null,
              fullTitle,
            ],
            () => {
              state.project = s.spaceId || null;
              state.folder = s.cwd || "";
              navigate("chat", s.sessionId);
            },
            "session-link",
          );
          linkBtn.title = fullTitle;
          target.append(
            el(
              "div",
              {
                class:
                  "recent-row" + (state.id === s.sessionId ? " current" : ""),
              },
              linkBtn,
              el(
                "span",
                { class: "recent-row-actions" },
                ib(`Delete conversation: ${fullTitle}`, "trash", () => deleteSession(s)),
                button("···", () => sessionMenu(s), "more"),
              ),
            ),
          );
        }
      }
    if (!visible.length)
      target.append(
        el(
          "p",
          { class: "hint", style: "padding:0 10px" },
          "Your conversations will appear here.",
        ),
      );
  }
  function renderPage() {
    const host = document.getElementById("page-host");
    if (!host) return;
    const handlers = {
      new: chatPage,
      chat: chatPage,
      search: workspaceUI.searchPage,
      projects: workspaceUI.projectsPage,
      project: workspaceUI.projectPage,
      artifacts: workspaceUI.artifactsPage,
      schedules: schedulesPage,
      tools: capabilityUI.renderTools,
      settings: settingsPage,
    };
    if (handlers[state.page]) {
      handlers[state.page](host);
    } else if (window.QuixiSlots) {
      const customNode = window.QuixiSlots.renderKeyed("main.page", state.page, cordisAppBridge);
      if (customNode) host.replaceChildren(customNode);
    }
    if (state.browser) renderBrowser(host);
  }
  let conversationFind = null;
  function closeConversationFind() {
    document.getElementById("conversation-find")?.remove();
    for (const mark of document.querySelectorAll("#conversation mark[data-find]")) mark.replaceWith(document.createTextNode(mark.textContent));
    conversationFind = null;
    document.getElementById("prompt")?.focus();
  }
  function refreshConversationFind(scroll = true) {
    if (!conversationFind) return;
    const target = document.getElementById("conversation");
    if (!target || conversationFind.session !== state.id) { closeConversationFind(); return; }
    for (const mark of target.querySelectorAll("mark[data-find]")) mark.replaceWith(document.createTextNode(mark.textContent));
    target.normalize();
    const rawQuery = conversationFind.input.value;
    const caseSensitive = Boolean(conversationFind.caseSensitive);
    const query = caseSensitive ? rawQuery : rawQuery.toLocaleLowerCase();
    const matches = [];
    if (query) {
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        if (node.parentElement.closest("button,textarea,input,script,style")) continue;
        const text = node.textContent;
        const hay = caseSensitive ? text : text.toLocaleLowerCase();
        let at = 0, pos = hay.indexOf(query); if (pos < 0) continue;
        const fragment = document.createDocumentFragment();
        while (pos >= 0 && matches.length < 2000) {
          fragment.append(document.createTextNode(text.slice(at, pos)));
          const mark = el("mark", {"data-find":"true"}, text.slice(pos, pos + query.length));
          fragment.append(mark); matches.push(mark); at = pos + query.length; pos = hay.indexOf(query, at);
        }
        fragment.append(document.createTextNode(text.slice(at))); node.replaceWith(fragment);
      }
    }
    conversationFind.matches = matches;
    conversationFind.index = matches.length ? ((conversationFind.index % matches.length) + matches.length) % matches.length : 0;
    conversationFind.status.textContent = !query ? "Type to find" : matches.length ? `${conversationFind.index + 1} of ${matches.length}${matches.length === 2000 ? "+" : ""}` : "No matches";
    const current = matches[conversationFind.index];
    if (current) { current.classList.add("find-current"); if (scroll) { for (let p=current.parentElement; p && p!==target; p=p.parentElement) if (p.tagName==="DETAILS") p.open=true; current.scrollIntoView?.({block:"center"}); } }
  }
  function stepConversationFind(delta) { if (conversationFind) { conversationFind.index += delta; refreshConversationFind(); } }
  function openConversationFind() {
    if (!session()) return;
    if (conversationFind && document.getElementById("conversation-find")) { conversationFind.input.focus(); conversationFind.input.select(); return; }
    const input = el("input", {type:"search",placeholder:"Find in conversation…", "aria-label":"Find in conversation"});
    const status = el("span", {class:"find-pill-status", role:"status", "aria-live":"polite"}, "No matches");
    const caseBtn = button("Aa", () => {
      if (!conversationFind) return;
      conversationFind.caseSensitive = !conversationFind.caseSensitive;
      caseBtn.classList.toggle("active", conversationFind.caseSensitive);
      caseBtn.setAttribute("aria-pressed", String(conversationFind.caseSensitive));
      conversationFind.index = 0;
      refreshConversationFind();
      input.focus();
    }, "quiet find-case-btn");
    caseBtn.setAttribute("aria-label", "Match case");
    caseBtn.setAttribute("aria-pressed", "false");
    caseBtn.title = "Match case (Aa)";
    const prevBtn = ib("Previous match", "up", () => stepConversationFind(-1));
    const nextBtn = ib("Next match", "down", () => stepConversationFind(1));
    const closeBtn = ib("Close find", "close", closeConversationFind);
    const bar = el("div", {id:"conversation-find",class:"conversation-find floating-find-pill",role:"search"},
      icon("search", 14), input, status, caseBtn, prevBtn, nextBtn, closeBtn);
    conversationFind={input,status,index:0,matches:[],caseSensitive:false,session:state.id};
    input.addEventListener("input",()=>{conversationFind.index=0;refreshConversationFind();});
    input.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();stepConversationFind(e.shiftKey?-1:1);}else if(e.key==="Escape"){e.preventDefault();closeConversationFind();}});
    document.getElementById("conversation").before(bar);input.focus();
  }
  function toolResultView(content) {
    let media;try{media=JSON.parse(content);}catch{}
    if(media?._quixi_tool_media) {
      let label=media.text;try{label=JSON.parse(label).content?.map(p=>p.text||"").filter(Boolean).join("\n")||label;}catch{}
      return el("div",{},el("p",{},label),...(media.images||[]).map(p=>el("img",{src:p.image_url.url,alt:"Screenshot returned by tool",class:"tool-screenshot",loading:"lazy"})));
    }
    if (media && typeof media === "object" && Array.isArray(media.rounds) && typeof media.roundsUsed === "number") {
      return el("div", { class: "dsh-workflow-run-card", "aria-label": "Ralph loop run" },
        el("div", { class: "dsh-workflow-head" },
          el("span", { class: "cordis-phase-dot " + (media.status === "complete" ? "active" : media.status === "blocked" ? "failed" : "loading") }),
          el("strong", {}, `Ralph Fresh-Agent Loop · ${media.roundsUsed} round(s)`),
          el("span", { class: "cordis-badge" }, String(media.status || "settled")),
        ),
        ...media.rounds.map((r) => el("div", { class: "dsh-workflow-member" },
          el("span", { class: "cordis-badge" }, `Round ${r.round}`),
          el("span", { class: "grow" }, r.summary || r.nextStep || "Completed round"),
          el("small", { class: "hint" }, r.status || ""),
        )),
      );
    }
    if (media && typeof media === "object" && typeof media.stopReason === "string" && typeof media.agentsStarted === "number") {
      return el("div", { class: "dsh-workflow-run-card", "aria-label": "Workflow run" },
        el("div", { class: "dsh-workflow-head" },
          el("span", { class: "cordis-phase-dot " + (media.stopReason === "completed" ? "active" : "failed") }),
          el("strong", {}, `Workflow Run · ${media.agentsStarted} subagent(s)`),
          el("span", { class: "cordis-badge" }, media.stopReason),
        ),
        el("pre", {}, JSON.stringify(media.value ?? media, null, 2)),
      );
    }
    return el("pre",{},typeof content === "string" ? content : JSON.stringify(content,null,2));
  }
  function chatPage(host) {
    const s = session();
    const main = el("section", { class: "chat-main" + (s ? "" : " is-new") });
    const viewSpec = s
      ? (window.QuixiSlots?.renderList("conversation.views", cordisAppBridge) || [])[0]
      : null;
    if (s) {
      const findBtn = ib("Find in conversation", "search", () => openConversationFind());
      const ctxBtn = button("Context", () => contextDrawer(), "quiet");
      ctxBtn.setAttribute("aria-label", "Files & context");
      main.append(
        el(
          "div",
          { class: "session-heading" },
          el("h2", { class: "visually-hidden" }, s.title || "Untitled task"),
          viewSpec?.inlineControls || null,
          el(
            "span",
            { class: "context-label" },
            icon("folder", 13),
            currentFolder().split(/[\\/]/).filter(Boolean).pop() || "No folder",
          ),
          project() ? button(project().name, () => navigate("project", project().id), "quiet project-chip", "projects") : null,
          s.forkedFrom ? button("Original conversation",()=>navigate("chat",s.forkedFrom.sessionId),"quiet") : null,
          el("span", { id: "session-collab-pills", class: "row" }, contextMeterPill(s), jobsBadge(s)),
          el(
            "span",
            { id: "session-heading-extras-host", class: "row" },
            ...(window.QuixiSlots?.renderList("session.heading.extras", cordisAppBridge) || []),
          ),
          viewSpec?.trailingControl || null,
          currentFolder() ? button("Open in…", () => openInDialog(s), "quiet", "folder") : null,
          findBtn,
          ctxBtn,
          ib("Delete conversation", "trash", () => deleteSession(s)),
          ib("Task actions", "more", () => sessionMenu(s)),
        ),
      );
    }
    const conversation = el("div", {
      class: "conversation",
      id: "conversation",
      "aria-label": "Conversation",
      "aria-live": "off",
    });
    if (!s)
      conversation.append(
        el(
          "div",
          { class: "welcome" },
          el(
            "div",
            { class: "eyebrow" },
            project() ? project().name : "YOUR WORKSPACE",
          ),
          el("h1", {}, "Where should we start?"),
          el(
            "p",
            {},
            "Explore a question, work with your files, or make something useful.",
          ),
          el(
            "div",
            { class: "suggestions" },
            ...[
              [
                "Plan my next project",
                "Help me make a practical plan for my next project. Start by asking about the outcome and constraints.",
                "projects",
                "Turn an idea into next steps",
              ],
              [
                "Understand a codebase",
                "Help me understand this workspace. Start with a read-only overview of the project structure.",
                "code",
                "Get oriented in your workspace",
              ],
              [
                "Make a useful artifact",
                "Help me create a private local HTML artifact. Ask what it should do before building it.",
                "artifacts",
                "Build something you can use",
              ],
            ].map(([label, prompt, ic, description]) =>
              button(
                [
                  icon(ic, 17),
                  el(
                    "span",
                    {},
                    el("strong", {}, label),
                    el("small", {}, description),
                  ),
                ],
                () => {
                  document.getElementById("prompt").value = prompt;
                  saveDraft();
                  document.getElementById("prompt").focus();
                },
              ),
            ),
          ),
        ),
      );
    if (viewSpec?.bar && !viewSpec.inlineControls) main.append(viewSpec.bar);
    if (viewSpec && viewSpec.activeView && viewSpec.activeView !== "chat") {
      const altBody = viewSpec.renderAlternate?.();
      if (altBody) main.append(altBody);
      main.append(composer());
      host.replaceChildren(main);
      renderChips();
      return;
    }
    if (viewSpec?.workDetailsMode) {
      conversation.dataset.workDetails = viewSpec.workDetailsMode;
    }
    main.append(conversation, composer());
    if (!s) main.append(conversation.querySelector(".suggestions"));
    host.replaceChildren(main);
    renderChips();
    if (s) renderTranscript();
  }
  function composer() {
    const s = session();
    // Navigation belongs to this composer, never another conversation's draft.
    let history = null, historyIndex = 0, historyDraft = "";
    const resetHistory = () => { history = null; };
    const recallPrompt = (e) => {
      if (!["ArrowUp", "ArrowDown"].includes(e.key) || e.isComposing ||
          e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || ta.disabled ||
          ta.selectionStart !== ta.selectionEnd) return false;
      const up = e.key === "ArrowUp";
      if (up ? ta.value.slice(0, ta.selectionStart).includes("\n")
             : ta.value.slice(ta.selectionEnd).includes("\n")) return false;
      if (!history) {
        if (!up) return false;
        const current = session();
        const messages = current?._kind === "code"
          ? state.transcripts.get(current.sessionId) || []
          : current?.bufferedMessages || [];
        history = messages.filter(m => m.type === "user").map(m =>
          textBlocks(m).filter(b => b.type === "text" && !b.attachment)
            .map(b => b.text || "").join("\n")).filter(text => text.trim());
        history.push(...(state.pendingMessages.get(current?.sessionId) || [])
          .map(m => m.text || "").filter(text => text.trim()));
        historyIndex = history.length;
        historyDraft = ta.value;
      }
      if (!history.length) { resetHistory(); return false; }
      e.preventDefault();
      historyIndex = Math.max(0, Math.min(history.length, historyIndex + (up ? -1 : 1)));
      ta.value = historyIndex === history.length ? historyDraft : history[historyIndex];
      const caret = up ? 0 : ta.value.length;
      ta.setSelectionRange(caret, caret);
      saveDraft();
      return true;
    };
    const triggersBox = el("div", { id: "composer-triggers", class: "composer-triggers", role: "listbox", hidden: true });
    let triggerGen = 0;
    let triggerEntries = [];
    let triggerIdx = 0;
    function syncTriggerSelection() {
      const btns = triggersBox.querySelectorAll(".trigger-option");
      btns.forEach((b, idx) => {
        const active = idx === triggerIdx;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
        if (active) b.scrollIntoView?.({ block: "nearest" });
      });
    }
    function renderTriggerGroups(groups) {
      triggerEntries = [];
      triggerIdx = 0;
      const frag = document.createDocumentFragment();
      for (const [heading, rows] of groups) {
        if (!rows.length) continue;
        frag.append(el("div", { class: "trigger-group-heading" }, heading));
        for (const item of rows) {
          const idx = triggerEntries.length;
          triggerEntries.push(item);
          const opt = button(
            [
              el("span", { class: "trigger-option-main" },
                icon(item.icon || "spark", 13),
                el("strong", {}, item.label),
              ),
              el("small", { class: "trigger-option-desc" }, item.desc + (item.drill ? "  ⇥" : "")),
            ],
            () => item.pick(false),
            "trigger-option" + (idx === 0 ? " is-active" : ""),
          );
          opt.setAttribute("role", "option");
          opt.setAttribute("aria-selected", String(idx === 0));
          opt.addEventListener("mouseenter", () => {
            triggerIdx = idx;
            syncTriggerSelection();
          });
          frag.append(opt);
        }
      }
      if (!triggerEntries.length) {
        triggersBox.hidden = true;
        return;
      }
      triggersBox.replaceChildren(frag);
      triggersBox.hidden = false;
    }
    async function refreshTriggers() {
      const val = ta.value;
      const caret = ta.selectionStart ?? val.length;
      const before = val.slice(0, caret);
      const token = ++triggerGen;
      if (/^\/[a-zA-Z0-9_:-]*$/.test(before)) {
        const q = before.slice(1).toLowerCase();
        const cmds = [
          ["/plan", "Toggle Plan Mode (read-only exploration + ExitPlanMode review)", "spark"],
          ["/btw ", "Open Side Chat quick aside without polluting this conversation", "chat"],
          ["/style ", "Switch response output style (`normal`, `concise`, `explanatory`, `formal`, `learning`)", "spark"],
          ["/find", "Find text in the current conversation (⌘F)", "search"],
          ["/goal ", "Set an autonomous multi-round completion objective", "spark"],
          ["/compact", "Condense older context into a structured checkpoint", "code"],
          ["/preset ", "Switch Agent Preset (`standard`, `ptc`, `minimal`, `creator`)", "tools"],
          ["/team", "Toggle shared Team Task DAG board", "projects"],
          ["/fork", "Branch into a new conversation (`Title (1)`)", "plus"],
          ["/export", "Export conversation transcript as Markdown or .zip", "file"],
          ["/model", "Choose active model or provider", "settings"],
          ["/palette", "Open Quick Jump & Command Launcher (⌘P)", "search"],
          ["/plugins", "Open Spatiotemporal Plugins Manager", "grid"],
        ]
          .filter(([name, desc]) => name.slice(1).trim().includes(q) || desc.toLowerCase().includes(q))
          .map(([cmd, desc, ic]) => ({
            label: cmd.trim(),
            desc,
            icon: ic,
            drill: cmd.endsWith(" "),
            pick: (viaTab) => {
              triggersBox.hidden = true;
              if (!viaTab && cmd === "/model") { ta.value = ""; saveDraft(); modelPicker(); return; }
              if (!viaTab && cmd === "/find") { ta.value = ""; saveDraft(); openConversationFind(); return; }
              if (!viaTab && cmd === "/palette") {
                ta.value = ""; saveDraft();
                window.QuixiCordis?._services?.get("shortcuts")?.value?.openQuickLauncher?.();
                return;
              }
              if (!viaTab && cmd === "/plugins") { ta.value = ""; saveDraft(); navigate("plugins"); return; }
              ta.value = cmd;
              ta.focus();
              ta.setSelectionRange(ta.value.length, ta.value.length);
              saveDraft();
            },
          }));
        const skillRows = (toolsData?.skills || [])
          .filter((sk) => !q || String(sk.name || sk.id || "").toLowerCase().includes(q) || String(sk.description || "").toLowerCase().includes(q))
          .slice(0, 6)
          .map((sk) => {
            const sname = sk.name || sk.id;
            return {
              label: `/skill:${sname}`,
              desc: sk.description || "Load workspace skill instructions",
              icon: "tools",
              drill: false,
              pick: () => {
                triggersBox.hidden = true;
                ta.value = `Use the "${sname}" skill to help me with: `;
                ta.focus();
                ta.setSelectionRange(ta.value.length, ta.value.length);
                saveDraft();
              },
            };
          });
        renderTriggerGroups([
          ["Commands", cmds],
          ["Skills", skillRows],
        ]);
        return;
      }
      const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
      if (atMatch) {
        const query = atMatch[1];
        const fileRows = [];
        const convRows = [];
        const folder = s?.cwd || currentFolder();
        const startPos = before.lastIndexOf("@");
        if (folder && !query.startsWith("session:")) {
          const files = (await rpc(s ? service(s) : "LocalAgentModeSessions", "searchWorkspaceFiles", [folder, query])) || [];
          if (token !== triggerGen) return;
          for (const f of files.slice(0, 8)) {
            const rel = f.relativePath || f.name;
            const isDir = Boolean(f.isDir || f.isDirectory);
            const ref = "@" + rel + (isDir && !rel.endsWith("/") ? "/" : "");
            fileRows.push({
              label: ref,
              desc: isDir ? "Directory · Tab to browse inside" : "Workspace file",
              icon: isDir ? "folder" : "file",
              drill: isDir,
              pick: (viaTab) => {
                if (isDir && viaTab) {
                  ta.value = val.slice(0, startPos) + ref + val.slice(caret);
                  const nextCaret = startPos + ref.length;
                  ta.focus();
                  ta.setSelectionRange(nextCaret, nextCaret);
                  saveDraft();
                  void refreshTriggers();
                  return;
                }
                ta.value = val.slice(0, startPos) + ref + " " + val.slice(caret);
                triggersBox.hidden = true;
                ta.focus();
                const nextCaret = startPos + ref.length + 1;
                ta.setSelectionRange(nextCaret, nextCaret);
                saveDraft();
              },
            });
          }
        }
        const sq = query.replace(/^session:/, "").toLowerCase();
        for (const other of state.sessions.filter(x => !x.isArchived && x.sessionId !== s?.sessionId)) {
          if (!sq || (other.title || "").toLowerCase().includes(sq) || other.sessionId.toLowerCase().includes(sq)) {
            const ref = "@session:" + other.sessionId;
            convRows.push({
              label: other.title ? `@${other.title}` : ref,
              desc: `Conversation recall (${other.sessionId.slice(0, 8)})`,
              icon: "file",
              drill: false,
              pick: () => {
                ta.value = val.slice(0, startPos) + ref + " " + val.slice(caret);
                triggersBox.hidden = true;
                ta.focus();
                const nextCaret = startPos + ref.length + 1;
                ta.setSelectionRange(nextCaret, nextCaret);
                saveDraft();
              },
            });
            if (convRows.length >= 5) break;
          }
        }
        renderTriggerGroups([
          [query.includes("/") ? `Workspace · ${query.slice(0, query.lastIndexOf("/") + 1)}` : "Workspace Files", fileRows],
          ["Cross-Session Recall", convRows],
        ]);
        return;
      }
      triggerEntries = [];
      triggersBox.hidden = true;
    }

    const ta = el("textarea", {
      id: "prompt",
      "data-draft-key": draftKey(),
      disabled: pendingSubmissions.has(draftKey()),
      placeholder: running(s)
        ? "Write a follow-up while this task runs…"
        : "Write your prompt to QuixiDesk",
      "aria-label": "Write your prompt to QuixiDesk",
      rows: 3,
      value: getDraft(),
      onInput: () => { resetHistory(); saveDraft(); void refreshTriggers(); },
      onPaste: (event) => {
        if (pendingSubmissions.has(draftKey())) return;
        const clipboard = event.clipboardData;
        const files = window.QuixiChat.clipboardImages(clipboard);
        if (!files.length) return; // Leave ordinary text paste to the browser.
        event.preventDefault();
        resetHistory();
        const key = draftKey();
        const items = window.QuixiChat.queueFiles(files, () => { if (draftKey() === key) renderChips(); });
        state.attachments.push(...items);
        const text = clipboard?.getData("text/plain");
        if (text) ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, "end");
        saveDraft(); renderChips();
      },
      onKeydown: async (e) => {
        if (!triggersBox.hidden && triggerEntries.length) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            triggerIdx = (triggerIdx + (e.key === "ArrowDown" ? 1 : -1) + triggerEntries.length) % triggerEntries.length;
            syncTriggerSelection();
            return;
          }
          if (e.key === "Tab" && !e.shiftKey) {
            e.preventDefault();
            triggerEntries[triggerIdx]?.pick(true);
            return;
          }
          if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.isComposing) {
            e.preventDefault();
            triggerEntries[triggerIdx]?.pick(false);
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            triggersBox.hidden = true;
            return;
          }
        }
        if (e.key === "Escape" && !triggersBox.hidden) {
          e.preventDefault();
          triggersBox.hidden = true;
          return;
        }
        // `Esc Esc` within 500ms stops an active turn while keeping queued messages intact (`dsh` rule):
        if (e.key === "Escape" && running(session())) {
          const now = Date.now();
          if (now - (state._lastEscAt || 0) <= 500) {
            e.preventDefault();
            state._lastEscAt = 0;
            stopTask();
            return;
          }
          state._lastEscAt = now;
        }
        // `Cmd/Ctrl+Enter` while busy: steer immediately (or steer ALL queued messages when draft is empty!):
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
          e.preventDefault();
          triggersBox.hidden = true;
          const cur = session();
          if (cur && running(cur) && !ta.value.trim() && !state.attachments.length) {
            const res = await rpc(service(cur), "steerAllPending", [cur.sessionId]);
            if (res?.steered > 0) {
              await refreshSession(cur.sessionId);
              updateSendButton();
              toast(`Steered ${res.steered} queued message(s) into the active turn.`);
            }
            return;
          }
          sendPrompt(cur && running(cur) ? "steer" : "queue");
          return;
        }
        if (recallPrompt(e)) return;
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          triggersBox.hidden = true;
          sendPrompt("queue");
        }
      },
    });
    const fileInput = el("input", {
      type: "file",
      multiple: true,
      id: "attachment-input",
      disabled: pendingSubmissions.has(draftKey()),
      class: "hidden",
      accept: window.QuixiChat.accept,
      onChange: (e) => {
        const key = draftKey();
        const items = window.QuixiChat.queueFiles(e.target.files, () => {
          if (draftKey() === key) renderChips();
        });
        state.attachments.push(...items);
        saveDraft(); renderChips(); e.target.value = "";
      },
    });
    const mode = select(
      [
        ["default", "Manual"],
        ["acceptEdits", "Allow file edits"],
        ["smartAuto", "Smart Auto"],
        ["auto", "Auto"],
      ],
      s?.permissionMode || state.permission,
      async (v) => {
        state.permission = v;
        if (s) await rpc(service(s), "setPermissionMode", [s.sessionId, v]);
      },
      { "aria-label": "Tool permission mode" },
    );
    const send = button(running(s) ? "Queue" : "Send", () => sendPrompt(), "primary", "arrow");
    send.id = "send-button";
    const stop = button("Stop", () => stopTask(), "quiet", "stop");
    stop.id = "stop-button";
    stop.title = "Stop this response. Pending messages are kept on hold.";
    stop.hidden = !running(s);
    const steer = button("Guide current task", () => {
      document.getElementById("send-options")?.removeAttribute("open");
      sendPrompt("steer");
    }, "quiet");
    steer.id = "steer-button";
    steer.title = "Apply at the next safe boundary; running tools finish first.";
    const options = el("details", {id:"send-options", class:"send-options"},
      el("summary", {"aria-label":"More send options", title:"More send options"}, "⌄"),
      el("div", {class:"send-options-menu"}, steer));
    options.hidden = !running(s);
    const chooseModel = button(
      [
        el("span", {}, state.providers?.activeModel || "Choose model"),
        el("span", { class: "chevron", "aria-hidden": "true" }, "⌄"),
      ],
      () => modelPicker(),
      "quiet model-picker-trigger",
    );
    chooseModel.setAttribute("aria-label", "Choose model");
    chooseModel.title = state.providers?.activeModel || "Choose model";
    const planActive = s ? Boolean(state.collab.get(s.sessionId)?.planMode?.active) : state.draftPlanMode;
    const planToggle = button(
      "Plan",
      async () => {
        const cur = session();
        if (cur) {
          const next = !Boolean(state.collab.get(cur.sessionId)?.planMode?.active);
          const updated = await rpc(service(cur), "setPlanMode", [cur.sessionId, next]);
          if (updated) state.collab.set(cur.sessionId, updated);
          toast(next ? "Plan Mode enabled — mutations are paused until plan approval." : "Plan Mode disabled.");
          renderPage();
        } else {
          state.draftPlanMode = !state.draftPlanMode;
          renderPage();
        }
      },
      "quiet plan-toggle" + (planActive ? " active" : ""),
      "spark",
    );
    planToggle.id = "plan-toggle-button";
    planToggle.setAttribute("aria-pressed", String(planActive));
    planToggle.title = "Toggle Plan Mode (explore read-only and review plan before edits)";
    return el(
      "div",
      { class: "composer-wrap" },
      el("div", { id: "collab-bars-host" }, collabComposerBars(s)),
      triggersBox,
      el(
        "div",
        { class: "composer" + (planActive ? " is-planning" : "") },
        el("div", { class: "chips", id: "attachment-chips" }),
        ta,
        fileInput,
        el(
          "div",
          { class: "composer-tools" },
          ib("Attach images or text files", "plus", () => fileInput.click()),
          button("@", () => {
            const pos = ta.selectionStart ?? ta.value.length;
            const prefix = pos > 0 && !/\s/.test(ta.value[pos - 1]) ? " @" : "@";
            ta.setRangeText(prefix, pos, ta.selectionEnd ?? pos, "end");
            ta.focus();
            saveDraft();
            void refreshTriggers();
          }, "icon quiet mention-trigger-btn"),
          capabilityUI.dictationControl(ta),
          ib("Add MCP context", "tools", () => mcpContextPicker()),
          button(
            [
              icon("folder", 14),
              currentFolder()
                ? currentFolder().split(/[\\/]/).filter(Boolean).pop()
                : "Choose folder",
            ],
            () => folderDialog(),
            "workspace-switch",
          ),
          mode,
          planToggle,
          ...(window.QuixiSlots?.renderList("composer.controls", cordisAppBridge) || []),
          el("span", { class: "spacer" }),
          el("span", { class: "model-control" }, chooseModel),
          stop,
          send,
          options,
        ),
      ),
      el("div", {id:"pending-messages", "aria-label":"Pending messages"}, ...pendingMessageRows(s)),
      el(
        "div",
        { class: "composer-subbar" },
        el(
          "div",
          { id: "composer-footer-host" },
          ...(window.QuixiSlots?.renderList("composer.footer", cordisAppBridge) || []),
        ),
        el("p", { class: "composer-note", id:"composer-note" },
          running(s) ? "Enter to queue · Cmd/Ctrl+Enter to steer · Esc Esc to stop" : "Enter to send · Shift+Enter for a new line"),
      ),
    );
  }
  function renderChips() {
    const target = document.getElementById("attachment-chips");
    target?.replaceChildren(
      ...state.attachments.map((f, i) =>
        el(
          "span",
          { class: "chip" },
          f.preview ? el("img", {src:f.preview,alt:"",class:"attachment-thumbnail"}) : icon("file", 12),
          f.name,
          f.status === "loading" ? " · Loading…" : null,
          f.status === "error" ? el("span",{role:"alert"},f.error) : null,
          f.status === "error" ? button("Retry",()=>window.QuixiChat.retryAttachment(f,renderChips),"quiet") : null,
          f.mcp?.kind === "resource" ? button(f.mcp.subscribed ? "Stop following" : "Follow changes", () => followMcpResource(f, !f.mcp.subscribed), "quiet") : null,
          f.mcp?.stale ? button("Review update", () => refreshMcpAttachment(f), "quiet mcp-stale-context") : null,
          button(
            "×",
            async () => {
              if (f.mcp?.subscribed) await followMcpResource(f, false);
              window.QuixiChat.cancelAttachment(f);
              const index=state.attachments.indexOf(f);
              if(index>=0)state.attachments.splice(index, 1);
              saveDraft();renderChips();
            },
            "quiet",
          ),
        ),
      ),
    );
  }
  async function folderDialog() {
    const anchor=document.querySelector(".workspace-switch")?.getBoundingClientRect();
    const current = currentFolder();
    const input = el("input", {
      value: current,
      placeholder: "e.g. ~/Projects/my-project",
      "aria-label": "Workspace folder path",
    });
    const error = el("div", { class: "form-error", role: "alert" });
    const browse = button("Choose folder", async () => {
      const folder = await rpc(
        "LocalAgentModeSessions",
        "browseAndAddTrustedFolder",
        ["Choose a workspace folder"],
      );
      if (folder) input.value = folder;
      else toast("No folder selected. You can also enter a path below.");
    });
    const d = dialog("Choose workspace", [
      el(
        "p",
        {},
        "Tasks can inspect this folder. In Manual mode, QuixiDesk asks before changing files or running commands.",
      ),
      browse,
      current ? button("Use without a folder",async()=>{
        const s=session();if(s){const result=await rpc(service(s),"updateSession",[s.sessionId,{userSelectedFolders:[],cwd:"",spaceId:state.project}]);if(result?.error)throw new Error(result.error);await loadSessions();}state.folder="";d.close();renderPage();
      },"quiet") : null,
      field("Or enter a folder path", input),
      error,
      el(
        "div",
        { class: "form-actions" },
        button("Cancel", () => d.close(), "quiet"),
        button(
          "Use folder",
          async () => {
            try {
              const path = input.value.trim();
              const checked = await api("/api/quixi/workspace/inspect", {
                path,
              });
              if (!checked.exists)
                throw new Error("Choose an existing folder.");
              state.folder = checked.path;
              const s = session();
              if (s) {
                await rpc(service(s), "updateSession", [
                  s.sessionId,
                  {
                    userSelectedFolders: [state.folder],
                    spaceId: state.project,
                  },
                ]);
                await loadSessions();
              }
              d.close();
              renderPage();
            } catch (e) {
              error.textContent = e.message;
            }
          },
          "primary",
        ),
      ),
    ]);
    positionPopover(d,anchor);
  }
  const pendingSubmissions=new Set();
  async function sendPrompt(delivery = "queue") {
    const input = document.getElementById("prompt");
    if (!input) return;
    let text = input.value.trim();
    if (!text && !state.attachments.length) return;
    // Handle local slash commands (`/compact`, `/plan`, `/goal`, `/team`, `/model`) before provider dispatch.
    if (text.startsWith("/") && !state.attachments.length) {
      const [cmd, ...restTokens] = text.split(/\s+/);
      const argText = restTokens.join(" ").trim();
      const cur = session();
      if (cmd === "/model") {
        input.value = "";
        saveDraft();
        modelPicker();
        return;
      }
      if (cmd === "/export") {
        if (!cur) { toast("Open a conversation first to export it.", true); return; }
        input.value = "";
        saveDraft();
        await exportConversationDialog(cur);
        return;
      }
      if (cmd === "/plugins") {
        input.value = "";
        saveDraft();
        navigate("plugins");
        return;
      }
      if (cmd === "/palette") {
        input.value = "";
        saveDraft();
        window.QuixiCordis?._services?.get("shortcuts")?.value?.openQuickLauncher?.();
        return;
      }
      if (cmd === "/find") {
        input.value = "";
        saveDraft();
        if (!cur) { toast("Open a conversation first to search within it.", true); return; }
        openConversationFind();
        return;
      }
      if (cmd === "/btw") {
        const asidePrompt = argText.trim();
        input.value = "";
        saveDraft();
        const sideSvc = window.QuixiCordis?._services?.get("sideChat")?.value;
        if (sideSvc?.openSideChat) {
          await sideSvc.openSideChat(asidePrompt);
        } else {
          toast("Side Chat plugin is currently disabled.", true);
        }
        return;
      }
      if (cmd === "/style") {
        const styleArg = (argText || "").trim().toLowerCase();
        input.value = "";
        saveDraft();
        const styleSvc = window.QuixiCordis?._services?.get("sideChat")?.value;
        if (!styleArg && styleSvc?.openStylePicker) {
          styleSvc.openStylePicker();
          return;
        }
        const chosen = styleArg || "normal";
        if (cur) {
          const updated = await rpc(service(cur), "setOutputStyle", [cur.sessionId, chosen, null]);
          if (updated && !updated.error) state.collab.set(cur.sessionId, updated);
          renderPage();
          toast(`Response style set to "${chosen}".`);
        } else {
          state.draftOutputStyle = chosen;
          state.draftOutputStyleInstructions = null;
          renderPage();
          toast(`Staged "${chosen}" response style.`);
        }
        return;
      }
      if (cmd === "/fork") {
        input.value = "";
        saveDraft();
        if (!cur) { toast("Open a conversation first to branch it.", true); return; }
        await forkConversationBranch(cur);
        return;
      }
      if (cmd === "/preset") {
        const nextPreset = (argText || "standard").trim().toLowerCase();
        input.value = "";
        saveDraft();
        if (cur) {
          const updated = await rpc(service(cur), "setAgentPreset", [cur.sessionId, nextPreset]);
          if (updated && !updated.error) state.collab.set(cur.sessionId, updated);
          renderPage();
          toast(`Session preset set to "${nextPreset}".`);
        } else {
          state.draftPreset = nextPreset;
          renderPage();
          toast(`Staged "${nextPreset}" preset for this new task.`);
        }
        return;
      }
      if (cmd === "/compact") {
        if (!cur) { toast("Open a conversation first to compact its context.", true); return; }
        input.value = "";
        saveDraft();
        const res = await rpc(service(cur), "compactSession", [cur.sessionId]);
        if (res?.error) { toast(res.error, true); return; }
        await refreshSession(cur.sessionId);
        renderPage();
        toast(res?.compacted ? `Compacted ${res.shadowedMessages} messages (saved ~${res.savedTokens} tokens).` : (res?.message || "Already compact."));
        return;
      }
      if (cmd === "/team") {
        if (!cur) { toast("Start a conversation first to toggle Team mode.", true); return; }
        const curEnabled = Boolean(state.collab.get(cur.sessionId)?.team?.enabled);
        const next = argText === "off" ? false : argText === "on" ? true : !curEnabled;
        await rpc(service(cur), "setTeamMode", [cur.sessionId, next]);
        input.value = "";
        saveDraft();
        await refreshSession(cur.sessionId);
        renderPage();
        toast(next ? "Agent Team task board enabled." : "Agent Team task board disabled.");
        return;
      }
      if (cmd === "/goal") {
        if (!cur) { toast("Start a conversation first, or write your goal after starting.", true); return; }
        if (!argText || argText === "clear") {
          await rpc(service(cur), "manageGoal", [cur.sessionId, "clear", {}]);
          input.value = "";
          saveDraft();
          await refreshSession(cur.sessionId);
          renderPage();
          toast("Cleared session goal.");
          return;
        }
        const created = await rpc(service(cur), "manageGoal", [cur.sessionId, "create", { objective: argText }]);
        if (created?.error) { toast(created.error, true); return; }
        text = argText;
      }
      if (cmd === "/plan") {
        const turnOff = argText.toLowerCase() === "off";
        if (cur) {
          const next = turnOff ? false : !argText ? !Boolean(state.collab.get(cur.sessionId)?.planMode?.active) : true;
          const updated = await rpc(service(cur), "setPlanMode", [cur.sessionId, next]);
          if (updated) state.collab.set(cur.sessionId, updated);
          if (!argText || turnOff) {
            input.value = "";
            saveDraft();
            renderPage();
            toast(next ? "Plan Mode enabled." : "Plan Mode disabled.");
            return;
          }
          text = argText;
        } else {
          state.draftPlanMode = !turnOff;
          if (!argText || turnOff) {
            input.value = "";
            saveDraft();
            renderPage();
            return;
          }
          text = argText;
        }
      }
    }
    if (!state.providers?.hasConfiguredProvider) {
      providerDirectory();
      toast("Connect a provider before sending a task.");
      return;
    }
    if (!state.providers.activeModel) {
      modelPicker();
      toast("Choose a model before sending a task.");
      return;
    }
    if (state.attachments.some(file => file.mcp?.stale)) { toast("Review the updated MCP context before sending this message.", true); return; }
    const b = document.getElementById("send-button");
    if (b?.disabled || pendingSubmissions.has(draftKey())) return;
    if (b) b.disabled = true;
    const originKey=draftKey();
    const attached=state.attachments.slice();
    pendingSubmissions.add(originKey);
    input.disabled=true;
    try {
      capabilityUI.stopAudio();
      const attachments=window.QuixiChat.attachmentsForSend(attached);
      let s = session();
      if (!s) {
        const opts = {
          title: conciseSessionTitle(text || attached[0]?.name || ""),
          autoTitle: true,
          permissionMode: state.permission,
          spaceId: state.project,
          userSelectedFolders: currentFolder() ? [currentFolder()] : [],
          cwd: currentFolder() || "",
          ...(state.draftEffort ? { effortLevel: state.draftEffort } : {}),
          ...(state.draftPreset ? { agentPreset: state.draftPreset } : {}),
          ...(state.draftOutputStyle ? { outputStyle: state.draftOutputStyle, ...(state.draftOutputStyleInstructions ? { outputStyleInstructions: state.draftOutputStyleInstructions } : {}) } : {}),
          ...(state.draftWorktree ? { createWorktree: true } : {}),
        };
        state.draftWorktree = false;
        s = await rpc("LocalAgentModeSessions", "start", [opts]);
        if(!s?.sessionId)throw new Error(s?.error||"Conversation could not be created.");
        s._kind = "task";
        state.sessions.unshift(s);
        if (state.draftPlanMode) {
          state.draftPlanMode = false;
          const updated = await rpc("LocalAgentModeSessions", "setPlanMode", [s.sessionId, true]);
          if (updated) state.collab.set(s.sessionId, updated);
        }
      }
      state.stopped.delete(s.sessionId);
      const uuid = crypto.randomUUID();
      const wasRunning = running(s);
      const accepted = await rpc(service(s), "sendMessageV2", [s.sessionId, {text, attachments, messageUuid:uuid, delivery}]);
      if (accepted?.error) throw new Error(accepted.error);
      if (accepted?.queued) toast(delivery === "steer" ? "Steering sent — applies at the next safe boundary." : "Follow-up queued.");
      const stillHere=document.getElementById("prompt") && draftKey()===originKey;
      for (const key of [originKey]) {
        state.drafts.delete(key);state.attachmentDrafts.delete(key);
        sessionStorage.removeItem("quixi.draft."+key);
      }
      for(const file of attached)if(file.mcp?.subscribed)mcpRequest("subscribeResource",[file.mcp.server,file.mcp.uri,file.mcp.cwd,false]).catch(error=>toast(error.message,true));
      if(stillHere){state.attachments=[];document.getElementById("prompt").value="";}
      s.isRunning = true;
      if (!wasRunning) state.streams.set(s.sessionId, { text: "", thinking: "" });
      await refreshSession(s.sessionId);
      if(document.getElementById("prompt") && draftKey()===originKey){pendingSubmissions.delete(originKey);navigate("chat",s.sessionId);document.getElementById("prompt")?.focus();}
    } catch (e) {
      toast(e.message, true);
    } finally {
      pendingSubmissions.delete(originKey);input.disabled=false;
      if(draftKey()===originKey){const current=document.getElementById("prompt");if(current)current.disabled=false;const file=document.getElementById("attachment-input");if(file)file.disabled=false;}
      if (b) b.disabled = false;
    }
  }
  async function retryTurnInPlace(s, messageUuid = null) {
    if (running(s)) {
      toast("Stop the current task before retrying.", true);
      return;
    }
    const args = messageUuid ? [s.sessionId, messageUuid] : [s.sessionId];
    const res = await rpc(service(s), "retryFailedTurn", args);
    if (res?.error) throw new Error(res.error);
    s.isRunning = true;
    state.stopped.delete(s.sessionId);
    state.streams.set(s.sessionId, { text: "", thinking: "" });
    await refreshSession(s.sessionId);
    renderTranscript();
    updateSendButton();
    toast("Retrying in this conversation…");
  }
  async function forkMessage(s,message,text) {
    if(running(s)){toast("Stop the current task before creating a branch.",true);return;}
    const branch=await rpc(service(s),"forkMessage",[s.sessionId,{messageUuid:message.uuid,...(text!==undefined?{text}: {})}]);
    if(!branch?.sessionId)throw new Error(branch?.error||"Could not create conversation branch.");
    branch._kind=s._kind;state.sessions.unshift(branch);navigate("chat",branch.sessionId);toast("Created a new branch. Your original conversation is preserved.");
  }
  function editMessage(s,message) {
    formDialog("Edit in a new branch",[{name:"text",label:"Message",multiline:true,value:window.QuixiChat.editableText(message),hint:"The original conversation stays intact. Existing attachments are kept.",required:true}],async(values)=>{
      if(!values.text.trim())throw new Error("Enter a message.");await forkMessage(s,message,values.text.trim());
    },{submit:"Send edited message"});
  }
  async function stopTask() {
    const s = session();
    if (!s) return;
    await rpc(service(s), "stop", [s.sessionId]);
    state.stopped.add(s.sessionId);
    state.streams.delete(s.sessionId);
    await refreshSession(s.sessionId);
    renderTranscript();
    updateSendButton();
  }
  function pendingMessageRows(s) {
    const queue = state.pendingMessages.get(s?.sessionId) || [];
    return queue.map((m, idx) => {
      const act = async (method, extraArgs, control) => {
        control.disabled = true;
        try {
          const result = await rpc(service(s), method, [s.sessionId, m.messageUuid, ...extraArgs]);
          if (result?.error) throw new Error(result.error);
          if (result?.cancelled === false) toast("This message has already been delivered.");
          await refreshSession(s.sessionId);
          if (session()?.sessionId === s.sessionId) { renderTranscript(); updateSendButton(); }
        } catch (error) { toast(error.message, true); }
        finally { control.disabled = false; }
      };
      const moveTop = idx > 0 ? button("↑ Top", () => act("reorderPendingMessage", ["top"], moveTop), "quiet") : null;
      if (moveTop) moveTop.setAttribute("aria-label", "Move to top");
      const editBtn = m.text ? button("Edit", async () => {
        editBtn.disabled = true;
        try {
          const res = await rpc(service(s), "cancelPendingMessage", [s.sessionId, m.messageUuid]);
          if (res?.error) throw new Error(res.error);
          await refreshSession(s.sessionId);
          const input = document.getElementById("prompt");
          if (input && res?.cancelled !== false) {
            input.value = input.value.trim() ? `${input.value.trim()}\n${m.text}` : m.text;
            saveDraft();
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
          }
          if (session()?.sessionId === s.sessionId) { renderTranscript(); updateSendButton(); }
        } catch (error) { toast(error.message, true); }
        finally { editBtn.disabled = false; }
      }, "quiet") : null;
      if (editBtn) editBtn.setAttribute("aria-label", "Edit queued message");
      const remove = button("Remove", () => act("cancelPendingMessage", [], remove), "quiet");
      const guide = button(running(s) ? "Guide task" : "Send now", () => act("guidePendingMessage", [], guide), "quiet");
      guide.title = running(s) ? "Apply at the next safe boundary; running tools finish first." : "Send this held message; other held messages stay on hold.";
      const baseLabel = m.held ? "On hold" : m.delivery === "steer" ? "Guidance pending" : "Up next";
      const labelText = queue.length > 1 ? `${baseLabel} #${idx + 1}` : baseLabel;
      return el("div", {class:"pending-message"},
        el("div", {class:"pending-message-content"},
          el("span", {class:"pending-message-label"}, labelText),
          el("span", {class:"pending-message-text"}, m.text || "Attachments")),
        moveTop,
        editBtn,
        ...(m.delivery !== "steer" || m.held || !running(s) ? [guide] : []), remove);
    });
  }
  function updateSendButton() {
    const b = document.getElementById("send-button");
    if (!b) return;
    const active = running(session());
    b.className = "primary";
    b.replaceChildren(icon("arrow"), active ? "Queue" : "Send");
    b.disabled = pendingSubmissions.has(draftKey());
    const stop = document.getElementById("stop-button");
    if (stop) stop.hidden = !active;
    const options = document.getElementById("send-options");
    if (options) { options.hidden = !active; if (!active) options.removeAttribute("open"); }
    const steer = document.getElementById("steer-button");
    if (steer) steer.disabled = b.disabled;
    const note = document.getElementById("composer-note");
    if (note) note.textContent = active ? "Enter to queue · Shift+Enter for a new line" : "Enter to send · Shift+Enter for a new line";
    document.getElementById("pending-messages")?.replaceChildren(...pendingMessageRows(session()));
    const curSession = session();
    const pillsHost = document.getElementById("session-collab-pills");
    if (pillsHost && curSession) {
      pillsHost.replaceChildren(...[contextMeterPill(curSession), jobsBadge(curSession)].filter(Boolean));
    }
    const extrasHost = document.getElementById("session-heading-extras-host");
    if (extrasHost && curSession && window.QuixiSlots) {
      extrasHost.replaceChildren(...window.QuixiSlots.renderList("session.heading.extras", cordisAppBridge));
    }
    const footerHost = document.getElementById("composer-footer-host");
    if (footerHost && window.QuixiSlots) {
      footerHost.replaceChildren(...window.QuixiSlots.renderList("composer.footer", cordisAppBridge));
    }
    const barsHost = document.getElementById("collab-bars-host");
    if (barsHost) {
      const bars = collabComposerBars(curSession);
      barsHost.replaceChildren(...(bars ? [bars] : []));
    }
    const planBtn = document.getElementById("plan-toggle-button");
    if (planBtn) {
      const isPlan = curSession ? Boolean(state.collab.get(curSession.sessionId)?.planMode?.active) : state.draftPlanMode;
      planBtn.className = "quiet plan-toggle" + (isPlan ? " active" : "");
      planBtn.setAttribute("aria-pressed", String(isPlan));
      document.querySelector(".composer")?.classList.toggle("is-planning", isPlan);
    }
    const input = document.getElementById("prompt");
    if (input) input.placeholder = active ? "Add a follow-up…" : "Write your prompt to QuixiDesk";
  }
  const TITLE_STOP_WORDS = new Set([
    "a","an","the","of","to","in","on","at","for","with","from","by","about","into","onto","as",
    "is","are","was","were","be","been","being","it","its","this","that","these","those","my","our",
    "your","their","me","us","we","i","you","they","them","not","no","good","bad","like","should",
    "would","could","can","will","may","might","must","just","really","very","some","any","all",
    "how","what","why","when","where","who","which","here","there","have","has","had","do","does",
    "did","and","or","but","so","if","then","than","also","too","now","still","please","let","lets",
    "make","easier","possible","sure","help","want","need","continue","work","working","explore",
    "exploring","read","reading","look","looking","check","checking","inspect","take","see","using",
    "used","use","via","new","task","session",
  ]);
  const TITLE_BOILERPLATE = new Set([
    "handoff","readme","agents","todo","todos","notes","plan","changelog","license","makefile",
    "cargo","package","tsconfig","index","lib","main","mod","app","src","crates","packages","docs",
    "proposals","test","tests","bin","bins","dist","out","blob","tree","master","pull","issues",
    "commits","commit","users","home",
  ]);
  const TITLE_CANONICAL = {
    mcp:"MCP",pty:"PTY",ptys:"PTYs",lsp:"LSP",ui:"UI",ux:"UX",ipc:"IPC",eipc:"EIPC",sse:"SSE",
    cli:"CLI",api:"API",apis:"APIs",llm:"LLM",llms:"LLMs",dag:"DAG",dags:"DAGs",ast:"AST",sdk:"SDK",
    sql:"SQL",ssh:"SSH",tls:"TLS",http:"HTTP",https:"HTTPS",json:"JSON",html:"HTML",css:"CSS",
    svg:"SVG",pdf:"PDF",cpu:"CPU",gpu:"GPU",pr:"PR",prs:"PRs",ci:"CI",os:"OS",macos:"macOS",
    ios:"iOS",ipados:"iPadOS",webkit:"WebKit",wkwebview:"WKWebView",github:"GitHub",gitlab:"GitLab",
    openai:"OpenAI",deepseek:"DeepSeek",quixidesk:"QuixiDesk",quixi:"Quixi",javascript:"JavaScript",
    typescript:"TypeScript",
  };
  function titleWordCase(raw) {
    const t = String(raw || "").replace(/^[^a-zA-Z0-9+#]+|[^a-zA-Z0-9+#]+$/g, "");
    if (!t) return "";
    const lower = t.toLowerCase();
    if (TITLE_CANONICAL[lower]) return TITLE_CANONICAL[lower];
    if (/[A-Z]/.test(t.slice(1)) || (t.length >= 2 && t.length <= 5 && /^[A-Z0-9]+$/.test(t))) return t;
    return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
  }
  function conciseSessionTitle(raw) {
    const cleaned = String(raw || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/<pasted_content[\s\S]*?<\/pasted_content>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return "New Task";
    const slugWords = (seg) => {
      const base = seg.split("/").pop().replace(/\.[a-z0-9]{1,5}$/i, "");
      if (!base || TITLE_BOILERPLATE.has(base.toLowerCase())) return [];
      return base
        .split(/[-_.]+/)
        .filter((p) => p && !TITLE_STOP_WORDS.has(p.toLowerCase()) && !TITLE_BOILERPLATE.has(p.toLowerCase()))
        .map(titleWordCase)
        .filter(Boolean)
        .slice(0, 3);
    };
    let pathWords = [];
    for (const tok of cleaned.split(/\s+/)) {
      const stripped = tok.replace(/^["'`([\s]+|["'`)\],;:.]+$/g, "");
      if (/^https?:\/\//i.test(stripped)) {
        const segs = stripped.replace(/^https?:\/\//i, "").split(/[?#]/)[0].split("/").filter(Boolean);
        for (let i = segs.length - 1; i >= 1; i--) {
          if (/^\d+$/.test(segs[i])) continue;
          const w = slugWords(segs[i]);
          if (w.length) { pathWords = w; break; }
        }
      } else if (stripped.includes("/") || /\.(rs|ts|tsx|js|cjs|mjs|py|go|md|toml|json|yaml|yml|css|html|sh)$/i.test(stripped)) {
        const segs = stripped.replace(/^~\//, "").split("/").filter((s) => s && s !== "." && s !== "..");
        for (let i = segs.length - 1; i >= 0; i--) {
          const w = slugWords(segs[i]);
          if (w.length) { pathWords = w; break; }
        }
      }
      if (pathWords.length) break;
    }
    let clause = cleaned.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").split(/(?:\.\s+|[!?\n])/)[0].trim();
    const prefixes = [
      "please read handoff.md and continue our work on ",
      "please read handoff.md and ",
      "read handoff.md and continue our work on ",
      "continue our work on ",
      "continue working on ",
      "make it easier to ",
      "make it possible to ",
      "i would like to ","i'd like to ","i want to ","i need to ","we need to ",
      "can you please ","could you please ","help me ","can you ","could you ","would you ",
      "please explore ","please read ","please check ","please ","let's ","lets ",
    ];
    let matched = true;
    while (matched) {
      matched = false;
      const low = clause.toLowerCase();
      for (const p of prefixes) {
        if (low.startsWith(p)) { clause = clause.slice(p.length).trim(); matched = true; break; }
      }
    }
    const ofMatch = clause.match(/\b([a-zA-Z][a-zA-Z0-9-]{2,})\s+of\s+(?:the\s+|a\s+|an\s+|our\s+|my\s+)?([a-zA-Z][a-zA-Z0-9-]{2,})\b/i);
    if (ofMatch && !TITLE_STOP_WORDS.has(ofMatch[1].toLowerCase()) && !TITLE_STOP_WORDS.has(ofMatch[2].toLowerCase())) {
      const subj = ofMatch[2].replace(/ies$/i, "y").replace(/([^suoi])s$/i, "$1");
      return `${titleWordCase(subj)} ${titleWordCase(ofMatch[1])}`;
    }
    const topicWords = [];
    for (const rawTok of clause.split(/[\s,;]+/)) {
      const tok = rawTok.replace(/^["'`([\s]+|["'`)\].,;:]+$/g, "");
      if (!tok || /^https?:\/\//i.test(tok) || tok.includes("/") || !/[a-zA-Z]/.test(tok)) continue;
      const baseCheck = tok.replace(/\.[a-z0-9]{1,4}$/i, "").toLowerCase();
      if (TITLE_BOILERPLATE.has(baseCheck)) continue;
      for (const sub of tok.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "").split(/[-_]+/)) {
        const low = sub.toLowerCase();
        if (sub.length <= 1 || TITLE_STOP_WORDS.has(low) || TITLE_BOILERPLATE.has(low)) continue;
        const c = titleWordCase(sub);
        if (c && !topicWords.some((x) => x.toLowerCase() === c.toLowerCase())) topicWords.push(c);
        if (topicWords.length >= 3) break;
      }
      if (topicWords.length >= 3) break;
    }
    if (pathWords.length >= 2 && topicWords.length <= 1) {
      return [...pathWords, ...topicWords.filter((w) => !pathWords.some((p) => p.toLowerCase() === w.toLowerCase()))].slice(0, 3).join(" ");
    }
    if (pathWords.length && topicWords.length) {
      const merged = pathWords.slice(0, 2);
      for (const w of topicWords) {
        if (merged.length >= 3) break;
        if (!merged.some((p) => p.toLowerCase() === w.toLowerCase())) merged.push(w);
      }
      return merged.join(" ");
    }
    if (pathWords.length) return pathWords.slice(0, 3).join(" ");
    if (topicWords.length) return topicWords.slice(0, 3).join(" ");
    return clause.split(/\s+/).map(titleWordCase).filter(Boolean).slice(0, 3).join(" ") || "New Task";
  }
  async function refreshSession(id) {
    let old = state.sessions.find((s) => s.sessionId === id);
    if (!old) { await loadSessions(); old = state.sessions.find((s) => s.sessionId === id); }
    if (!old) return;
    const pending = await rpc(service(old), "getPendingMessages", [id]);
    state.pendingMessages.set(id, Array.isArray(pending) ? pending : []);
    const value = await rpc(service(old), "getSession", [id]);
    if (value) {
      Object.assign(old, value);
      state.approvals.set(
        id,
        (await rpc(service(old), "getToolPermissions", [id])) || [],
      );
      const children = await rpc(service(old), "listSubagents", [id]);
      state.subagents.set(id, Array.isArray(children) ? children : []);
      const collab = await rpc(service(old), "getCollabState", [id]);
      if (collab && typeof collab === "object") state.collab.set(id, collab);
      const jobs = await rpc(service(old), "listJobs", [id]);
      if (Array.isArray(jobs)) state.jobs.set(id, jobs);
      if (old._kind === "code")
        state.transcripts.set(
          id,
          (await rpc("LocalSessions", "getTranscript", [id])) || [],
        );
      if (state.id === id) {
        const h2 = document.querySelector(".session-heading h2");
        if (h2) h2.textContent = old.title || "Untitled task";
      }
    }
    renderRecents();
  }
  function formatTokens(n) {
    n = Number(n || 0);
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
    if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
    return String(n);
  }
  function contextMeterPill(s) {
    if (window.QuixiSlots?.entries("composer.footer")?.length) return null;
    const m = state.collab.get(s.sessionId)?.contextMeter;
    if (!m || (!m.projectedTokens && !m.pressureTokens)) return null;
    const used = m.projectedTokens || m.pressureTokens || 0;
    const win = m.contextWindow || 128000;
    const pct = Math.min(100, Math.round((used / Math.max(1, win)) * 100));
    const totalIn = (m.inputTokens || 0) + (m.cacheReadTokens || 0) + (m.cacheWriteTokens || 0);
    const cachePct = totalIn > 0 && m.cacheReadTokens > 0 ? Math.round((m.cacheReadTokens / totalIn) * 100) : 0;
    const label = `${formatTokens(used)} / ${formatTokens(win)}${cachePct ? ` · ${cachePct}% cached` : ""}`;
    return button(label, () => {
      const d = dialog("Context & token usage", [
        el("p", { class: "hint" }, `Context occupancy: ${pct}% of ${win.toLocaleString()} tokens`),
        el("div", { class: "meter-track" }, el("div", { class: "meter-fill", style: `width:${pct}%` })),
        el("div", { class: "stats-grid" },
          el("div", {}, el("small", {}, "Uncached input"), el("strong", {}, (m.inputTokens || 0).toLocaleString())),
          el("div", {}, el("small", {}, "Cache hits"), el("strong", {}, (m.cacheReadTokens || 0).toLocaleString())),
          el("div", {}, el("small", {}, "Output tokens"), el("strong", {}, (m.outputTokens || 0).toLocaleString())),
          el("div", {}, el("small", {}, "Compactions"), el("strong", {}, String(m.compactions || 0))),
        ),
        el("div", { class: "dialog-actions" },
          button("Compact context now", async () => {
            const res = await rpc(service(s), "compactSession", [s.sessionId]);
            if (res?.error) throw new Error(res.error);
            d.close();
            await refreshSession(s.sessionId);
            renderPage();
            toast(res?.compacted ? `Saved ~${res.savedTokens} tokens.` : (res?.message || "Already compact."));
          }, "primary"),
          button("Close", () => d.close(), "quiet"),
        ),
      ]);
    }, "quiet context-meter-pill" + (pct >= 75 ? " high" : ""));
  }
  function jobsBadge(s) {
    const list = state.jobs.get(s.sessionId) || [];
    if (!list.length) return null;
    const activeCount = list.filter(j => ["running", "stopping"].includes(j.status)).length;
    return button(
      activeCount ? `Jobs · ${activeCount} running` : `Jobs · ${list.length}`,
      () => openJobsDialog(s),
      "quiet jobs-pill" + (activeCount ? " active" : ""),
      "tools",
    );
  }
  async function openJobsDialog(s) {
    const list = (await rpc(service(s), "listJobs", [s.sessionId])) || [];
    state.jobs.set(s.sessionId, list);
    const body = el("div", { class: "jobs-list" });
    for (const j of list) {
      const outPre = el("pre", { class: "code-preview job-output", hidden: true }, "Loading…");
      const viewBtn = button("Output", async () => {
        outPre.hidden = !outPre.hidden;
        if (!outPre.hidden) {
          const r = await rpc(service(s), "readJobOutput", [s.sessionId, j.id, 0]);
          outPre.textContent = r?.text || "(no output yet)";
        }
      }, "quiet");
      let armedUntil = 0;
      let armTimer = null;
      let killBtn = null;
      if (["running", "stopping"].includes(j.status)) {
        killBtn = button("Stop job", async () => {
          const now = Date.now();
          if (now > armedUntil) {
            armedUntil = now + 3000;
            killBtn.textContent = "Confirm stop";
            clearTimeout(armTimer);
            armTimer = setTimeout(() => {
              if (killBtn.isConnected) killBtn.textContent = "Stop job";
            }, 3050);
            return;
          }
          clearTimeout(armTimer);
          const r = await rpc(service(s), "killJob", [s.sessionId, j.id, "Stopped by user"]);
          if (r?.error) throw new Error(r.error);
          toast("Stopped background job.");
          d.close();
          await refreshSession(s.sessionId);
          renderPage();
        }, "quiet danger");
      }
      body.append(
        el("div", { class: "job-card" },
          el("div", { class: "row" },
            el("div", { class: "grow" },
              el("strong", {}, j.label || j.id),
              el("p", { class: "hint" }, [j.id, j.status, j.detail].filter(Boolean).join(" · ")),
            ),
            viewBtn,
            killBtn,
          ),
          outPre,
        ),
      );
    }
    if (!list.length) body.append(el("p", { class: "muted" }, "No background jobs in this conversation."));
    const d = dialog("Background jobs", body, { wide: true });
  }
  async function openInDialog(s) {
    const folder = s?.cwd || currentFolder();
    if (!folder) return;
    const apps = (await rpc(service(s), "listWorkspaceApps", [])) || [{ id: "finder", name: "File Manager" }];
    const d = dialog("Open workspace in…", [
      el("p", { class: "path" }, folder),
      el("div", { class: "list" },
        ...apps.map(a => button(a.name, async () => {
          const r = await rpc(service(s), "openWorkspacePath", [folder, "", a.id, false]);
          if (r?.error) throw new Error(r.error);
          d.close();
        }, "quiet", "folder")),
      ),
    ]);
  }
  function collabComposerBars(s) {
    if (!s) return null;
    const collab = state.collab.get(s.sessionId);
    if (!collab) return null;
    const bars = [];
    const goal = collab.goal;
    if (goal && typeof goal === "object" && goal.id) {
      const act = async (action) => {
        const r = await rpc(service(s), "manageGoal", [s.sessionId, action, { revision: goal.revision }]);
        if (r?.error) throw new Error(r.error);
        await refreshSession(s.sessionId);
        renderPage();
      };
      bars.push(el("div", { class: "goal-bar", "aria-label": "Session goal" },
        icon("spark", 14),
        el("div", { class: "grow" },
          el("strong", {}, `Goal (${goal.phase}${goal.activation === "armed" ? " · armed" : ""}) · Round ${goal.roundsStarted || 0}/${goal.maxGoalRounds || 25}`),
          el("span", { class: "goal-text" }, goal.objective),
          goal.blockedMessage ? el("small", { class: "error-text" }, " · " + goal.blockedMessage) : null,
        ),
        goal.phase !== "complete" ? button("Edit", () => {
          formDialog("Edit session goal", [
            { name: "objective", label: "Completion objective", value: goal.objective || "", required: true, multiline: true },
            { name: "maxRounds", label: "Max continuation rounds", value: String(goal.maxGoalRounds || 25), required: true },
          ], async (vals) => {
            const r = await rpc(service(s), "manageGoal", [s.sessionId, "edit", {
              revision: goal.revision,
              objective: vals.objective.trim(),
              max_goal_rounds: Math.max(1, Math.min(256, Number(vals.maxRounds) || 25)),
            }]);
            if (r?.error) throw new Error(r.error);
            await refreshSession(s.sessionId);
            renderPage();
            toast("Updated session goal.");
          });
        }, "quiet") : null,
        goal.phase === "active" && goal.activation === "armed"
          ? button("Pause", () => act("pause"), "quiet")
          : goal.phase !== "complete"
            ? button("Resume", () => act("resume"), "quiet")
            : null,
        goal.phase !== "complete" ? button("Complete", () => act("complete"), "quiet") : null,
        button("Clear", () => act("clear"), "quiet"),
      ));
    }
    const planMode = collab.planMode;
    if (planMode?.active) {
      bars.push(el("div", { class: "dsh-plan-pill-bar", "aria-label": "Plan Mode active" },
        el("span", { class: "dsh-plan-pill-badge" }, icon("spark", 13), "Plan Mode"),
        el("span", { class: "dsh-plan-pill-text grow" }, "Read-only exploration & architecture design — edits paused until plan approval"),
        button("Exit Plan", async () => {
          const updated = await rpc(service(s), "setPlanMode", [s.sessionId, false]);
          if (updated) state.collab.set(s.sessionId, updated);
          renderPage();
        }, "quiet"),
      ));
    }
    if (planMode?.planMarkdown) {
      const statusLabel =
        planMode.planStatus === "approved"
          ? "Approved · Implementing"
          : planMode.planStatus === "awaiting_review"
            ? "Awaiting review"
            : planMode.active
              ? "Drafting"
              : "Saved plan";
      const planTitle = planMode.planTitle || "Implementation Plan";
      bars.push(el("div", { class: "dsh-plan-card-bar", "aria-label": "Session implementation plan" },
        icon("file", 14),
        el("div", { class: "grow" },
          el("strong", {}, planTitle),
          el("span", { class: "dsh-plan-status-chip " + (planMode.planStatus || "saved") }, statusLabel),
        ),
        button("View Plan", () => {
          const modal = dialog(planTitle, [
            el("p", { class: "hint" }, `Status: ${statusLabel}`),
            el("div", { class: "dsh-plan-viewer-body" }, plainBody(planMode.planMarkdown)),
            el("div", { class: "dialog-actions" }, button("Close", () => modal.close(), "primary")),
          ], { wide: true });
        }, "quiet"),
      ));
    }
    const todos = collab.todos || [];
    if (todos.length) {
      const done = todos.filter(t => t.status === "completed").length;
      const inProg = todos.filter(t => t.status === "in_progress");
      const active = inProg[0] || todos.find(t => t.status === "pending");
      const pct = Math.round((done / todos.length) * 100);
      bars.push(el("details", { class: "todo-bar dsh-todo-dock", "data-disclosure": "composer-todos" },
        el("summary", {},
          icon("check", 13),
          el("strong", {}, `Tasks ${done}/${todos.length}`),
          el("span", { class: "dsh-todo-meter", "aria-hidden": "true" },
            el("span", { class: "dsh-todo-meter-fill", style: `width:${pct}%` }),
          ),
          active
            ? el("span", { class: "todo-active" },
                (active.status === "in_progress" ? "▸ " : "Next: ") + active.content)
            : el("span", { class: "todo-active completed" }, "All tasks completed ✓"),
        ),
        el("ul", { class: "todo-list" },
          ...todos.map(t => el("li", { class: "todo-item " + t.status },
            el("span", { class: "todo-badge" }, t.status === "completed" ? "✓" : t.status === "in_progress" ? "▸" : "○"),
            el("span", { class: "todo-text" }, t.content),
          )),
        ),
      ));
    }
    return bars.length ? el("div", { class: "collab-bars" }, ...bars) : null;
  }
  const secretMaskPattern = /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{30,})\b/g;
  function maskSecretsForDisplay(text) {
    if (window.QuixiCordis) {
      const res = window.QuixiCordis.waterfall(
        "ui/mask-secrets",
        { raw: text, masked: text, hadSecrets: false },
        (v) => v,
      );
      return { masked: res.masked ?? text, hadSecrets: Boolean(res.hadSecrets) };
    }
    if (!secretMaskPattern.test(text)) return { masked: text, hadSecrets: false };
    secretMaskPattern.lastIndex = 0;
    const masked = text.replace(secretMaskPattern, (m) => m.slice(0, 5) + "••••••••" + m.slice(-3));
    return { masked, hadSecrets: true };
  }
  function quoteIntoComposer(texts) {
    const prompt = document.getElementById("prompt");
    if (!prompt) return;
    const sel = String(window.getSelection?.()?.toString() || "").trim();
    const snippet = (sel && texts.includes(sel) ? sel : texts.split("\n").slice(0, 6).join("\n")).trim();
    if (!snippet) return;
    const quoted = snippet.split("\n").map(l => `> ${l}`).join("\n") + "\n\n";
    prompt.value = (prompt.value ? prompt.value.trimEnd() + "\n\n" : "") + quoted;
    saveDraft();
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  }
  async function openWorkspaceDiffModal(cwd, relPath) {
    if (!cwd || !relPath) return;
    const diff = await api("/api/quixi/workspace/diff", { cwd, path: relPath });
    if (diff?.error) throw new Error(diff.error);
    let mode = "split";
    const diffHost = el("div", { class: "dsh-diff-body" });
    const unifiedBtn = button("Unified", () => { mode = "unified"; drawDiff(); }, "quiet");
    const splitBtn = button("Split", () => { mode = "split"; drawDiff(); }, "quiet active");
    function drawDiff() {
      unifiedBtn.classList.toggle("active", mode === "unified");
      splitBtn.classList.toggle("active", mode === "split");
      if (diff.binary) {
        diffHost.replaceChildren(el("p", { class: "hint" }, "Binary file changed — text comparison unavailable."));
        return;
      }
      if (diff.oversized) {
        diffHost.replaceChildren(el("p", { class: "hint" }, "File exceeds 512 KB diff preview budget."));
        return;
      }
      if (!diff.hunks?.length) {
        diffHost.replaceChildren(el("p", { class: "hint" }, "No uncommitted or HEAD line differences for this file."));
        return;
      }
      diffHost.replaceChildren(...diff.hunks.map((h) => {
        if (mode === "unified") {
          return el("div", { class: "dsh-hunk-block" },
            el("div", { class: "dsh-hunk-header" }, h.header),
            el("table", { class: "dsh-diff-table unified" },
              el("tbody", {}, ...(h.lines || []).map((ln) =>
                el("tr", { class: "diff-row-" + ln.kind },
                  el("td", { class: "diff-ln" }, ln.oldLine ?? ""),
                  el("td", { class: "diff-ln" }, ln.newLine ?? ""),
                  el("td", { class: "diff-sign" }, ln.kind === "add" ? "+" : ln.kind === "del" ? "-" : " "),
                  el("td", { class: "diff-code" }, ln.text || " "),
                ),
              )),
            ),
          );
        }
        // Pair deletions & additions within consecutive change runs for side-by-side (`ui-deliverables` `changes-review`):
        const rows = [];
        const lines = h.lines || [];
        for (let i = 0; i < lines.length; ) {
          if (lines[i].kind === "ctx") {
            const ln = lines[i++];
            rows.push([ln, ln]);
            continue;
          }
          const dels = [], adds = [];
          while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
          while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
          const maxLen = Math.max(dels.length, adds.length);
          for (let k = 0; k < maxLen; k++) rows.push([dels[k] || null, adds[k] || null]);
        }
        return el("div", { class: "dsh-hunk-block" },
          el("div", { class: "dsh-hunk-header" }, h.header),
          el("table", { class: "dsh-diff-table split" },
            el("tbody", {}, ...rows.map(([left, right]) =>
              el("tr", {},
                el("td", { class: "diff-ln " + (left ? "diff-row-" + left.kind : "diff-empty") }, left?.oldLine ?? ""),
                el("td", { class: "diff-code " + (left ? "diff-row-" + left.kind : "diff-empty") }, left ? (left.text || " ") : ""),
                el("td", { class: "diff-ln " + (right ? "diff-row-" + right.kind : "diff-empty") }, right?.newLine ?? ""),
                el("td", { class: "diff-code " + (right ? "diff-row-" + right.kind : "diff-empty") }, right ? (right.text || " ") : ""),
              ),
            )),
          ),
        );
      }));
    }
    drawDiff();
    const d = dialog(diff.relativePath || relPath, [
      el("div", { class: "row dsh-diff-toolbar" },
        el("div", { class: "cordis-segmented" }, splitBtn, unifiedBtn),
        el("span", { class: "diff-stat-add" }, `+${diff.added || 0}`),
        el("span", { class: "diff-stat-del" }, `-${diff.deleted || 0}`),
        el("span", { class: "grow" }),
        diff.path ? button("Preview file", () => {
          d.close();
          void openWorkspaceFileInDock(diff.path, null);
        }, "quiet") : null,
      ),
      diffHost,
    ], { wide: true });
  }
  async function openWorkspaceFileInDock(targetPath, lineNum = null) {
    const s = session();
    const folder = s?.cwd || currentFolder();
    if (!targetPath) return;
    let absPath = targetPath;
    if (!targetPath.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(targetPath)) {
      if (!folder) { toast("Choose a workspace folder to preview relative file paths.", true); return; }
      absPath = folder.replace(/\/+$/, "") + "/" + targetPath.replace(/^\/+/, "");
    }
    if (s && state.page === "chat") {
      await contextDrawer("files", { file: absPath, line: lineNum ? Number(lineNum) : null });
      return;
    }
    const r = await api("/api/quixi/workspace/read", { path: absPath });
    if (r?.error) throw new Error(r.error);
    dialog(absPath.split(/[\\/]/).pop() || absPath, el("pre", { class: "code-preview" }, r.contents || ""), { wide: true });
  }
  function deliverablesCard(rec, s) {
    const changes = rec.workspaceChanges;
    const presented = rec.presentedFiles || [];
    if (!changes?.files?.length && !presented.length) return null;
    const folder = s?.cwd || currentFolder();
    return el("section", { class: "deliverables-card", "aria-label": "Turn deliverables" },
      changes?.files?.length ? el("details", { class: "changed-files-group" },
        el("summary", {},
          icon("code", 14),
          el("strong", {}, `${changes.totalFiles || changes.files.length} changed file${(changes.totalFiles || changes.files.length) === 1 ? "" : "s"}`),
          el("span", { class: "diff-stat-add" }, `+${changes.added || 0}`),
          el("span", { class: "diff-stat-del" }, `-${changes.deleted || 0}`),
        ),
        el("div", { class: "changed-files-list" },
          ...changes.files.map(f => el("details", { class: "changed-file-item" },
            el("summary", {},
              el("span", { class: "changed-file-path" }, f.display || f.path),
              el("small", { class: "changed-file-status" }, f.binary ? "binary" : f.oversized ? "oversized" : `${f.status} · +${f.added} -${f.deleted}`),
              folder && !f.binary ? button("Diff", (ev) => {
                ev.stopPropagation();
                return openWorkspaceDiffModal(folder, f.path);
              }, "quiet") : null,
              folder ? button("Reveal", (ev) => {
                ev.stopPropagation();
                return rpc(service(s), "openWorkspacePath", [folder, f.path, "", true]);
              }, "quiet") : null,
            ),
            f.hunks?.length
              ? el("div", { class: "diff-hunks" },
                  ...f.hunks.map(h => el("pre", { class: "diff-hunk" },
                    `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n` +
                    (h.lines || []).join("\n"),
                  )),
                )
              : el("p", { class: "hint" }, f.binary ? "Binary file changed." : "Click Diff to inspect full side-by-side changes."),
          )),
        ),
      ) : null,
      presented.length ? el("div", { class: "presented-files" },
        ...presented.map(p => el("div", { class: "presented-file-chip" },
          icon("file", 14),
          el("div", { class: "grow" },
            el("strong", {}, p.path),
            p.description ? el("small", {}, " — " + p.description) : null,
          ),
          folder ? button("Preview", () => openWorkspaceFileInDock(p.path, null), "quiet") : null,
          folder ? button("Open", () => rpc(service(s), "openWorkspacePath", [folder, p.path, "", false]), "quiet") : null,
        )),
      ) : null,
    );
  }
  function questionFormBody(questions, onSubmit, onDismiss) {
    const selections = new Map();
    const customs = new Map();
    const wrap = el("div", { class: "question-fields" });
    for (const q of questions || []) {
      const qid = q.id || q.question;
      selections.set(qid, new Set());
      const multi = Boolean(q.multi_select || q.multiSelect);
      const opts = el("div", { class: "question-options" });
      for (const opt of q.options || []) {
        const input = el("input", {
          type: multi ? "checkbox" : "radio",
          name: `ask-${qid}`,
          onChange: () => {
            const set = selections.get(qid);
            if (!multi) set.clear();
            if (input.checked) set.add(opt.label);
            else set.delete(opt.label);
          },
        });
        opts.append(el("label", { class: "question-option" },
          input,
          el("span", {},
            el("strong", {}, opt.label),
            opt.description ? el("small", {}, " — " + opt.description) : null,
          ),
        ));
      }
      const other = el("input", {
        placeholder: "Other / custom answer…",
        "aria-label": `Custom answer for ${q.question}`,
        onInput: () => customs.set(qid, other.value.trim()),
      });
      wrap.append(el("fieldset", { class: "question-group" },
        q.header ? el("legend", {}, q.header) : null,
        el("p", { class: "question-prompt" }, q.question),
        q.detail ? el("p", { class: "hint" }, q.detail) : null,
        opts,
        other,
      ));
    }
    const actions = el("div", { class: "permission-actions" },
      button("Submit answer", () => {
        const answers = (questions || []).map(q => {
          const qid = q.id || q.question;
          const custom = customs.get(qid) || "";
          const multi = Boolean(q.multi_select || q.multiSelect);
          const selected = (!multi && custom) ? [] : [...(selections.get(qid) || [])];
          return { id: qid, selected, ...(custom ? { custom } : {}) };
        });
        return onSubmit(answers);
      }, "primary"),
      onDismiss ? button("Dismiss", onDismiss, "quiet") : null,
    );
    wrap.append(actions);
    return wrap;
  }
  async function openTranscript() {
    await refreshSession(state.id);
    renderTranscript();
    updateSendButton();
  }
  function textBlocks(message) {
    const content = message?.message?.content || message?.content || [];
    return typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content
        : [];
  }
  // Render a small, safe Markdown subset as DOM nodes. Model text is never HTML.
  function inlineText(text) {
    const out = document.createDocumentFragment();
    text = String(text ?? "");
    // Bound inline parsing work. Unmatched delimiters must not trigger an
    // unanchored regex scan of the entire remaining response at every character.
    const pattern = /^(?:`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^\s)]+\))/;
    const matches = [];
    for (let i = 0; i < text.length;) {
      if (!"`*[".includes(text[i])) { i++; continue; }
      const match = text.slice(i, i + 1024).match(pattern);
      if (!match) { i++; continue; }
      match.index = i; matches.push(match); i += match[0].length;
    }
    let last = 0;
    for (const match of matches) {
      out.append(document.createTextNode(text.slice(last, match.index)));
      const token = match[0];
      if (token.startsWith("`")) {
        const inner = token.slice(1, -1);
        const fileMatch =
          state.page === "chat" &&
          (session()?.cwd || currentFolder()) &&
          !inner.includes("..") &&
          inner.includes("/") &&
          /^([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,10})(?::(\d+))?$/.exec(inner);
        if (fileMatch) {
          const [, fpath, ln] = fileMatch;
          const codeEl = el(
            "code",
            {
              class: "prose-file-link",
              title: `Preview ${fpath}${ln ? " at line " + ln : ""} in workspace dock`,
              onClick: (ev) => {
                ev.stopPropagation();
                openWorkspaceFileInDock(fpath, ln ? Number(ln) : null).catch((err) => toast(err.message, true));
              },
            },
            inner,
          );
          out.append(codeEl);
        } else {
          out.append(el("code", {}, inner));
        }
      }
      else if (token.startsWith("**"))
        out.append(el("strong", {}, token.slice(2, -2)));
      else if (token.startsWith("*"))
        out.append(el("em", {}, token.slice(1, -1)));
      else {
        const [, label, url] = token.match(/^\[([^\]]+)\]\((.+)\)$/);
        const artifact = url.match(
          /^app:\/\/localhost\/cowork-artifact\/([a-zA-Z0-9-]+)$/,
        );
        if (artifact || /^https?:\/\//i.test(url)) {
          out.append(
            el(
              "a",
              {
                href: artifact ? "#" : url,
                onClick: (event) => {
                  event.preventDefault();
                  (artifact
                    ? openArtifact(artifact[1])
                    : openExternal(url)
                  ).catch((error) => toast(error.message, true));
                },
              },
              label,
            ),
          );
        } else out.append(document.createTextNode(token));
      }
      last = match.index + token.length;
    }
    out.append(document.createTextNode(text.slice(last)));
    return out;
  }
  function plainBody(text) {
    const box = el("div", { class: "body" });
    const normalized = String(text ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n");
    // Large responses remain complete and copyable without allocating an
    // unbounded Markdown DOM on every streaming update.
    if (normalized.length > 200000) {
      box.append(el("pre", {class:"plain-response"}, normalized));
      return box;
    }
    const lines = normalized.split("\n");
    const cells = (line) =>
      line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim());
    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      if (/^\s*```/.test(line)) {
        const language = line.trim().slice(3).trim() || "Code";
        const code = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i]))
          code.push(lines[i++]);
        if (i < lines.length) i++;
        const value = code.join("\n");
        box.append(
          el(
            "div",
            { class: "code-block" },
            el(
              "div",
              { class: "code-head" },
              el("span", {}, language),
              button("Copy code", () => copy(value), "quiet"),
            ),
            el("pre", {}, el("code", {}, value)),
          ),
        );
      } else if (/^#{1,6}\s/.test(line)) {
        const [, hashes, title] = line.match(/^(#{1,6})\s+(.*)$/);
        box.append(
          el("h" + Math.min(hashes.length + 1, 6), {}, inlineText(title)),
        );
        i++;
      } else if (
        i + 1 < lines.length &&
        line.includes("|") &&
        /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
      ) {
        const table = el(
          "table",
          {},
          el(
            "thead",
            {},
            el(
              "tr",
              {},
              ...cells(line).map((c) => el("th", {}, inlineText(c))),
            ),
          ),
        );
        const body = el("tbody", {});
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes("|"))
          body.append(
            el(
              "tr",
              {},
              ...cells(lines[i++]).map((c) => el("td", {}, inlineText(c))),
            ),
          );
        table.append(body);
        box.append(el("div", { class: "table-wrap" }, table));
      } else if (/^\s*([-*+] |\d+\. )/.test(line)) {
        const ordered = /^\s*\d+\. /.test(line);
        const list = el(
          ordered ? "ol" : "ul",
          ordered ? { start: line.match(/\d+/)[0] } : {},
        );
        const pattern = ordered ? /^\s*\d+\. (.*)$/ : /^\s*[-*+] (.*)$/;
        while (i < lines.length && pattern.test(lines[i]))
          list.append(
            el("li", {}, inlineText(lines[i++].replace(pattern, "$1"))),
          );
        box.append(list);
      } else if (/^>\s?/.test(line)) {
        const quote = [];
        while (i < lines.length && /^>\s?/.test(lines[i]))
          quote.push(lines[i++].replace(/^>\s?/, ""));
        box.append(el("blockquote", {}, inlineText(quote.join("\n"))));
      } else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        box.append(el("hr"));
        i++;
      } else {
        const paragraph = [lines[i++]];
        while (
          i < lines.length &&
          lines[i].trim() &&
          !/^\s*(#{1,6}\s|```|[-*+] |\d+\. |>)/.test(lines[i]) &&
          !(
            i + 1 < lines.length &&
            lines[i].includes("|") &&
            /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])
          )
        )
          paragraph.push(lines[i++]);
        box.append(el("p", {}, inlineText(paragraph.join("\n"))));
      }
    }
    return box;
  }
  function permissionCard(request, s) {
    if (request.kind === "plan_review") {
      const feedback = el("textarea", {
        rows: 2,
        placeholder: "Optional revision notes if you want changes before implementation…",
        "aria-label": "Plan revision feedback",
      });
      const card = el(
        "section",
        { class: "permission-card plan-review-card", "aria-label": "Plan review requested" },
        el("p", { class: "hint" }, "Plan Mode · Review before any files are changed"),
        el("h3", {}, "Approve implementation plan?"),
        el("div", { class: "plan-review-body" }, plainBody(request.plan || request.input?.plan || "")),
        field("Revision feedback (optional)", feedback),
      );
      const decide = async (decision) => {
        const controls = [...card.querySelectorAll("button, textarea")];
        controls.forEach((b) => (b.disabled = true));
        try {
          const r = await rpc(service(s), "resolveToolPermission", [
            s.sessionId,
            request.requestId,
            decision,
          ]);
          if (r?.error) throw new Error(r.error);
          await refreshSession(s.sessionId);
          renderPage();
        } finally {
          controls.forEach((b) => (b.disabled = false));
        }
      };
      card.append(
        el("div", { class: "permission-actions" },
          button("Approve & implement", () => decide("approve"), "primary"),
          button("Keep planning", () => decide("revise:" + (feedback.value.trim() || "Revise the plan.")), "quiet"),
          button("Dismiss", () => decide("deny"), "quiet"),
        ),
      );
      return card;
    }
    if (request.kind === "ask_user") {
      const card = el(
        "section",
        { class: "permission-card ask-user-card", "aria-label": "Question from assistant" },
        el("p", { class: "hint" }, request.timeoutSeconds
          ? `Assistant question · Timed wait (${request.timeoutSeconds}s; stays open if unanswered)`
          : "Assistant question"),
        el("h3", {}, "Your input is requested"),
      );
      const decide = async (decision) => {
        const controls = [...card.querySelectorAll("button, input")];
        controls.forEach((b) => (b.disabled = true));
        try {
          const r = await rpc(service(s), "resolveToolPermission", [
            s.sessionId,
            request.requestId,
            decision,
          ]);
          if (r?.error) throw new Error(r.error);
          await refreshSession(s.sessionId);
          renderTranscript();
          updateSendButton();
        } finally {
          controls.forEach((b) => (b.disabled = false));
        }
      };
      card.append(questionFormBody(
        request.questions || [],
        (answers) => decide("answer:" + JSON.stringify({ answers })),
        () => decide("deny"),
      ));
      return card;
    }
    if (request.kind === "subagent_model") {
      const options = request.availableModels || [];
      const defaultKey =
        request.requestedProvider && request.requestedModel
          ? `${request.requestedProvider}:${request.requestedModel}`
          : options[0]
            ? `${options[0].providerId}:${options[0].model}`
            : "";
      let chosen = defaultKey;
      const picker = options.length
        ? select(
            options.map((m) => [
              `${m.providerId}:${m.model}`,
              `${m.label || m.model} (${m.providerName || m.providerId})`,
            ]),
            chosen,
            (v) => {
              chosen = v;
            },
            { "aria-label": "Subagent model" },
          )
        : null;
      const card = el(
        "section",
        { class: "permission-card", "aria-label": "Subagent model requested" },
        el(
          "p",
          { class: "hint" },
          "Subagent: " + (request.title || "Delegated task"),
        ),
        el("h3", {}, "Choose model for subagent?"),
        el(
          "p",
          {},
          request.requestedProvider
            ? `The assistant asked to run this subagent with ${request.requestedModel} instead of your active model (${request.parentModel}).`
            : `The assistant requested ${request.requestedModel}, which is not available on your configured providers. Pick a model below or keep using ${request.parentModel}.`,
        ),
        picker
          ? field(
              "Smaller or alternate model",
              picker,
              "Only models you approve are ever used for subagents.",
            )
          : null,
      );
      const decide = async (decision) => {
        const controls = [...card.querySelectorAll("button, select")];
        controls.forEach((b) => (b.disabled = true));
        try {
          const r = await rpc(service(s), "resolveToolPermission", [
            s.sessionId,
            request.requestId,
            decision,
          ]);
          if (r?.error) throw new Error(r.error);
          if (decision.startsWith("select_always:") || decision === "allow_always")
            await loadProviders();
          await refreshSession(s.sessionId);
          renderTranscript();
          updateSendButton();
        } finally {
          controls.forEach((b) => (b.disabled = false));
        }
      };
      card.append(
        el(
          "div",
          { class: "permission-actions" },
          picker
            ? button(
                "Use once",
                () => decide(`select_once:${chosen}`),
                "quiet",
              )
            : null,
          picker
            ? button(
                "Always use for subagents",
                () => decide(`select_always:${chosen}`),
                "primary",
              )
            : null,
          button(
            `Keep ${request.parentModel}`,
            () => decide("use_parent_model"),
            picker ? "quiet" : "primary",
          ),
          button("Deny task", () => decide("deny"), "quiet"),
        ),
      );
      return card;
    }
    const edit = ["Write", "Edit"].includes(request.toolName) && !request.outsideWorkspace;
    const input = request.input || {};
    const card = el(
      "section",
      { class: "permission-card", "aria-label": "Permission requested" },
      request.subagent ? el("p", {class:"hint"}, "Subagent: " + request.subagent.title + " · Approval applies to this conversation") : null,
      request.aiReviewNote ? el("p", {class:"hint"}, "Smart Auto safety note: " + request.aiReviewNote) : null,
      el("h3", {}, request.outsideWorkspace ? "Allow access outside this workspace?" : edit ? "Allow file changes?" : "Allow this action?"),
      el(
        "p",
        {},
        edit
          ? (request.toolName === "Write" ? "Create or update " : "Edit ") +
              (input.file_path || "file")
          : input.file_path || input.path || input.description ||
              input.command ||
              [request.toolName, input.server, input.tool]
                .filter(Boolean)
                .join(" · "),
      ),
      el(
        "details",
        {},
        el("summary", {}, edit ? "Review change" : "Review action"),
        el(
          "pre",
          {},
          request.toolName === "Write"
            ? input.content || "(empty file)"
            : JSON.stringify(input, null, 2),
        ),
      ),
      edit
        ? el(
            "p",
            { class: "hint" },
            "Allow file edits applies to this conversation. Shell commands will still ask.",
          )
        : null,
    );
    const decide = async (decision) => {
      const buttons = [...card.querySelectorAll("button")];
      buttons.forEach((b) => (b.disabled = true));
      try {
        const r = await rpc(service(s), "resolveToolPermission", [
          s.sessionId,
          request.requestId,
          decision,
        ]);
        if (r?.error) throw new Error(r.error);
        await refreshSession(s.sessionId);
        renderTranscript();
        updateSendButton();
        const mode = document.querySelector(
          'select[aria-label="Tool permission mode"]',
        );
        if (mode) mode.value = session()?.permissionMode || state.permission;
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    };
    card.append(
      el(
        "div",
        { class: "permission-actions" },
        button(
          "Allow once",
          () => decide("allow_once"),
          edit ? "quiet" : "primary",
        ),
        edit
          ? button(
              "Allow file edits",
              () => decide("allow_file_edits"),
              "primary",
            )
          : null,
        button("Deny", () => decide("deny"), "quiet"),
      ),
    );
    return card;
  }
  const DSH_DETAIL_FIELDS = [
    "title", "description", "objective", "task", "task_name", "name",
    "question", "questions", "prompt", "message", "command", "cmd",
    "queries", "query", "pattern", "url", "uri", "file_path", "path",
    "target", "action", "status",
  ];
  function extractLiveToolDetail(toolName, rawArgs) {
    if (!rawArgs) return "";
    let obj = typeof rawArgs === "object" ? rawArgs : null;
    if (!obj && typeof rawArgs === "string") {
      try {
        obj = JSON.parse(rawArgs);
      } catch {
        for (const f of ["file_path", "path", "command", "description", "query", "pattern", "url", "title"]) {
          const m = rawArgs.match(new RegExp(`"${f}"\\s*:\\s*"([^"\\\\]{1,140})`));
          if (m?.[1]) return m[1].trim();
        }
        return "";
      }
    }
    if (!obj || typeof obj !== "object") return "";
    if (["Read", "Write", "Edit", "ListDirectory"].includes(toolName)) {
      const p = obj.file_path || obj.path;
      if (typeof p === "string" && p.trim()) {
        const parts = p.trim().split(/[\\/]/).filter(Boolean);
        return parts.slice(-2).join("/") || p.trim();
      }
    }
    for (const k of DSH_DETAIL_FIELDS) {
      const v = obj[k];
      if (typeof v === "string" && v.trim()) {
        const clean = v.trim().replace(/\s+/g, " ");
        return clean.length > 120 ? clean.slice(0, 117) + "…" : clean;
      }
      if (Array.isArray(v) && v.length) {
        const first = v[0];
        if (typeof first === "string" && first.trim()) return first.trim().slice(0, 120);
        if (first && typeof first.question === "string") return first.question.trim().slice(0, 120);
      }
    }
    return "";
  }
  function classifyDshToolCategory(toolName, active) {
    const n = String(toolName || "");
    if (n === "Bash" || n.startsWith("Terminal") || n.startsWith("Job"))
      return active ? "Running commands" : "Ran commands";
    if (n === "Edit" || n === "ApplyPatch")
      return active ? "Editing files" : "Edited files";
    if (n === "Write")
      return active ? "Writing files" : "Wrote files";
    if (["Task", "SubagentFork", "Workflow", "Ralph"].includes(n))
      return active ? "Coordinating subagents" : "Coordinated subagents";
    if (["TodoWrite", "ExitPlanMode", "CreateGoal", "UpdateGoal"].includes(n))
      return active ? "Updating the plan" : "Updated the plan";
    if (n === "AskUserQuestion")
      return active ? "Waiting for your action" : "Asked a question";
    if (n === "WebSearch")
      return active ? "Searching the web" : "Searched the web";
    if (n === "WebFetch")
      return active ? "Visiting web pages" : "Visited web pages";
    if (n === "RunCode")
      return active ? "Running code" : "Ran code";
    if (["Grep", "Glob", "Lsp", "SessionSearch"].includes(n) || n.includes("Inspect"))
      return active ? "Searching code" : "Searched code";
    if (n === "Read" || n === "ListDirectory")
      return active ? "Reading files" : "Read files";
    return active ? "Calling tools" : "Completed actions";
  }
  function summarizeProcessGroupActivity(steps, active, turnAct) {
    if (active && turnAct?.toolName) {
      const cat = classifyDshToolCategory(turnAct.toolName, true);
      const det = turnAct.detail || "";
      return { label: cat, detail: det };
    }
    const pendingStep = active ? [...steps].reverse().find((s) => s.call && !s.result) : null;
    if (pendingStep?.call) {
      return {
        label: classifyDshToolCategory(pendingStep.call.name, true),
        detail: extractLiveToolDetail(pendingStep.call.name, pendingStep.call.input),
      };
    }
    const counts = new Map();
    for (const st of steps) {
      if (!st.call?.name) continue;
      const cat = classifyDshToolCategory(st.call.name, active);
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    if (!counts.size) return { label: active ? "Working with tools" : "Tool activity", detail: "" };
    const topCats = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k);
    const lastStep = steps[steps.length - 1];
    const lastDetail = lastStep?.call ? extractLiveToolDetail(lastStep.call.name, lastStep.call.input) : "";
    return { label: topCats.join(" · "), detail: active ? lastDetail : "" };
  }
  function formatTurnElapsed(startedAtMs) {
    const secs = Math.max(0, Math.floor((Date.now() - (startedAtMs || Date.now())) / 1000));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${mins}:${String(rem).padStart(2, "0")}`;
  }
  let liveTurnClockTimer = null;

  function toolActivity(group, active, opened) {
    const curSess = session();
    const turnAct = curSess ? state.turnActivities.get(curSess.sessionId) : null;
    const failed = group.steps.filter((s) => s.result?.is_error).length;
    const fileOnly = group.steps.every((s) =>
      ["Read", "ListDirectory", "Grep", "Glob", "Lsp"].includes(s.call?.name),
    );
    const summaryInfo = summarizeProcessGroupActivity(group.steps, active, turnAct);
    const node = group.node;
    node.className = "activity-group" + (failed ? " has-failures" : "") + (active ? " is-live" : "");
    node.dataset.disclosure = group.key;
    const hasPendingStep = group.steps.some((s) => s.call && !s.result);
    const autoOpenActive = active && hasPendingStep && !state.closedActivityGroups.has(group.key);
    node.open = opened.has(group.key) || autoOpenActive;
    node.addEventListener("toggle", () => {
      if (active && !node.open) state.closedActivityGroups.add(group.key);
      else if (node.open) state.closedActivityGroups.delete(group.key);
    });
    node.append(
      el(
        "summary",
        {},
        icon(fileOnly ? "folder" : "tools", 14),
        el("span", { class: "activity-label" + (active ? " dsh-live-shimmer" : "") }, summaryInfo.label),
        summaryInfo.detail
          ? el("span", { class: "activity-live-detail", title: summaryInfo.detail }, "· " + summaryInfo.detail)
          : null,
        el(
          "span",
          { class: "activity-count" },
          `${group.steps.length} action${group.steps.length === 1 ? "" : "s"}`,
        ),
        failed
          ? el("span", { class: "activity-failed" }, `${failed} failed`)
          : null,
        active
          ? el("span", {
              class: "activity-running",
              "aria-label": "In progress",
            })
          : null,
        el("span", { class: "activity-chevron", "aria-hidden": "true" }, "›"),
      ),
    );
    const rows = el("div", { class: "activity-steps" });
    for (const step of group.steps) {
      const call = step.call,
        result = step.result;
      const bad = !!result?.is_error;
      const input = call?.input || {};
      const path = input.file_path || input.path || sPath();
      const basename = String(path).split(/[\\/]/).filter(Boolean).pop() || ".";
      let title = call?.name || (bad ? "Tool action failed" : "Tool result");
      if (call?.name === "Read") title = "Read " + basename;
      else if (call?.name === "ListDirectory")
        title =
          "List " +
          (path === "."
            ? sPath().split(/[\\/]/).filter(Boolean).pop() || "folder"
            : basename);
      else if (call?.name === "Grep")
        title = "Search " + (input.query || "workspace");
      else if (call?.name === "Glob")
        title = "Find files " + (input.pattern || "");
      else if (call?.name === "ApplyPatch")
        title = "Apply patch";
      else if (call?.name === "Lsp")
        title = `LSP ${input.operation || "query"} · ${basename}`;
      else if (call?.name === "TodoWrite")
        title = `Update task checklist (${(input.todos || []).length})`;
      else if (call?.name === "ExitPlanMode")
        title = "Submit plan for review";
      else if (call?.name === "AskUserQuestion")
        title = "Ask user question";
      else if (call?.name === "Present")
        title = `Deliver ${(input.files || []).length} file(s)`;
      else if (call?.name === "CreateWorktree")
        title = `Create worktree ${input.name || ""}`;
      else if (call?.name === "WorkingDirectory")
        title = input.action === "set" ? `Change directory → ${input.path || ""}` : "Check working directory";
      else if (call?.name === "SessionSearch")
        title = `Search past sessions · ${input.query || ""}`;
      else if (call?.name === "Ralph")
        title = `Ralph fresh-agent loop (${input.max_rounds || 5} rounds max)`;
      else if (call?.name === "Workflow")
        title = `Workflow · ${input.name || "pipeline"}`;
      else if (call?.name?.startsWith("Terminal"))
        title = `${call.name} ${input.terminal_id || input.name || ""}`.trim();
      else if (call?.name?.startsWith("Job"))
        title = `${call.name} ${input.job_id || ""}`.trim();
      else if (call?.name === "Bash")
        title = input.description || (input.run_in_background ? "Run background command" : "Run command");
      else if (["Write", "Edit"].includes(call?.name))
        title = call.name + " " + basename;
      else if (call?.name === "McpCall")
        title =
          [input.server, input.tool].filter(Boolean).join(" · ") ||
          "Connected tool";
      const awaiting = state.approvals
        .get(session()?.sessionId)
        ?.some((r) => r.toolCallId === step.id);
      const status = result
        ? bad
          ? "Failed"
          : "Completed"
        : awaiting
          ? "Awaiting approval"
          : active
            ? "Running…"
            : "No result recorded";
      const key = group.key + "/" + step.id;
      const row = el(
        "details",
        {
          class: "tool-card tool-step" + (bad ? " failed" : ""),
          "data-disclosure": key,
          open: opened.has(key),
        },
        el(
          "summary",
          {},
          icon(bad ? "close" : result ? "check" : "tools", 12),
          el("span", { class: "tool-step-title", title }, title),
          el("small", { class: "tool-step-status" }, status),
        ),
      );
      if (active && !result && call?.name === "Bash" && turnAct?.bashTail && (!turnAct.toolId || turnAct.toolId === step.id)) {
        row.append(
          el("div", { class: "dsh-bash-live-tail" }, "▸ " + turnAct.bashTail),
        );
      }
      if (call)
        row.append(
          el(
            "div",
            { class: "tool-step-body" },
            el("small", {}, "Input"),
            el("pre", {}, JSON.stringify(input, null, 2)),
          ),
        );
      if (result)
        row.append(
          el(
            "div",
            { class: "tool-step-body" },
            el("small", {}, bad ? "Error" : "Result"),
            toolResultView(result.content),
          ),
        );
      rows.append(row);
    }
    node.append(rows);
    function sPath() {
      return session()?.cwd || currentFolder() || ".";
    }
  }
  const retryDeadlines = new Map();
  let retryCountdownTimer = null;

  function parseCleanProviderFailure(rawText, explicitCode = null, explicitStatus = null) {
    const raw = String(rawText || "").trim().replace(/^Provider (?:error|turn failed):\s*/i, "");
    const statusMatch = raw.match(/\bHTTP\s+(\d{3})\b/i);
    let status = explicitStatus || (statusMatch ? Number(statusMatch[1]) : null);
    let upstream = null;
    let extracted = null;

    const braceIdx = raw.indexOf("{");
    if (braceIdx >= 0) {
      const jsonPart = raw.slice(braceIdx);
      try {
        const endIdx = jsonPart.lastIndexOf("}");
        const parsed = JSON.parse(endIdx > 0 ? jsonPart.slice(0, endIdx + 1) : jsonPart);
        const errObj = parsed?.error || parsed;
        if (!status && typeof errObj?.code === "number") status = errObj.code;
        if (errObj?.metadata?.provider_name) upstream = String(errObj.metadata.provider_name).trim();
        if (typeof errObj?.metadata?.raw === "string") {
          try {
            const inner = JSON.parse(errObj.metadata.raw);
            const innerMsg = inner?.error?.message || inner?.message;
            if (innerMsg) extracted = String(innerMsg).trim();
          } catch {
            if (!errObj.metadata.raw.trim().startsWith("{")) extracted = errObj.metadata.raw.trim();
          }
        }
        if (!extracted && errObj?.message && errObj.message !== "Provider returned error") {
          extracted = String(errObj.message).trim();
        }
      } catch {
        const provMatch = jsonPart.match(/"provider_name"\s*:\s*"([^"]+)"/);
        if (provMatch) upstream = provMatch[1].trim();
        const escapedMsg = jsonPart.match(/\\"message\\":\s*\\"([^\\"]+)\\"/);
        const plainMsg = jsonPart.match(/"message"\s*:\s*"([^"]+)"/);
        if (escapedMsg) extracted = escapedMsg[1].trim();
        else if (plainMsg && plainMsg[1] !== "Provider returned error") extracted = plainMsg[1].trim();
      }
    }

    const headerPrefix = braceIdx > 0 ? raw.slice(0, braceIdx).replace(/:\s*$/, "").trim() : "";
    const outerProviderMatch = headerPrefix.match(/^([A-Za-z0-9_.-]+)\s+returned\s+HTTP/i);
    const outerProvider = outerProviderMatch ? outerProviderMatch[1] : "";
    const lower = `${raw} ${extracted || ""}`.toLowerCase();

    const code =
      explicitCode ||
      (status === 402 || /insufficient[\s_-]*(quota|balance|credits)|out of credits/.test(lower)
        ? "QUOTA"
        : status === 401 || status === 403 || /invalid api key|unauthorized/.test(lower)
          ? "AUTH"
          : status === 429 || /rate[\s_-]*limit|too many requests/.test(lower)
            ? "RATE_LIMIT"
            : [500, 502, 503, 504, 520, 522, 524, 529].includes(status) ||
                /high demand|overloaded|unavailable|server_error/.test(lower)
              ? "SERVER"
              : status === 408 || /timed out|timeout/.test(lower)
                ? "TIMEOUT"
                : /unreachable|connection reset|connection refused/.test(lower)
                  ? "TRANSPORT"
                  : "ERROR");

    const title =
      code === "AUTH"
        ? "API key or authentication rejected"
        : code === "QUOTA"
          ? "Request quota exhausted"
          : code === "RATE_LIMIT"
            ? "Rate limit exceeded"
            : code === "SERVER"
              ? "Upstream model temporarily unavailable"
              : "Model request failed";

    let message = extracted || headerPrefix || raw;
    if (extracted && (upstream || outerProvider)) {
      const via =
        upstream && outerProvider && upstream.toLowerCase() !== outerProvider.toLowerCase()
          ? `${upstream} (via ${outerProvider}${status ? `, HTTP ${status}` : ""})`
          : `${upstream || outerProvider}${status ? ` (HTTP ${status})` : ""}`;
      if (!extracted.includes(upstream || outerProvider)) {
        message = `${via}: ${extracted}`;
      }
    }
    return { code, title, message };
  }

  function renderTurnErrorNode(failureInfo, s, retryUserMsg) {
    const { code, title, message } = failureInfo;
    return el(
      "div",
      { class: "dsh-turn-error-row", role: "status" },
      el("span", { class: "dsh-turn-error-dot", "aria-hidden": "true" }),
      el(
        "div",
        { class: "dsh-turn-error-copy" },
        el("span", { class: "dsh-turn-error-title" }, title),
        el("span", { class: "dsh-turn-error-message" }, message),
      ),
      el(
        "div",
        { class: "dsh-turn-error-actions" },
        code ? el("code", { class: "dsh-turn-error-code" }, code) : null,
        retryUserMsg && !running(s)
          ? button("Retry", () => retryTurnInPlace(s), "quiet")
          : null,
      ),
    );
  }

  function renderModelRetryNode(chain, isSessionRunning, opened) {
    const current = chain.attempts[chain.attempts.length - 1];
    const active = isSessionRunning && current.retryState === "scheduled";
    const key = "retry-" + chain.retryId;
    const attemptKey = `${chain.retryId}:${current.retry}`;
    if (!retryDeadlines.has(attemptKey)) {
      retryDeadlines.set(attemptKey, Date.now() + (Number(current.delayMs) || 1000));
    }
    const deadline = retryDeadlines.get(attemptKey);
    const scheduledSecs = Math.max(1, Math.ceil((Number(current.delayMs) || 1000) / 1000));
    const remSecs = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
    const secs = active ? remSecs : scheduledSecs;
    const maxLabel = current.mode === "always" ? "∞" : String(current.maxRetries ?? 10);
    const stateLabel = active
      ? "Waiting to retry model request"
      : current.retryState === "cancelled"
        ? "Model request retry cancelled"
        : "Retried model request";
    const summaryText =
      current.retryState === "cancelled"
        ? `${stateLabel} (${current.retry}/${maxLabel})`
        : `${stateLabel} (${current.retry}/${maxLabel}) · ${secs}s`;

    const failMsg = current.failure?.message || "Transient provider failure";
    return el(
      "details",
      {
        class: "dsh-retry-row",
        "data-disclosure": key,
        ...(active ? { "data-active": "true" } : {}),
        open: opened.has(key),
      },
      el(
        "summary",
        {},
        el("span", { class: "cordis-phase-dot " + (active ? "loading" : "active") }),
        el("span", { role: "status", "data-retry-countdown": active ? "true" : "false" }, summaryText),
      ),
      el(
        "div",
        { class: "dsh-retry-details" },
        el(
          "div",
          {},
          el("span", { class: "dsh-retry-detail-label" }, "Retry delay:"),
          `${Math.round(Number(current.delayMs) || 0)}ms`,
        ),
        el(
          "div",
          {},
          el("span", { class: "dsh-retry-detail-label" }, "Failure reason:"),
          failMsg,
        ),
      ),
    );
  }

  function renderTranscript() {
    const target = document.getElementById("conversation");
    const s = session();
    if (!target || !s) return;
    const nearBottom =
      target.scrollHeight - target.scrollTop - target.clientHeight < 90;
    const oldScroll = target.scrollTop;
    const messages =
      s._kind === "code"
        ? state.transcripts.get(s.sessionId) || []
        : s.bufferedMessages || [];
    const seen = new Set();
    const result = [];
    const opened = new Set(
      [...target.querySelectorAll("details[open][data-disclosure]")].map(
        (n) => n.dataset.disclosure,
      ),
    );
    const groups = [];
    const turnAnchors = [];
    const deliverablesByAssistant = new Map();
    const collabData = state.collab.get(s.sessionId);
    for (const d of collabData?.deliverables || []) {
      if (d.assistantUuid) deliverablesByAssistant.set(d.assistantUuid, d);
    }
    let group = null,
      turnKey = "initial",
      lastUserMessage = null;
    const retryChains = new Map();
    for (const m of messages) {
      if (m.type === "llm_retry" && m.retryId) {
        let ch = retryChains.get(m.retryId);
        if (!ch) {
          ch = { retryId: m.retryId, attempts: [], rendered: false };
          retryChains.set(m.retryId, ch);
        }
        ch.attempts.push({ ...m, retryState: m.retryState || "scheduled" });
      } else if (m.type === "llm_retry_started" && m.retryId) {
        const ch = retryChains.get(m.retryId);
        const att = ch?.attempts.find((a) => a.retry === m.retry);
        if (att) att.retryState = "started";
      } else if (m.type === "llm_retry_cancelled" && m.retryId) {
        const ch = retryChains.get(m.retryId);
        const att = ch?.attempts.find((a) => a.retry === m.retry);
        if (att) att.retryState = "cancelled";
      }
    }

    for (const [messageIndex, message] of messages.entries()) {
      if (message.type === "result" || message.type === "stream_event")
        continue;
      if (message.type === "llm_retry_started" || message.type === "llm_retry_cancelled")
        continue;
      if (message.type === "llm_retry" && message.retryId) {
        const chain = retryChains.get(message.retryId);
        if (chain && !chain.rendered) {
          chain.rendered = true;
          group = null;
          result.push(renderModelRetryNode(chain, running(s), opened));
        }
        continue;
      }
      if (message.type === "turn_error") {
        group = null;
        const parsedErr = parseCleanProviderFailure(
          message.message || "",
          message.code || null,
          message.status || null,
        );
        result.push(renderTurnErrorNode(parsedErr, s, lastUserMessage));
        continue;
      }
      if (message.type === "compaction_checkpoint") {
        result.push(el("details", { class: "compaction-banner" },
          el("summary", {}, icon("spark", 13), `Context checkpoint · Condensed ${message.shadowedMessages || "earlier"} messages`),
          plainBody(message.summary || ""),
        ));
        continue;
      }
      const id = message.uuid;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const blocks = textBlocks(message);
      const texts = blocks
        .filter((b) => b.type === "text" && !b.attachment)
        .map((b) => b.text || "")
        .join("\n");
      const savedThinking = blocks
        .filter((b) => b.type === "thinking")
        .map((b) => b.thinking || b.text || "")
        .join("\n");
      const role = message.type === "user" ? "user" : "assistant";
      const tools = blocks.filter(
        (b) => b.type === "tool_use" || b.type === "tool_result",
      );
      if ((texts || window.QuixiChat.transcriptAttachments(message).length) && role === "user") {
        group = null;
        turnKey = id || "message-" + messageIndex;
        if (id) lastUserMessage = message;
      }
      // Upgrade any legacy saved `"Provider error: ..."` / `"Provider turn failed: ..."` assistant
      // message into DeepSeek Harness's clean `TurnErrorItem` card instead of raw JSON prose!
      if (
        role === "assistant" &&
        !tools.length &&
        /^Provider (?:error|turn failed):/i.test(texts.trim())
      ) {
        group = null;
        const parsedLegacy = parseCleanProviderFailure(texts);
        result.push(renderTurnErrorNode(parsedLegacy, s, lastUserMessage));
        continue;
      }
      const attachedFiles=window.QuixiChat.transcriptAttachments(message);
      if (savedThinking && role === "assistant") {
        const thKey = "thinking-" + (id || messageIndex);
        result.push(el("details", { class: "thinking", "data-disclosure": thKey, open: opened.has(thKey) },
          el("summary", {}, "Thinking"),
          savedThinking,
        ));
      }
      if (texts || attachedFiles.length) {
        const maskedInfo = role === "user" ? maskSecretsForDisplay(texts) : { masked: texts, hadSecrets: false };
        let showingRaw = false;
        const bodyHost = el("div", { class: "message-body-host" }, plainBody(maskedInfo.masked));
        const revealBtn = maskedInfo.hadSecrets
          ? button("Reveal secret", () => {
              showingRaw = !showingRaw;
              revealBtn.textContent = showingRaw ? "Mask secret" : "Reveal secret";
              bodyHost.replaceChildren(plainBody(showingRaw ? texts : maskedInfo.masked));
            }, "quiet")
          : null;
        const anchorId = role === "user" ? `turn-anchor-${turnAnchors.length + 1}` : null;
        if (anchorId) {
          turnAnchors.push({ id: anchorId, index: turnAnchors.length + 1, label: (maskedInfo.masked || "Turn").split("\n")[0].slice(0, 42) });
        }
        const article = el(
          "article",
          { class: "message " + role, ...(anchorId ? { id: anchorId } : {}) },
          el(
            "div",
            { class: "role" },
            role === "user"
              ? "You"
              : message.message?.stop_reason === "user_stop"
                ? "QuixiDesk · Stopped"
                : message.message?.stop_reason === "max_rounds"
                  ? "QuixiDesk · Round cap reached"
                  : "QuixiDesk",
          ),
          bodyHost,
          attachedFiles.length ? el("div",{class:"transcript-attachments"},...attachedFiles.map(f=>el("div",{class:"chip"},f.preview?el("img",{src:f.preview,alt:f.name,class:"transcript-image"}):icon("file",14),f.name))) : null,
          el(
            "div",
            { class: "message-actions" },
            button(
              "Copy",
              async () => {
                await copy(texts);
                toast("Copied message.");
              },
              "quiet",
            ),
            role === "assistant" && texts ? button("Quote", () => quoteIntoComposer(texts), "quiet") : null,
            revealBtn,
            role === "assistant" ? capabilityUI.readAloudControl(texts) : null,
            role === "assistant" && id ? button("Branch", () => forkConversationBranch(s, id), "quiet") : null,
            role === "user" && id ? button("Edit",()=>editMessage(s,message),"quiet") : null,
            id ? button("Retry",()=>retryTurnInPlace(s, id),"quiet") : null,
          ),
        );
        result.push(article);
        if (role === "assistant" && id && deliverablesByAssistant.has(id)) {
          const card = deliverablesCard(deliverablesByAssistant.get(id), s);
          if (card) result.push(card);
        }
      }
      for (const [toolIndex, tool] of tools.entries()) {
        if (!group) {
          group = {
            key: "activity-" + turnKey,
            node: el("details"),
            steps: [],
            byId: new Map(),
          };
          groups.push(group);
          result.push(group.node);
        }
        const key =
          tool.id ||
          tool.tool_use_id ||
          `unlinked-${messageIndex}-${toolIndex}`;
        let step = group.byId.get(key);
        if (!step) {
          step = { id: key };
          group.byId.set(key, step);
          group.steps.push(step);
        }
        if (tool.type === "tool_use") step.call = tool;
        else step.result = tool;
      }
    }
    for (const activity of groups)
      toolActivity(activity, activity === group && running(s), opened);
    const stream = state.streams.get(s.sessionId);
    let turnAct = state.turnActivities.get(s.sessionId);
    if (running(s) && !turnAct) {
      turnAct = {
        startedAtMs: Date.now(),
        phase: "analyzing",
        step: 1,
        preparingTools: new Map(),
      };
      state.turnActivities.set(s.sessionId, turnAct);
    }
    if (running(s)) {
      if (stream?.thinking) {
        const firstLine = stream.thinking.trim().split("\n").find((l) => l.trim()) || "Reasoning…";
        result.push(
          el(
            "details",
            { class: "thinking is-streaming", open: true },
            el("summary", {},
              el("span", { class: "dsh-live-shimmer" }, "Analyzing the request"),
              el("span", { class: "thinking-preview" }, " · " + firstLine.slice(0, 96)),
            ),
            stream.thinking,
          ),
        );
      }
      if (stream?.text) {
        result.push(
          el(
            "article",
            { class: "message assistant is-streaming" },
            el("div", { class: "role" }, "QuixiDesk"),
            plainBody(stream.text),
          ),
        );
      }
      const prepEntries = turnAct?.preparingTools ? [...turnAct.preparingTools.values()] : [];
      let statusLabel = "Analyzing the request";
      let statusDetail = turnAct?.step > 1 ? `Step ${turnAct.step}` : "";
      if (prepEntries.length) {
        const latestPrep = prepEntries[prepEntries.length - 1];
        statusLabel = `Preparing ${latestPrep.name}`;
        const kb = latestPrep.bytes >= 1024 ? ` (${(latestPrep.bytes / 1024).toFixed(1)} KB)` : "";
        statusDetail = (latestPrep.detail || "") + kb;
      } else if (turnAct?.phase === "subagent_step" && turnAct.subagentTitle) {
        statusLabel = `Coordinating subagents · ${turnAct.subagentTitle}`;
        statusDetail = `Step ${turnAct.subagentStep || 1}` + (turnAct.detail ? ` · ${turnAct.detail}` : "");
      } else if (turnAct?.phase === "tool_running" && turnAct.toolName) {
        statusLabel = classifyDshToolCategory(turnAct.toolName, true);
        statusDetail = turnAct.detail || "";
      } else if (stream?.text) {
        statusLabel = "Writing response";
        statusDetail = turnAct?.step > 1 ? `Step ${turnAct.step}` : "";
      } else if (stream?.thinking) {
        statusLabel = "Analyzing the request";
        statusDetail = turnAct?.step > 1 ? `Step ${turnAct.step}` : "Reasoning";
      }
      result.push(
        el(
          "div",
          { class: "live-status dsh-running-turn-bar", role: "status", "data-live-turn-clock": "true" },
          el("span", { class: "pulse" }),
          el("div", { class: "dsh-running-turn-main grow" },
            el("div", { class: "dsh-running-turn-line" },
              el("strong", { class: "dsh-live-shimmer" }, statusLabel),
              statusDetail ? el("span", { class: "dsh-running-turn-detail" }, " · " + statusDetail) : null,
            ),
            turnAct?.bashTail
              ? el("div", { class: "dsh-bash-live-tail" }, "▸ " + turnAct.bashTail)
              : null,
          ),
          el("span", { class: "dsh-turn-elapsed", "data-elapsed-clock": "true" }, formatTurnElapsed(turnAct?.startedAtMs)),
        ),
      );
    }
    const children = state.subagents.get(s.sessionId) || [];
    if (children.length) {
      const panel = el("details", {class:"subagent-panel", "data-disclosure":"subagents", open:opened.has("subagents")},
        el("summary", {}, "Subagents · " + children.length + (children.some(c=>c.status==="running") ? " · Working" : children.some(c=>["failed", "interrupted"].includes(c.status)) ? " · Returned to agent" : children.some(c=>c.status==="cancelled") ? " · Stopped" : " · Complete")));
      for (const child of children) panel.append(el("div", {class:"subagent-row"},
        el("div", {class:"grow"}, el("strong", {}, child.title),
          el("p", {class:"hint"}, [["failed", "interrupted"].includes(child.status) ? "Returned to parent agent" : child.status, child.readOnly ? "Read-only" : "Workspace tools", child.model, `${child.toolCalls || 0} tool call${child.toolCalls === 1 ? "" : "s"}`].filter(Boolean).join(" · ")),
          null),
        button("View activity", async()=>{
          const task = await rpc(service(s), "getSubagent", [s.sessionId, child.agentId]);
          if (!task) throw new Error("Subagent activity is unavailable.");
          const body = el("div", {class:"subagent-history"}, el("p", {class:"hint"}, "Assignment and recorded activity"), plainBody(task.prompt || ""));
          if (task.error) body.append(el("p", {class:"hint"}, "Internal diagnostic (handled by the parent agent): " + task.error));
          for (const message of task.messages || []) {
            if (message.content) body.append(el("details", {}, el("summary", {}, message.role === "tool" ? (message.is_error ? "Tool failed" : "Tool result") : "Subagent response"), el("pre", {}, typeof message.content === "string" ? message.content : JSON.stringify(message.content))));
            for (const call of message.tool_calls || []) body.append(el("details", {}, el("summary", {}, call.function.name), el("pre", {}, call.function.arguments)));
          }
          dialog(task.title, body);
        }, "quiet")));
      result.push(panel);
    }
    for (const request of state.approvals.get(s.sessionId) || [])
      result.push(permissionCard(request, s));
    for (const cq of (collabData?.questions || []).filter(q => q.state === "continued")) {
      const card = el("section", { class: "permission-card ask-user-card continued", "aria-label": "Pending question" },
        el("p", { class: "hint" }, "Continued question · Send a late reply anytime"),
        el("h3", {}, "Pending question"),
        questionFormBody(cq.questions || [], async (answers) => {
          const r = await rpc(service(s), "answerUserQuestion", [s.sessionId, cq.callId, answers]);
          if (r?.error) throw new Error(r.error);
          await refreshSession(s.sessionId);
          renderTranscript();
          updateSendButton();
          toast("Sent answer to conversation.");
        }, null),
      );
      result.push(card);
    }
    for (const tailNode of window.QuixiSlots?.renderList("chat.turn-tail", cordisAppBridge) || []) {
      result.push(tailNode);
    }
    if (turnAnchors.length >= 2) {
      result.unshift(el("nav", { class: "turn-outline-rail", "aria-label": "Turn outline" },
        ...turnAnchors.map(t => button(`T${t.index}`, () => {
          document.getElementById(t.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, "quiet turn-jump", null)),
      ));
    }
    if (state.stopped.has(s.sessionId) && !running(s))
      result.push(
        el(
          "div",
          { class: "live-status", role: "status" },
          icon("stop", 14),
          "Response stopped.",
        ),
      );
    if (s.error)
      result.push(
        el(
          "div",
          { class: "notice error-text", role: "alert" },
          typeof s.error === "string" ? s.error : JSON.stringify(s.error),
        ),
      );
    if (!result.length)
      result.push(
        empty(
          "Ready when you are",
          "Send a prompt to start this conversation.",
        ),
      );
    target.replaceChildren(...result);
    clearInterval(retryCountdownTimer);
    retryCountdownTimer = null;
    if (running(s) && target.querySelector('[data-retry-countdown="true"]')) {
      retryCountdownTimer = setInterval(() => {
        if (!document.querySelector('[data-retry-countdown="true"]') || !running(session())) {
          clearInterval(retryCountdownTimer);
          retryCountdownTimer = null;
          return;
        }
        renderTranscript();
      }, 250);
    }
    clearInterval(liveTurnClockTimer);
    liveTurnClockTimer = null;
    if (running(s) && target.querySelector('[data-live-turn-clock="true"]')) {
      liveTurnClockTimer = setInterval(() => {
        const cur = session();
        const clockEl = document.querySelector('[data-elapsed-clock="true"]');
        if (!clockEl || !cur || !running(cur)) {
          clearInterval(liveTurnClockTimer);
          liveTurnClockTimer = null;
          return;
        }
        const act = state.turnActivities.get(cur.sessionId);
        clockEl.textContent = formatTurnElapsed(act?.startedAtMs);
      }, 1000);
    }
    refreshConversationFind(false);
    if (nearBottom) target.scrollTop = target.scrollHeight;
    else target.scrollTop = oldScroll;
  }
  function deleteSession(s) {
    confirmDialog(
      "Delete conversation?",
      `Permanently remove “${s.title || "Untitled task"}” and its stored recovery copy? This cannot be undone.`,
      async () => {
        const result = await rpc(service(s), "delete", [s.sessionId]);
        if (result?.error || result === false) throw Error(result?.error || "Conversation could not be deleted.");
        state.transcripts.delete(s.sessionId);
        state.drafts.delete(s.sessionId);
        state.attachmentDrafts.delete(s.sessionId);
        await loadSessions();
        if (state.id === s.sessionId) navigate("new");
        else renderPage();
        toast("Conversation deleted.");
      },
    );
  }
  function deleteProject(p) {
    confirmDialog("Delete project?",
      `Remove “${p.name}” and its project instructions? Conversations and files in its folders will be kept. This cannot be undone.`,
      async () => {
        const result = await rpc("CoworkSpaces", "deleteSpace", [p.id]);
        if (result?.error || result !== true) throw Error(result?.error || "Project could not be deleted.");
        if (state.project === p.id) state.project = null;
        await loadProjects();
        if (state.page === "project" && state.id === p.id) navigate("projects");
        else renderPage();
        toast("Project deleted. Conversations and files kept.");
      });
  }
  async function downloadSessionZip(s) {
    const res = await rpc(service(s), "exportSessionZip", [s.sessionId]);
    if (res?.error) {
      toast(res.error, true);
      return;
    }
    if (res?.base64) {
      const bin = atob(res.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename || `quixi-session-${s.sessionId}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast(`Downloaded ${a.download}.`);
    }
  }
  async function forkConversationBranch(s, uptoUuid = null) {
    const res = await rpc(service(s), "forkSessionBranch", [s.sessionId, uptoUuid || ""]);
    if (res?.error) {
      toast(res.error, true);
      return;
    }
    await loadSessions();
    if (res?.sessionId) {
      navigate("chat", res.sessionId);
      toast(`Branched into "${res.title || "new conversation"}".`);
    }
  }
  async function exportConversationDialog(s) {
    const exported = await rpc(service(s), "exportSessionMarkdown", [s.sessionId]);
    if (exported?.error) throw new Error(exported.error);
    const md = exported?.markdown || "";
    const d = dialog("Export conversation", [
      el("p", { class: "hint" }, "Portable Markdown transcript or complete .zip session bundle (`session.v1.jsonl` + `collaboration.json` + `session.md`)."),
      el("pre", { class: "code-preview" }, md),
      el("div", { class: "dialog-actions" },
        button("Download .zip bundle", () => downloadSessionZip(s), "quiet"),
        button("Copy Markdown", async () => {
          await copy(md);
          toast("Markdown copied to clipboard.");
        }, "primary"),
        button("Close", () => d.close(), "quiet"),
      ),
    ], { wide: true });
  }
  async function sessionMenu(s) {
    s = state.sessions.find((current) => current.sessionId === s.sessionId) || s;
    const d = dialog("Task actions", [
      el("p", {}, s.title),
      el(
        "div",
        { class: "field-stack" },
        ...(window.QuixiSlots?.renderList("session.menu.actions", {
          app: cordisAppBridge,
          sessionRecord: s,
          closeMenu: () => d.close(),
        }) || []),
        button("Export Markdown", async () => {
          d.close();
          await exportConversationDialog(s);
        }),
        button("Prompt diagnostics", async () => {
          try {
            const response = await fetch(`/api/quixi/prompt-context/${encodeURIComponent(s.sessionId)}`);
            const context = await response.json();
            if (!response.ok) throw Error(context.error || "Diagnostics unavailable");
            dialog("Prompt diagnostics", [
              el("p", {class:"hint"}, "Latest model request, including text-only fallback. Instruction text and tool arguments are not stored here."),
              el("pre", {class:"code-preview"}, JSON.stringify(context, null, 2)),
            ], {wide:true});
          } catch (error) { toast(error.message); }
        }),
        button("Generate title", async () => {
          d.close();
          const updated = await rpc(service(s), "refreshSessionTitle", [s.sessionId]);
          if (updated?.error) { toast(updated.error, true); return; }
          await loadSessions();
          render();
          if (updated?.title) toast(`Renamed to "${updated.title}".`);
        }),
        button("Rename", () => {
          d.close();
          formDialog(
            "Rename task",
            [
              {
                name: "title",
                label: "Task title",
                value: s.title,
                required: true,
              },
            ],
            async (values) => {
              await rpc(service(s), "updateSession", [
                s.sessionId,
                { title: values.title.trim() },
              ]);
              await loadSessions();
              render();
            },
          );
        }),
        button(s.isStarred ? "Unpin task" : "Pin task", async () => {
          await rpc(service(s), "updateSession", [
            s.sessionId,
            { isStarred: !s.isStarred },
          ]);
          await loadSessions();
          d.close();
        }),
        button(s.isArchived ? "Restore task" : "Archive task", async () => {
          await rpc(service(s), s.isArchived ? "unarchive" : "archive", [
            s.sessionId,
          ]);
          await loadSessions();
          d.close();
          if (state.id === s.sessionId) navigate("new");
          else renderPage();
        }),
        button(
          "Delete task",
          () => {
            d.close();
            deleteSession(s);
          },
          "danger",
        ),
      ),
    ]);
  }
  function header(title, description, action) {
    return el(
      "div",
      { class: "page-header" },
      el("div", {}, el("h1", {}, title), el("p", {}, description)),
      action,
    );
  }
  function projectEditor(p) {
    formDialog(
      p ? "Edit project" : "New project",
      [
        { name: "name", label: "Project name", value: p?.name, required: true },
        { name: "description", label: "Description", value: p?.description },
        {
          name: "instructions",
          label: "Project instructions",
          value: p?.instructions,
          multiline: true,
          hint: "Included in the context of tasks started inside this project.",
        },
      ],
      async (values) => {
        if (!values.name.trim()) throw new Error("Enter a project name.");
        const saved = await rpc(
          "CoworkSpaces",
          p ? "updateSpace" : "createSpace",
          p ? [p.id, values] : [values],
        );
        if (saved?.error || !saved?.id) throw Error(saved?.error || "Project could not be saved.");
        await loadProjects();
        navigate("project", saved.id);
      },
    );
  }
  function projectDetail(p) { navigate("project", p.id); }
  function manageProjectFolders(p) {
    const folderError = el("p", { class: "form-error", role: "alert" });
    const addFolder = async (path) => {
      const check = await api("/api/quixi/workspace/inspect", { path });
      if (!check.exists) throw new Error("Choose an existing folder.");
      if (p.folders?.some((folder) => folder.path === check.path))
        throw new Error("This folder is already in the project.");
      const added = await rpc("CoworkSpaces", "addFolderToSpace", [p.id, check.path]);
      if (!added || added.error) throw new Error(added?.error || "The folder could not be added. Try again.");
      await loadProjects();
      d.close();
      manageProjectFolders(state.projects.find((x) => x.id === p.id));
    };
    const rows = el(
      "div",
      { class: "field-stack" },
      ...(p.folders || []).map((f) =>
        el(
          "div",
          { class: "list-row" },
          icon("folder"),
          el("span", { class: "path grow" }, f.path),
          button(
            "Remove",
            async () => {
              await rpc("CoworkSpaces", "removeFolderFromSpace", [
                p.id,
                f.path,
              ]);
              await loadProjects();
              d.close();
              manageProjectFolders(state.projects.find((x) => x.id === p.id));
            },
            "quiet",
          ),
        ),
      ),
    );
    const d = dialog(p.name, [
      el("p", {}, p.description),
      p.instructions
        ? el(
            "details",
            {},
            el("summary", {}, "Project instructions"),
            el("pre", {}, p.instructions),
          )
        : null,
      el("h3", {}, "Folders"),
      rows,
      el("div", { class: "form-actions" },
      button("Add folder", async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        folderError.textContent = "";
        try {
          const path = await rpc("LocalAgentModeSessions", "browseAndAddTrustedFolder", ["Add a project folder"]);
          if (path) await addFolder(path);
        } catch (error) { folderError.textContent = error.message; }
        finally { button.disabled = false; }
      }, "primary", "folder"),
      button("Enter path", () =>
        formDialog(
          "Add project folder",
          [{ name: "path", label: "Folder path", required: true,
            placeholder: "e.g. ~/Projects/my-project", hint: "Paste a full path or use ~ for your home folder." }],
          async (values) => addFolder(values.path),
          { submit: "Add folder" },
        ),
      "quiet")),
      folderError,
      el("hr"),
      el(
        "div",
        { class: "form-actions" },
        button(
          "Delete project",
          () => {
            d.close();
            confirmDialog(
              "Delete project?",
              `Remove “${p.name}”? Conversations and files remain on disk.`,
              async () => {
                const result=await rpc("CoworkSpaces", "deleteSpace", [p.id]);
                if(!result || result.error)throw new Error(result?.error || "Project could not be removed.");
                if (state.project === p.id) state.project = null;
                await loadProjects();
                renderPage();
              },
            );
          },
          "danger",
        ),
        button(
          "Start task",
          () => {
            state.project = p.id;
            state.folder = p.folders?.[0]?.path || "";
            d.close();
            navigate("new");
          },
          "primary",
        ),
      ),
    ]);
  }
  async function loadArtifacts() {
    try {
      state.artifacts = (await rpc("CoworkArtifacts", "getAllArtifacts")) || [];
      if (state.page === "artifacts") renderPage();
      else if (state.page === "chat" && state.artifacts.some((a) => a.createdBySessionId === state.id)) renderTranscript();
    } catch (e) {
      toast(e.message, true);
    }
  }
  function artifactThumbnail(artifact) {
    const preview = button(
      "",
      () => openArtifact(artifact.id),
      "artifact-thumbnail",
    );
    preview.setAttribute(
      "aria-label",
      "Preview " + (artifact.name || artifact.title || "artifact"),
    );
    if (artifact.html) {
      // Gallery tiles are inert and offline. Only the explicit preview runs scripts.
      const frame = el("iframe", {
        sandbox: "",
        referrerpolicy: "no-referrer",
        loading: "lazy",
        tabindex: -1,
        "aria-hidden": "true",
        title: "Artifact thumbnail",
      });
      frame.srcdoc =
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">` +
        artifact.html;
      preview.append(frame);
    } else preview.append(icon("artifacts", 36));
    return preview;
  }
  async function openArtifact(id) { return workspaceUI.openArtifact(id); }
  async function loadSchedules() {
    try {
      state.schedules =
        (await rpc("CoworkScheduledTasks", "getAllScheduledTasks")) || [];
      if (state.page === "schedules") renderPage();
    } catch (e) {
      toast(e.message, true);
    }
  }
  function schedulesPage(host) {
    host.replaceChildren(
      header(
        "Schedules",
        "Run repeatable work on a schedule.",
        button("New schedule", () => scheduleEditor(), "primary", "plus"),
      ),
      el(
        "div",
        { class: "notice" },
        "Schedules run while QuixiDesk is open, using this computer’s time zone. Missed times are skipped. Manual-mode tools still ask for approval. Edit and save older definitions to activate scheduling.",
      ),
    );
    const list = el("div", { class: "list" });
    for (const t of state.schedules.filter((t) => t.status !== "deleted"))
      list.append(
        el(
          "div",
          { class: "list-row" },
          icon("schedule"),
          el(
            "div",
            { class: "grow" },
            el("h3", {}, t.displayName || t.name),
            el("p", {}, window.QuixiSchedules.describe(t)),
            el("small", { class: "schedule-detail" }, window.QuixiSchedules.nextRunLabel(t)),
            el("small", { class: "schedule-detail" }, window.QuixiSchedules.runStatus(t)),
            t.lastRunMessage ? el("small", { class: "schedule-detail" }, t.lastRunMessage) : null,
          ),
          t.lastSessionId ? button("View last run", async()=>{await loadSessions();navigate("chat",t.lastSessionId);},"quiet") : null,
          button("Run now", async () => {
            try {
              const r = await rpc("CoworkScheduledTasks", "runScheduledTask", [t.id]);
              if (r.error) throw new Error(r.error);
              await loadSessions(); navigate("chat", r.sessionId);
            } catch (e) { toast(e.message, true); }
          }),
          button("Edit", () => scheduleEditor(t), "quiet"),
          button(
            t.enabled ? "Pause" : "Enable",
            async () => {
              try {
                const result = await rpc("CoworkScheduledTasks", "updateScheduledTaskStatus", [
                  t.id,
                  t.enabled ? "disabled" : "enabled",
                ]);
                if (result === false || result?.error) throw new Error(result?.error || "Schedule could not be updated. Check that its settings can be saved.");
                await loadSchedules();
              } catch (e) { toast(e.message, true); }
            },
            "quiet",
          ),
          button(
            "Delete",
            () =>
              confirmDialog(
                "Delete schedule?",
                `Remove “${t.displayName || t.name}”?`,
                async () => {
                  await rpc("CoworkScheduledTasks", "deleteScheduledTask", [
                    t.id,
                  ]);
                  await loadSchedules();
                },
              ),
            "danger",
          ),
        ),
      );
    host.append(
      list.children.length
        ? list
        : empty(
            "Keep a useful prompt handy",
            "Save a prompt and schedule definition for later use.",
          ),
    );
  }
  function scheduleEditor(t) { return window.QuixiSchedules.createEditor(workflowContext, t); }
  // Server-originated requests stay outside the transcript until the user acts.
  let mcpInteractionTimer = null, mcpInteractionLoading = false;
  let mcpInteractionRows = [], mcpInteractionDialog = null;
  const mcpInteractionBusy = new Set();
  function safeMcpUrl(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error("The server supplied an invalid URL."); }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Only HTTP or HTTPS links without embedded credentials can be opened.");
    return url;
  }
  function interactionActive(item) { return item.status !== "completed" && Number(item.expiresAt || Infinity) > Date.now(); }
  async function pollMcpInteractions() {
    if (mcpInteractionLoading) return;
    mcpInteractionLoading = true;
    clearTimeout(mcpInteractionTimer);
    try {
      const result = await rpc("MCP", "pendingInteractions", [], "quixi.settings");
      if (result?.error) throw new Error(result.error);
      if (Array.isArray(result)) mcpInteractionRows = result;
      renderMcpInteractions();
      if (state.attachments.some(f => f.mcp?.subscribed)) await checkMcpResourceUpdates();
    } catch (error) {
      const notice = document.getElementById("mcp-interaction-status");
      if (notice) notice.textContent = "Could not refresh server requests. Retrying…";
    } finally {
      mcpInteractionLoading = false;
      mcpInteractionTimer = setTimeout(pollMcpInteractions, 1500);
    }
  }
  function renderMcpInteractions() {
    let tray = document.getElementById("mcp-interactions");
    const active = mcpInteractionRows.filter(interactionActive);
    const notices=mcpInteractionRows.filter(item=>interactionActive(item)||item.status==="completed");
    if (!tray && notices.length) {
      tray = el("aside", { id: "mcp-interactions", class: "mcp-interactions", "aria-label": "MCP server requests" }, el("p", {id:"mcp-interaction-status", role:"status", class:"hint"}));
      document.body.append(tray);
    }
    if (tray) {
      tray.querySelector("#mcp-interaction-status").textContent = "";
      const existing = new Map(Array.from(tray.querySelectorAll("[data-request]")).map(n => [n.dataset.request,n]));
      for (const request of notices) {
        let row = existing.get(request.id);
        if (!row) {
          row = el("section", { class: "mcp-interaction-notice", "data-request": request.id },
            el("strong", { class: "mcp-request-title" }), el("p", { class: "mcp-request-description" }),
            button("Review request", () => showMcpInteraction(request.id), "primary"));
          tray.append(row);
        }
        existing.delete(request.id);
        row.querySelector("strong").textContent = request.server;
        row.querySelector("button").hidden=request.status==="completed";
        row.querySelector("p").textContent = request.status === "completed" ? "External step completed. Retry your original action when ready." : request.status === "waiting_external" ? "Waiting for the external step to finish." : "Needs your response to continue.";
      }
      for (const row of existing.values()) row.remove();
      if (!notices.length) { tray.remove(); tray = null; }
    }
    if (mcpInteractionDialog) {
      const current = active.find(item => item.id === mcpInteractionDialog.id);
      if (!current) { mcpInteractionDialog.ended = true; mcpInteractionDialog.modal.close(); }
      else mcpInteractionDialog.update(current);
    }
  }
  function interactionFields(schema = {}) {
    const fields = el("div", { class: "mcp-interaction-fields" });
    const controls = [];
    for (const [name, definition] of Object.entries(schema.properties || {})) {
      const required = (schema.required || []).includes(name);
      const label = definition.title || name;
      const choices = definition.enum?.map(value=>({value,label:String(value)})) || definition.oneOf?.map(option=>({value:option.const,label:option.title||String(option.const)}));
      const multiChoices = definition.items?.enum?.map(value=>({value,label:String(value)})) || definition.items?.anyOf?.map(option=>({value:option.const,label:option.title||String(option.const)}));
      let input, read;
      if (definition.type === "boolean") {
        input = el("input", { type: "checkbox", checked: definition.default === true });
        read = () => input.checked;
        fields.append(el("label", { class: "mcp-checkbox" }, input, label));
      } else if (definition.type === "array" && Array.isArray(multiChoices)) {
        const options = multiChoices.map(({value,label}) => ({value,label,control:el("input",{type:"checkbox",checked:definition.default?.includes(value)})}));
        input = el("fieldset", {}, el("legend", {}, label + (required ? " (required)" : "")), options.map(({label,control})=>el("label",{class:"mcp-checkbox"},control,label)));
        read = () => options.filter(option=>option.control.checked).map(option=>option.value);
        fields.append(input);
      } else if (Array.isArray(choices)) {
        const selected = choices.findIndex(option=>option.value===definition.default);
        input = select([["", "Choose…"], ...choices.map((option,index)=>[String(index),option.label])], selected>=0?String(selected):"", null, {required});
        read = () => input.value === "" ? undefined : choices[Number(input.value)].value;
        fields.append(field(label + (required?" (required)":""),input,definition.description));
      } else if (["number", "integer"].includes(definition.type)) {
        input = el("input", { type: "number", step: definition.type === "integer" ? "1" : "any", min: definition.minimum, max: definition.maximum, required, value: definition.default ?? "" });
        read = () => input.value === "" ? undefined : Number(input.value);
        fields.append(field(label + (required?" (required)":""),input,definition.description));
      } else if (definition.type === "string") {
        input = el("input", {type:"text",required,value:definition.default || "",minlength:definition.minLength,maxlength:definition.maxLength,autocomplete:"off"});
        read = () => input.value === "" && !required ? undefined : input.value;
        fields.append(field(label + (required?" (required)":""),input,definition.description));
      } else { throw new Error(`Unsupported form field “${name}”. Decline the request and contact the server owner.`); }
      controls.push({name,definition,input,read,required});
    }
    return {fields, read: () => {
      const values = Object.create(null);
      for (const {name,definition,input,read,required} of controls) {
        const value=read();
        if (input.checkValidity && !input.checkValidity()) throw new Error(`Check the value for ${definition.title||name}.`);
        if (required && (value===undefined || value==="" || (Array.isArray(value)&&!value.length))) throw new Error(`${definition.title||name} is required.`);
        if (typeof value==="number" && (!Number.isFinite(value)||(definition.type==="integer"&&!Number.isInteger(value)))) throw new Error(`${name} must be a valid ${definition.type}.`);
        if (value!==undefined) values[name]=value;
      }
      return values;
    }};
  }
  function showMcpInteraction(id) {
    const request = mcpInteractionRows.find(item => item.id === id && interactionActive(item));
    if (!request) { toast("This server request has ended."); return; }
    if (mcpInteractionDialog?.id === id) { mcpInteractionDialog.modal.focus(); return; }
    if (mcpInteractionDialog) { mcpInteractionDialog.modal.focus(); toast("Finish the open server request first."); return; }
    const error = el("p", {class:"error-text",role:"alert"});
    const status = el("p", {class:"hint",role:"status"});
    let form = null, offeredUrl = null;
    const body = [el("p",{class:"mcp-request-message"},request.message || "The server needs your response.")];
    try {
      if (request.mode === "url") {
        offeredUrl=safeMcpUrl(request.url);
        body.push(el("div",{class:"mcp-external-destination"},el("strong",{},offeredUrl.host),el("p",{class:"path"},offeredUrl.href)),el("p",{class:"hint"},"Opening this page lets this server continue an external interaction. Check the destination before proceeding."));
      } else { form=interactionFields(request.requestedSchema);body.push(form.fields); }
    } catch (problem) { error.textContent=problem.message; }
    const invalidRequest=!!error.textContent;
    const view={id,modal:null,ended:false,answered:false,update:current=>{
      const waiting=current.status==="waiting_external";
      status.textContent=waiting?"Waiting for the server to confirm the external step. You can dismiss this notice; doing so does not cancel the external action.":`Expires ${new Date(current.expiresAt).toLocaleTimeString()}`;
      accept.hidden=waiting;decline.hidden=waiting;cancel.textContent=waiting?"Dismiss request":"Cancel";
    }};
    async function respond(action) {
      if (mcpInteractionBusy.has(id)) return;
      const current=mcpInteractionRows.find(item=>item.id===id&&interactionActive(item));
      if (!current) { error.textContent="This request has ended. No response was sent.";return; }
      try {
        const content=action==="accept" && form?form.read():null;
        if (action==="accept" && !form && !offeredUrl) throw new Error("This request cannot be accepted.");
        mcpInteractionBusy.add(id);view.modal.querySelectorAll("button").forEach(b=>b.disabled=true);error.textContent="";
        const result=await rpc("MCP","respondInteraction",[id,action,content],"quixi.settings");
        if (result?.error || result?.ok!==true) throw new Error(result?.error || "The server did not accept this response.");
        view.answered=true;
        if (action==="accept"&&offeredUrl) {
          const accepted=safeMcpUrl(result.url);
          if (accepted.href!==offeredUrl.href) throw new Error("The server destination changed. Review a new request before opening it.");
          await openExternal(accepted.href);
        }
        view.modal.close();await pollMcpInteractions();
      } catch(problem) {error.textContent=problem.message;if(view.answered){accept.hidden=true;decline.hidden=true;}} finally {mcpInteractionBusy.delete(id);view.modal?.querySelectorAll("button").forEach(b=>b.disabled=false);accept.disabled=invalidRequest;}
    }
    const accept=button(request.mode==="url"?"Open external page":"Send response",()=>respond("accept"),"primary");
    accept.disabled=!!error.textContent;
    const decline=button("Decline",()=>respond("decline"),"quiet");
    const cancel=button("Cancel",()=>respond("cancel"),"quiet");
    body.push(status,error,el("div",{class:"dialog-actions"},cancel,decline,accept));
    const modal=dialog(`Request from ${request.server}`,body);
    modal.classList.add("mcp-interaction-dialog");view.modal=modal;mcpInteractionDialog=view;view.update(request);
    modal.addEventListener("cancel",event=>{if(mcpInteractionBusy.has(id))event.preventDefault();});
    modal.addEventListener("click",event=>{if(event.target===modal&&mcpInteractionBusy.has(id))event.stopImmediatePropagation();},true);
    modal.addEventListener("close",()=>{
      if(mcpInteractionDialog===view)mcpInteractionDialog=null;
      if(!view.ended&&!view.answered&&!mcpInteractionBusy.has(id)&&request.status!=="waiting_external")mcpRequest("respondInteraction",[id,"cancel",null]).then(result=>{if(result?.ok!==true)throw new Error("The server did not confirm cancellation.");return pollMcpInteractions();}).catch(error=>{toast(error.message,true);pollMcpInteractions();});
    });
  }
  async function mcpRequest(member,args=[]) {
    const result=await rpc("MCP",member,args,"quixi.settings");
    if(result?.error)throw new Error(typeof result.error==="string"?result.error:result.error.message);
    return result;
  }
  async function toggleMcpTool(server,tool,enabled) {
    const result=await mcpRequest("setToolEnabled",[server,tool,enabled]);
    if(result?.ok!==true)throw new Error("The tool setting could not be saved.");
    await loadTools({poll:true});
  }
  function mcpText(result,kind) {
    const parts=[];
    const blocks=kind==="prompt"?(result.messages||[]).map(message=>({role:message.role,...message.content})):result.contents||[];
    for(const block of blocks){if(typeof block.text==="string")parts.push(`${block.role?block.role+": ":""}${block.text}`);}
    if(!parts.length)throw new Error("This item has no text content to attach. Binary resources are not supported as text attachments.");
    const text=parts.join("\n\n");
    if(text.includes("\u0000")||new TextEncoder().encode(text).length>1000000)throw new Error("This item exceeds the 1 MB text attachment limit or contains binary data.");
    return text;
  }
  function attachMcpContext(item) {
    const key=draftKey();
    const attachment={id:crypto.randomUUID(),name:item.name,text:item.text,mcp:{server:item.server,uri:item.uri,cwd:item.cwd,subscribed:false,version:item.version||0,kind:item.kind}};
    state.attachments.push(attachment);saveDraft();renderChips();
    toast(`Added ${item.name} to ${key==="new"?"the new task":"this task"}. It is sent only when you send your message.`);
  }
  async function previewMcpContext(server,item,kind,args={},onAttach=()=>{},isCurrent=()=>true) {
    const cwd=currentFolder(), origin=draftKey();
    let uri=item.uri;
    if(kind==="template") {const expanded=await mcpRequest("expandResourceTemplate",[server,item.uriTemplate,args,cwd]);uri=expanded?.uri;if(!uri)throw new Error("The resource template did not produce a URI.");}
    const result=kind==="prompt"?await mcpRequest("getPrompt",[server,item.name,args,cwd]):await mcpRequest("readResource",[server,uri,cwd]);
    if(!isCurrent())return;
    if(draftKey()!==origin)throw new Error("The active conversation changed. Open the context picker again.");
    const text=mcpText(result,kind);
    const name=item.title||item.name||uri;
    const preview=dialog(name,[el("p",{class:"hint"},`${server}${uri?" · "+uri:" · Prompt"}`),el("pre",{class:"code-preview mcp-context-preview"},text),el("p",{class:"hint"},"Review this server's content before adding it. It will become context for your next message."),el("div",{class:"dialog-actions"},button("Add to message",()=>{if(!isCurrent())throw new Error("This context picker was closed. Open it again to add context.");if(draftKey()!==origin)throw new Error("The active conversation changed. Open this context again for the current conversation.");attachMcpContext({name:`${server}: ${name}`,server,uri,cwd,text:`Source: ${server}${uri?" ("+uri+")":""}\n\n${text}`,kind:kind==="prompt"?"prompt":"resource"});preview.close();onAttach();},"primary"))],{wide:true});
  }
  async function mcpContextPicker(initialServer=null) {
    const list=await rpc("LocalAgentModeSessions","getLocalMcpServers");
    if(!Array.isArray(list))throw new Error("MCP servers could not be loaded.");
    const servers=list.filter(s=>!s.builtin);
    const options=[["","Choose a server"],...servers.map(s=>[s.name,s.name])];
    const selector=select(options,initialServer||"",()=>load(),{"aria-label":"MCP context server"});
    const search=el("input",{type:"search",placeholder:"Search resources and prompts","aria-label":"Search MCP context"});
    const status=el("p",{class:"hint",role:"status"}),error=el("p",{class:"error-text",role:"alert"}),results=el("div",{class:"mcp-context-results"});
    const refresh=button("Refresh",()=>load(),"quiet");
    let catalog=null,generation=0,closed=false,contextLimit=50;
    function render(){
      results.replaceChildren();if(!catalog)return;
      const query=search.value.trim().toLowerCase();
      for(const [label,kind,items] of [["Resources","resource",catalog.resources],["Resource templates","template",catalog.resourceTemplates],["Prompts","prompt",catalog.prompts]]){
        const matches=(items||[]).filter(item=>`${item.name||""} ${item.title||""} ${item.description||""} ${item.uri||item.uriTemplate||""}`.toLowerCase().includes(query));
        if(!matches.length)continue;
        results.append(el("h3",{},label));
        for(const item of matches.slice(0,contextLimit)){
          const title=item.title||item.name||item.uri||item.uriTemplate, server=selector.value;
          results.append(el("article",{class:"mcp-context-item"},el("div",{class:"grow"},el("strong",{},title),item.description?el("p",{class:"muted"},item.description):null),button("Preview",async()=>{
            const fields=kind==="prompt"?(item.arguments||[]).map(arg=>({name:arg.name,label:arg.title||arg.name,required:arg.required,hint:arg.description})):kind==="template"?Array.from(new Set(Array.from(item.uriTemplate.matchAll(/\{([^}]+)\}/g)).flatMap(match=>match[1].replace(/^[+#./;?&]/,"").split(",").map(v=>v.replace(/[:*].*$/,""))))).map(name=>({name,label:name,required:true})):[];
            if(fields.length)formDialog(title,fields,args=>previewMcpContext(server,item,kind,args,()=>modal.close(),()=>!closed),{submit:"Preview"});
            else await previewMcpContext(server,item,kind,{},()=>modal.close(),()=>!closed);
          },"quiet")));
        }
        if(matches.length>contextLimit)results.append(button(`Show more ${label.toLowerCase()} (${matches.length-contextLimit} remaining)`,()=>{contextLimit+=50;render();},"quiet"));
      }
      if(!results.childElementCount)results.append(el("p",{class:"muted"},query?"No context matches this search.":"This server has no resources, templates, or prompts."));
    }
    async function load(){
      const mine=++generation;catalog=null;contextLimit=50;results.replaceChildren();error.textContent="";
      if(!selector.value){status.textContent=servers.length?"Choose a server to browse its context.":"Configure an MCP server in Tools & skills to add external context.";return;}
      status.textContent="Loading resources and prompts…";refresh.disabled=true;
      try {const result=await mcpRequest("browseResources",[selector.value,currentFolder()]);if(mine!==generation||closed)return;catalog=result;status.textContent="Choose an item to preview before adding it to your message.";render();}
      catch(problem){if(mine===generation&&!closed){error.textContent=problem.message;status.textContent="Context is unavailable. Fix the connection and retry.";}}
      finally{if(mine===generation)refresh.disabled=false;}
    }
    search.addEventListener("input",()=>{contextLimit=50;render();});
    const modal=dialog("Add MCP context",[field("Server",selector),el("div",{class:"mcp-context-toolbar"},search,refresh),status,error,results],{wide:true});
    modal.addEventListener("close",()=>{closed=true;generation++;});
    await load();
  }
  async function checkMcpResourceUpdates(){
    const updates=await mcpRequest("resourceUpdates");if(!Array.isArray(updates))return;
    let changed=false;
    for(const file of state.attachments){if(!file.mcp?.subscribed)continue;const update=updates.find(u=>u.server===file.mcp.server&&u.uri===file.mcp.uri&&(!u.cwd||u.cwd===file.mcp.cwd));
      if(update&&Number(update.version||update.updatedAt||0)>Number(file.mcp.version||0)){file.mcp.availableVersion=Number(update.version||update.updatedAt);file.mcp.stale=true;changed=true;}}
    if(changed){renderChips();saveDraft();}
  }
  async function followMcpResource(file,enabled){
    const result=await mcpRequest("subscribeResource",[file.mcp.server,file.mcp.uri,file.mcp.cwd,enabled]);
    if(result?.ok!==true)throw new Error("Resource subscription was not accepted.");file.mcp.subscribed=enabled;saveDraft();renderChips();
  }
  async function refreshMcpAttachment(file){
    const version=file.mcp.availableVersion||file.mcp.version;
    const result=await mcpRequest("readResource",[file.mcp.server,file.mcp.uri,file.mcp.cwd]);
    const text=mcpText(result,"resource");
    const preview=dialog("Review updated context",[el("p",{class:"hint"},`${file.mcp.server} · ${file.mcp.uri}`),el("pre",{class:"code-preview mcp-context-preview"},text),el("div",{class:"dialog-actions"},button("Use this version",()=>{file.text=`Source: ${file.mcp.server} (${file.mcp.uri})\n\n${text}`;file.mcp.version=version;file.mcp.stale=(file.mcp.availableVersion||0)>version;saveDraft();renderChips();preview.close();},"primary"))],{wide:true});
  }
  async function mcpRootsEditor(name){
    const cwd=currentFolder();
    const catalog=await mcpRequest("browseResources",[name,cwd]);
    const paths=(catalog.roots||[]).map(root=>root.path||(()=>{try{return decodeURIComponent(new URL(root.uri).pathname);}catch{return "";}})()).filter(Boolean);
    const list=el("div",{class:"mcp-root-list"}),error=el("p",{class:"error-text",role:"alert"});
    const render=()=>list.replaceChildren(...paths.map((path,index)=>el("div",{class:"row"},el("span",{class:"path grow"},path),button("Remove",()=>{paths.splice(index,1);render();},"quiet"))));
    render();
    const modal=dialog(`Folders shared with ${name}`,[el("p",{class:"hint"},"These folders are advertised to this server as workspace roots. Changing roots does not grant permission to execute tools."),list,button("Add folder",async()=>{const path=await rpc("FileSystem","browseFolder",["Choose a folder for this MCP server"]);const value=typeof path==="string"?path:path?.path;if(value&&!paths.includes(value)){paths.push(value);render();}},"quiet"),error,el("div",{class:"dialog-actions"},button("Save folders",async()=>{try{const result=await mcpRequest("setRoots",[name,cwd,paths]);if(result?.ok!==true)throw new Error("Folders could not be updated.");modal.close();await loadTools({poll:true});}catch(problem){error.textContent=problem.message;}},"primary"))]);
  }
  let toolsData = { skills: [], servers: [], error: "" };
  let toolsPollTimer = null;
  let toolsLoadInFlight = null;
  let mcpCatalogDialog = null;
  const mcpBusy = new Set();
  const mcpAuth = new Map();
  const mcpAuthRequested = new Set();
  const mcpStatusLabels = {
    configured: "Not connected", starting: "Starting", initializing: "Initializing",
    discovering: "Discovering tools", ready: "Ready", refreshing: "Refreshing tools",
    failed: "Failed", disconnected: "Disconnected", disabled: "Disabled", needs_auth: "Sign-in required", authenticating: "Waiting for sign-in",
  };
  const mcpPending = (status) => ["starting", "initializing", "discovering", "refreshing"].includes(status);
  const mcpError = (server) => typeof server.error === "string" ? server.error : server.error?.message || "";
  function mcpBrowserAttempt(attempt, rawUrl) {
    let url;
    try { url = new URL(rawUrl); } catch { /* Invalid authorization metadata. */ }
    const allowed = url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
    return { attempt, rawUrl, url: allowed ? url.href : null, launch: "idle" };
  }
  async function openMcpSignIn(name, { automatic = false } = {}) {
    const auth = mcpAuth.get(name);
    if (!auth?.url || auth.launch === "opening") return;
    auth.launch = "opening";
    mcpAuthRequested.delete(name);
    if (!automatic) updateMcpConnections();
    let opened = false;
    try { await openExternal(auth.url); opened = true; }
    catch { /* The native bridge rejects if it cannot launch the browser. */ }
    if (mcpAuth.get(name) !== auth) return;
    auth.launch = opened ? "opened" : "failed";
    updateMcpConnections();
  }
  async function copyMcpSignIn(name) {
    const url = mcpAuth.get(name)?.url;
    if (!url) return;
    try { await copy(url); toast("Sign-in link copied."); }
    catch { toast("Could not copy the sign-in link. Try opening the sign-in page again.", true); }
  }
  async function loadTools({ poll = false } = {}) {
    if (toolsLoadInFlight) return toolsLoadInFlight;
    clearTimeout(toolsPollTimer);
    toolsLoadInFlight = (async () => {
      try {
        const [skills, servers] = await Promise.all([
          poll ? Promise.resolve(toolsData.skills) : rpc("LocalAgentModeSessions", "listLocalSkills"),
          rpc("LocalAgentModeSessions", "getLocalMcpServers"),
        ]);
        if (!Array.isArray(servers)) throw new Error("MCP connection status is unavailable. Retry or check your configuration.");
        toolsData = { skills: Array.isArray(skills) ? skills : [], servers, error: "" };
        if (state.page === "tools") {
          if (poll) updateMcpConnections();
          else renderPage();
        }
        mcpCatalogDialog?.update();
      } catch (e) {
        toolsData.error = e.message;
        if (state.page === "tools") updateMcpConnections();
        if (!poll) toast(e.message, true);
      } finally {
        toolsLoadInFlight = null;
        if (state.page === "tools") toolsPollTimer = setTimeout(() => loadTools({ poll: true }), 2000);
      }
    })();
    return toolsLoadInFlight;
  }
  async function mcpAction(name, action) {
    if (mcpBusy.has(name)) return;
    mcpBusy.add(name);
    updateMcpConnections();
    try {
      const result = await rpc("MCP", action, [name, currentFolder()], "quixi.settings");
      if (result?.error) throw new Error(typeof result.error === "string" ? result.error : result.error.message);
      if (action === "authenticate") {
        if (result?.status !== "authenticating" && typeof result?.url !== "string") throw new Error("The server did not start sign-in.");
        // Don't let a status read started before authenticate clear the new intent.
        if (toolsLoadInFlight) await toolsLoadInFlight;
        mcpAuthRequested.add(name);
        if (typeof result?.url === "string" && result.url) mcpAuth.set(name, mcpBrowserAttempt(result.authAttempt, result.url));
        await loadTools({ poll: true });
      } else {
        if (result?.ok !== true) throw new Error("The connection action was not accepted.");
        if (["cancelAuthentication", "forgetAuthentication"].includes(action)) { mcpAuth.delete(name); mcpAuthRequested.delete(name); }
        await loadTools({ poll: true });
      }
    } finally {
      mcpBusy.delete(name);
      updateMcpConnections();
    }
  }
  function mcpConnectionRow(server) {
    const row = el("article", { class: "mcp-connection", "data-server": server.name });
    const controls = el("div", { class: "mcp-controls" });
    for (const [action, label] of [["connect", "Connect"], ["reconnect", "Retry"], ["refresh", "Refresh tools"], ["disconnect", "Disconnect"], ["authenticate", "Sign in"], ["cancelAuthentication", "Cancel sign-in"]]) {
      const control = button(label, () => mcpAction(server.name, action), "quiet");
      control.dataset.mcpAction = action;
      control.setAttribute("aria-label", `${label} ${server.name}`);
      controls.append(control);
    }
    const forget = button("Forget sign-in", () => confirmDialog("Forget sign-in?", `Disconnect “${server.name}” and remove its saved sign-in credentials? You can sign in again later.`, () => mcpAction(server.name, "forgetAuthentication"), "Forget sign-in"), "quiet");
    forget.dataset.mcpAction = "forgetAuthentication";
    forget.setAttribute("aria-label", `Forget sign-in for ${server.name}`);
    controls.append(forget);
    const browser = button("Open sign-in page", () => openMcpSignIn(server.name), "quiet");
    browser.dataset.mcpAction = "openAuth";
    browser.setAttribute("aria-label", `Open sign-in page for ${server.name}`);
    controls.append(browser);
    const copyLink = button("Copy sign-in link", () => copyMcpSignIn(server.name), "quiet");
    copyLink.dataset.mcpAction = "copyAuth";
    copyLink.setAttribute("aria-label", `Copy sign-in link for ${server.name}`);
    controls.append(copyLink);
    const catalog = button("View tools", () => showMcpCatalog(server.name), "quiet");
    catalog.dataset.mcpAction = "catalog";
    catalog.setAttribute("aria-label", `View tools for ${server.name}`);
    controls.append(catalog);
    const context=button("Browse context",()=>mcpContextPicker(server.name),"quiet");context.dataset.mcpAction="context";context.setAttribute("aria-label",`Browse context for ${server.name}`);controls.append(context);
    const roots=button("Workspace folders",()=>mcpRootsEditor(server.name),"quiet");roots.dataset.mcpAction="roots";roots.setAttribute("aria-label",`Workspace folders for ${server.name}`);controls.append(roots);
    row.append(
      el("div", { class: "mcp-heading" }, icon("tools"), el("h3", { class: "grow" }, server.name), el("span", { class: "tag mcp-state", role: "status" })),
      el("p", { class: "muted mcp-catalog-count" }),
      el("p", { class: "hint mcp-last-success" }),
      el("p", { class: "hint mcp-retry-status", role: "status" }),
      el("p", { class: "hint mcp-auth-hint", role: "status" }),
      el("p", { class: "error-text mcp-error", role: "alert" }), controls,
      el("details", { class: "mcp-diagnostics" }, el("summary", {}, "Connection details"), el("pre", { class: "mcp-diagnostics-content" })),
    );
    return row;
  }
  function updateMcpConnections() {
    const list = document.getElementById("mcp-connections");
    if (!list) return;
    const error = document.getElementById("mcp-load-error");
    if (error) { error.textContent = toolsData.error; error.hidden = !toolsData.error; }
    const current = new Map(Array.from(list.children).map((row) => [row.dataset.server, row]));
    const present = new Set();
    const autoOpen = [];
    for (const server of toolsData.servers) {
      present.add(server.name);
      let row = current.get(server.name);
      if (!row) { row = mcpConnectionRow(server); list.append(row); }
      current.delete(server.name);
      const status = server.status || "configured";
      let auth = mcpAuth.get(server.name);
      if (status !== "authenticating") {
        mcpAuth.delete(server.name); mcpAuthRequested.delete(server.name);
        auth = undefined;
      } else {
        if (auth?.attempt && server.authAttempt && auth.attempt !== server.authAttempt) {
          mcpAuth.delete(server.name);
          auth = undefined;
        }
        const rawUrl = server.authorizationUrl;
        if (typeof rawUrl === "string" && rawUrl && auth?.rawUrl !== rawUrl) {
          auth = mcpBrowserAttempt(server.authAttempt, rawUrl);
          mcpAuth.set(server.name, auth);
        }
        if (auth && server.authAttempt) auth.attempt = server.authAttempt;
      }
      const willAutoOpen = auth?.url && auth.launch === "idle" && mcpAuthRequested.has(server.name);
      if (willAutoOpen) autoOpen.push(server.name);
      row.dataset.status = status;
      row.querySelector(".mcp-state").textContent = mcpStatusLabels[status] || "Unavailable";
      const count = Array.isArray(server.tools) ? server.tools.length : 0;
      const stale = server.catalogStale || (server.toolsEnumerated && !server.isConnected);
      row.querySelector(".mcp-catalog-count").textContent = server.toolsEnumerated
        ? `${count} ${count === 1 ? "tool" : "tools"}${stale ? " in last-known catalog · connection not verified" : " discovered"}`
        : (mcpPending(status) ? "Waiting for server initialization and tool discovery." : "Tool discovery has not completed.");
      const authHint = row.querySelector(".mcp-auth-hint");
      authHint.textContent = status !== "authenticating" ? ""
        : !auth ? (mcpAuthRequested.has(server.name) ? "Preparing secure sign-in… Your browser will open when the server is ready." : "Preparing secure sign-in…")
        : !auth.url ? "The sign-in link is invalid. Cancel sign-in and try again. Only HTTP and HTTPS links without embedded credentials are supported."
        : auth.launch === "failed" ? "Could not open the system browser. Try opening the sign-in page again or copy the link into your browser. QuixiDesk is still waiting for sign-in."
        : willAutoOpen || auth.launch === "opening" ? "Opening the sign-in page in your browser…"
        : auth.launch === "opened" ? "Complete sign-in in your browser. This connection will update automatically."
        : "Open the sign-in page or copy the link into your browser. This connection will update automatically.";
      authHint.hidden = !authHint.textContent;
      const last = row.querySelector(".mcp-last-success");
      const timestamp = server.lastSuccessAt;
      const date = timestamp ? new Date(timestamp) : null;
      last.textContent = date && !Number.isNaN(date.getTime()) ? "Last discovery: " + date.toLocaleString() : "";
      last.hidden = !last.textContent;
      const retry=row.querySelector(".mcp-retry-status");
      retry.textContent=server.circuitOpen?"Automatic retries paused after repeated failures. Reconnect when ready.":Number(server.nextRetryAt)>Date.now()?`Retrying in ${Math.max(1,Math.ceil((server.nextRetryAt-Date.now())/1000))}s · attempt ${Math.min(3,Number(server.retryAttempt||0)+1)}`:"";
      retry.hidden=!retry.textContent;
      const problem = row.querySelector(".mcp-error");
      const rawError=mcpError(server);
      problem.textContent = status==="needs_auth" && /(?:auth(?:orization)? required|HTTP 401)/i.test(rawError) ? "This server requires sign-in before its tools can be used." : rawError;
      problem.hidden = !problem.textContent;
      const diagnostics = row.querySelector(".mcp-diagnostics-content");
      diagnostics.textContent = [
        server.builtin ? "Built into QuixiDesk" : (server.transport ? `Transport: ${server.transport}` : ""),
        server.cwd ? `Workspace: ${server.cwd}` : "",
        server.serverInfo?.name ? `Server: ${server.serverInfo.name}${server.serverInfo.version ? " " + server.serverInfo.version : ""}` : "",
        server.error?.kind ? `Failure: ${server.error.kind}` : "",
        rawError ? `Error: ${rawError}` : "",
        server.generation != null ? `Catalog generation: ${server.generation}` : "",
        server.stderr ? `Recent server output:\n${server.stderr}` : "",
      ].filter(Boolean).join("\n");
      row.querySelector(".mcp-diagnostics").hidden = !diagnostics.textContent;
      for (const control of row.querySelectorAll("[data-mcp-action]")) {
        const action = control.dataset.mcpAction;
        if(action==="reconnect"){control.textContent=server.circuitOpen?"Reconnect":"Retry";control.setAttribute("aria-label",`${server.circuitOpen?"Reconnect":"Retry"} ${server.name}`);}
        control.hidden = server.builtin && action !== "catalog" ? true
          : server.error?.kind === "configuration" && action !== "catalog" ? true
          : action === "context" ? status !== "ready"
          : action === "roots" ? status !== "ready"
          : action === "connect" ? server.circuitOpen || !["configured", "disconnected"].includes(status)
          : action === "reconnect" ? status !== "failed" && !server.circuitOpen
          : action === "authenticate" ? status !== "needs_auth"
          : action === "cancelAuthentication" ? status !== "authenticating"
          : (action === "openAuth" || action === "copyAuth") ? !auth?.url
          : action === "forgetAuthentication" ? !server.hasAuth
          : action === "refresh" ? status !== "ready"
          : action === "disconnect" ? !(server.isConnected || mcpPending(status))
          : false;
        control.disabled = mcpBusy.has(server.name) || (action === "catalog" && count === 0) || (action === "openAuth" && (willAutoOpen || auth?.launch === "opening"));
      }
    }
    for (const row of current.values()) row.remove();
    for (const name of mcpAuth.keys()) if (!present.has(name)) mcpAuth.delete(name);
    for (const name of mcpAuthRequested) if (!present.has(name)) mcpAuthRequested.delete(name);
    if (!toolsData.servers.length) list.append(el("p", { class: "muted", "data-server": "" }, "No MCP servers are configured."));
    capabilityUI?.enhanceConnections();
    for (const name of autoOpen) openMcpSignIn(name, { automatic: true });
  }
  function showMcpCatalog(name) {
    const search = el("input", { type: "search", placeholder: "Search tool names and descriptions", "aria-label": `Search tools for ${name}` });
    const status = el("p", { class: "hint", role: "status" });
    const results = el("div", { class: "mcp-tool-results" });
    let limit = 50, signature = "";
    const rememberedOpen = new Set();
    const render = () => {
      const server = toolsData.servers.find((server) => server.name === name);
      if (!server) { status.textContent = "This connection was removed."; results.replaceChildren(); return; }
      for(const node of results.querySelectorAll("details")){if(node.open)rememberedOpen.add(node.dataset.tool);else rememberedOpen.delete(node.dataset.tool);}
      const open = rememberedOpen;
      const query = search.value.trim().toLowerCase();
      const tools = (server.tools || []).filter((tool) => `${tool.name} ${tool.description || ""}`.toLowerCase().includes(query));
      status.textContent = `${mcpStatusLabels[server.status] || "Not connected"} · ${tools.length} matching ${tools.length === 1 ? "tool" : "tools"}${server.catalogStale || !server.isConnected ? " · Last-known catalog; execution may be unavailable" : ""}`;
      results.replaceChildren();
      for (const tool of tools.slice(0, limit)) {
        results.append(el("details", { class: "mcp-tool", "data-tool": tool.name, open: open.has(tool.name) },
          el("summary", {}, tool.name), tool.description ? el("p", {}, tool.description) : null,
          !server.builtin ? el("div",{class:"mcp-tool-policy"},el("label",{class:"mcp-checkbox"},el("input",{type:"checkbox",checked:tool.enabled!==false,"aria-label":`Enable ${tool.name} on ${name}`,onChange:async event=>{const control=event.target;control.disabled=true;try{await toggleMcpTool(name,tool.name,control.checked);}catch(problem){control.checked=!control.checked;toast(problem.message,true);}finally{control.disabled=false;}}}),"Enabled"),el("span",{class:"hint"},tool.enabled===false?"Disabled · unavailable to the model":tool.modelVisible===false||(Array.isArray(tool._meta?.ui?.visibility)&&tool._meta.ui.visibility.every(value=>value!=="model"))?"App only · hidden from the model":"Available to the model")) : null,
          el("pre", { class: "mcp-schema" }, JSON.stringify(tool, null, 2))));
      }
      if (!tools.length) results.append(el("p", { class: "muted" }, "No tools match this search."));
      if (tools.length > limit) results.append(button(`Show more (${tools.length - limit} remaining)`, () => { limit += 50; render(); }, "quiet"));
    };
    search.addEventListener("input", () => { limit = 50; render(); });
    const modal = dialog(`${name} tools`, [search, status, results], { wide: true });
    const view = { update: () => {
      const server = toolsData.servers.find((s) => s.name === name);
      const next = JSON.stringify(server);
      if (next !== signature) { signature = next; render(); }
    } };
    mcpCatalogDialog = view;
    modal.addEventListener("close", () => { if (mcpCatalogDialog === view) mcpCatalogDialog = null; });
    view.update();
  }
  async function mcpEditor() {
    const config = await rpc(
      "MCP",
      "getMcpServersConfig",
      [],
      "quixi.settings",
    );
    if (config?.error) throw new Error(typeof config.error === "string" ? config.error : config.error.message);
    formDialog(
      "MCP configuration",
      [
        {
          name: "json",
          label: "Server configuration (JSON)",
          value: JSON.stringify({ mcpServers: config }, null, 2),
          multiline: true,
          attrs: { rows: 15 },
          hint: "Use command/args/env for local servers, or transport: http (or sse), url and optional headers for remote servers. External commands run with your account permissions.",
        },
      ],
      async (values) => {
        const parsed = JSON.parse(values.json);
        if (
          !parsed.mcpServers ||
          typeof parsed.mcpServers !== "object" ||
          Array.isArray(parsed.mcpServers)
        )
          throw new Error("Provide a mcpServers object.");
        // The host validates changed entries independently, preserving an existing
        // invalid entry while the user repairs another connection.
        const result = await rpc("MCP", "setMcpServerConfigs", [parsed.mcpServers], "quixi.settings");
        if (result?.error) throw new Error(typeof result.error === "string" ? result.error : result.error.message);
        if (result?.ok !== true) throw new Error("MCP configuration could not be saved.");
        await loadTools();
      },
      { wide: true },
    );
  }
  function settingsPage(host) {
    const tabs = [
      ["general", "General"],
      ["providers", "Providers"],
      ["privacy", "Privacy & data"],
      ["about", "About"],
    ];
    const content = el("section", { class: "settings-content" });
    host.replaceChildren(
      header("Settings", "Make the workspace yours."),
      el(
        "div",
        { class: "settings-layout" },
        el(
          "nav",
          { class: "settings-nav", "aria-label": "Settings sections" },
          ...tabs.map(([id, label]) =>
            button(
              label,
              () => {
                state.settingsTab = id;
                renderPage();
              },
              state.settingsTab === id ? "active" : "",
            ),
          ),
        ),
        content,
      ),
    );
    if (state.settingsTab === "general") {
      content.append(
        el("h2", {}, "Appearance"),
        el(
          "p",
          { class: "muted" },
          "Choose a look that feels right for your workspace.",
        ),
        el(
          "div",
          { class: "theme-options", role: "group", "aria-label": "Theme" },
          ...[
            ["light", "Light"],
            ["dark", "Dark"],
            ["warm-light", "Warm Paper"],
            ["warm-dark", "Warm Dark"],
            ["system", "System"],
          ].map(([value, label]) => {
            const curTheme = localStorage.getItem("quixi.theme") || "dark";
            const choice = button(
              [
                el(
                  "span",
                  { class: "theme-swatch " + value, "aria-hidden": "true" },
                  el("span"),
                  el("span"),
                ),
                el(
                  "span",
                  { class: "theme-label" },
                  label,
                  curTheme === value ? icon("check", 14) : null,
                ),
              ],
              () => {
                state.theme = value;
                localStorage.setItem("quixi.theme", value);
                applyTheme();
                renderPage();
              },
              "theme-option" + (curTheme === value ? " selected" : ""),
            );
            choice.setAttribute("aria-label", "Use " + value + " theme");
            choice.setAttribute("aria-pressed", String(curTheme === value));
            return choice;
          }),
        ),
        field(
          "Reading typography",
          select(
            [
              ["sans", "Clean Sans (system UI)"],
              ["serif", "Editorial Serif (long-form prose & headings)"],
            ],
            localStorage.getItem("quixi.proseFont") || "sans",
            (v) => {
              localStorage.setItem("quixi.proseFont", v);
              applyTheme();
            },
            { "aria-label": "Reading typography" },
          ),
          "Editorial Serif pairs geometric UI controls with warm book-grade serif prose in replies.",
        ),
        el("h2", { style: "margin-top:30px" }, "New tasks"),
        field(
          "Default permission mode",
          select(
            [
              ["default", "Manual"],
              ["acceptEdits", "Allow file edits"],
              ["auto", "Auto"],
            ],
            state.permission,
            (v) => {
              state.permission = v;
              localStorage.setItem("quixi.permission", v);
            },
          ),
          "Manual asks before file changes and commands. Allow file edits permits changes for the task; commands still ask. Auto permits tool actions.",
        ),
        el(
          "div",
          { class: "notice" },
          "Language: English. Use ⌘/Ctrl+N for a new task, ⌘/Ctrl+K to search, and ⌘/Ctrl+, for settings.",
        ),
      );
      capabilityUI.renderDesktopStatus(content);
      for (const sec of window.QuixiSlots?.renderList("settings.sections", cordisAppBridge) || []) {
        content.append(sec);
      }
    } else if (state.settingsTab === "providers") {
      const subagentOptions = [["", "Same as active chat model"]];
      for (const p of (state.providers?.providers || []).filter((p) => p.configured)) {
        if (
          p.apiFormat === "openai" ||
          p.apiFormat === "anthropic" ||
          (p.id === "openai" && p.authMode === "oauth")
        ) {
          const seen = new Set();
          for (const m of p.models || []) {
            if (!seen.has(m.id)) {
              seen.add(m.id);
              subagentOptions.push([
                `${p.id}:${m.id}`,
                `${m.label || m.id} (${p.name || p.id})`,
              ]);
            }
          }
          if (p.selectedModel && !seen.has(p.selectedModel)) {
            subagentOptions.push([
              `${p.id}:${p.selectedModel}`,
              `${p.selectedModel} (${p.name || p.id})`,
            ]);
          }
        }
      }
      const currentSubagent =
        state.providers?.subagentModelUserSelected &&
        state.providers?.subagentProvider &&
        state.providers?.subagentModel
          ? `${state.providers.subagentProvider}:${state.providers.subagentModel}`
          : "";
      content.append(
        el("h2", {}, "Model providers"),
        el("p", {}, `${state.providers?.configuredCount || 0} configured`),
        button("Manage providers", () => providerDirectory(), "primary"),
        el("hr"),
        field(
          "Subagent model",
          select(
            subagentOptions,
            currentSubagent,
            async (v) => {
              const [subagentProvider, ...rest] = v ? v.split(":") : ["", ""];
              const subagentModel = rest.join(":");
              const r = await api("/api/quixi/providers/complete-onboarding", {
                subagentProvider: subagentModel ? subagentProvider : "",
                subagentModel: subagentModel || "",
              });
              if (r?.error) {
                toast(r.error, true);
                return;
              }
              await loadProviders();
              renderPage();
              toast(
                subagentModel
                  ? `Subagent model set to ${subagentModel}.`
                  : "Subagents will use your active chat model.",
              );
            },
            { "aria-label": "Subagent model preference" },
          ),
          "By default, subagents always use your active chat model. If an assistant asks to run a subagent with another model, QuixiDesk asks you first.",
        ),
      );
    } else if (state.settingsTab === "privacy") {
      content.append(
        el("h2", {}, "Local conversations"),
        el(
          "p",
          { class: "muted" },
          "Conversations, projects, and provider settings are stored on this device. Sending a prompt transmits its contents and task context to the provider you select.",
        ),
        el("h3", {}, "Storage protection"),
        el(
          "p",
          { class: "muted" },
          "A recovery copy is created if normal saving fails. Keep the app open if both locations fail; the persistent storage notice offers retry and a recovery copy.",
        ),
        button("Inspect storage status", async () => {
          const status = await api("/api/quixi/storage/status");
          const issues = status.issues || [];
          dialog("Conversation storage", [
            el(
              "div",
              { class: "notice" },
              issues.length
                ? `${issues.length} conversation${issues.length === 1 ? " needs" : "s need"} attention. Use the storage notice to retry saving or export a recovery copy.`
                : "No storage problems reported.",
            ),
            ...issues.map((issue) =>
              el(
                "p",
                {},
                issue.recoverySaved
                  ? "A recovery copy is saved for an affected conversation."
                  : "An affected conversation is currently held in memory. Keep the app open until it is saved.",
              ),
            ),
            el(
              "details",
              {},
              el("summary", {}, "Technical details"),
              el("pre", {}, JSON.stringify(status, null, 2)),
            ),
          ]);
        }),
        el("hr"),
        button("View archived conversations", () => {
          navigate("search");
          const filter = document.querySelector("#page-host select");
          if (filter) {
            filter.value = "archived";
            filter.dispatchEvent(new Event("change"));
          }
        }),
      );
    } else
      content.append(
        el("img", {
          src: "/quixi-mark.svg",
          alt: "QuixiDesk",
          width: 58,
          height: 58,
        }),
        el("h2", { style: "margin-top:20px" }, "QuixiDesk"),
        el(
          "p",
          { class: "muted" },
          "An independent native AI workspace built with Rust.",
        ),
        el("p", {}, "Original interface and task instructions · MIT license"),
        el(
          "p",
          { class: "muted" },
          "Uses the system webview and optional model providers. Native operating-system capabilities vary by platform.",
        ),
        button(
          "Open project website",
          () => openExternal("https://github.com/QuixiAI/QuixiDesk"),
          "quiet",
        ),
      );
  }
  const DEFAULT_SIDEBAR_WIDTH = 248;
  const MIN_SIDEBAR_WIDTH = 180;
  const MAX_SIDEBAR_WIDTH = 440;
  function setSidebarWidthPx(px, persist = false) {
    const clamped = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(px)));
    document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
    if (persist) {
      try { localStorage.setItem("quixi.sidebarWidth", String(clamped)); } catch {}
    }
    return clamped;
  }
  function makeSidebarResizer() {
    const handle = el("div", {
      class: "sidebar-resizer",
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": "Resize sidebar",
      title: "Drag to resize sidebar · Double-click to reset",
    });
    handle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      try { localStorage.removeItem("quixi.sidebarWidth"); } catch {}
      document.documentElement.style.setProperty("--sidebar-width", `${DEFAULT_SIDEBAR_WIDTH}px`);
    });
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture?.(e.pointerId);
      handle.classList.add("is-dragging");
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
      let latestWidth = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"), 10) || DEFAULT_SIDEBAR_WIDTH;
      const onMove = (ev) => {
        latestWidth = setSidebarWidthPx(ev.clientX, false);
      };
      const onUp = (ev) => {
        handle.releasePointerCapture?.(ev.pointerId);
        handle.classList.remove("is-dragging");
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        setSidebarWidthPx(latestWidth, true);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
    return handle;
  }
  function applyTheme() {
    const choice = localStorage.getItem("quixi.theme") || "dark";
    state.theme = choice;
    document.documentElement.dataset.theme =
      choice === "system"
        ? matchMedia("(prefers-color-scheme:dark)").matches
          ? "dark"
          : "light"
        : choice;
    const proseFont = localStorage.getItem("quixi.proseFont") || "sans";
    document.documentElement.dataset.proseFont = proseFont;
    const savedWidth = Number(localStorage.getItem("quixi.sidebarWidth"));
    if (Number.isFinite(savedWidth) && savedWidth >= MIN_SIDEBAR_WIDTH) {
      setSidebarWidthPx(savedWidth, false);
    }
  }
  async function providerDirectory() {
    await loadProviders();
    const body = el("div", { class: "provider-directory" });
    let query = "";
    const draw = () => {
      body.replaceChildren(
        el(
          "p",
          {},
          "Connect the model services you want to use. Credentials stay in the local provider settings; requests go directly to the selected endpoint.",
        ),
        el(
          "div",
          { class: "toolbar" },
          el(
            "span",
            { class: "tag" },
            `${state.providers.configuredCount} configured`,
          ),
          button(
            "Detect local servers",
            async () => {
              const r = await api("/api/quixi/providers/detect-local", {});
              if (r.error) throw new Error(r.error);
              await loadProviders();
              draw();
            },
            "quiet",
          ),
        ),
        el("input", {
          type: "search",
          spellcheck: false,
          autocapitalize: "off",
          autocorrect: "off",
          value: query,
          class: "provider-filter",
          placeholder: "Find a provider…",
          "aria-label": "Filter providers",
          onInput: (e) => {
            query = e.target.value;
            for (const card of body.querySelectorAll(".provider-card"))
              card.classList.toggle(
                "hidden",
                !card.dataset.name.includes(query.toLowerCase()),
              );
            body
              .querySelector(".provider-empty")
              ?.classList.toggle(
                "hidden",
                !!body.querySelector(".provider-card:not(.hidden)"),
              );
          },
        }),
        el(
          "div",
          { class: "cards" },
          ...state.providers.providers
            .slice()
            .sort((a, b) => Number(b.configured) - Number(a.configured))
            .map((p) =>
              el(
                "article",
                {
                  class:
                    "card provider-card" +
                    (!p.name.toLowerCase().includes(query.toLowerCase())
                      ? " hidden"
                      : "") +
                    (p.id === state.providers.activeProvider
                      ? " selected"
                      : ""),
                  "data-name": p.name.toLowerCase(),
                },
                el(
                  "div",
                  { class: "provider-header" },
                  el(
                    "span",
                    { class: "provider-badge", "aria-hidden": "true" },
                    p.name.slice(0, 1),
                  ),
                  el(
                    "div",
                    {},
                    el("h3", {}, p.name),
                    el(
                      "small",
                      {},
                      p.id === state.providers.activeProvider && p.configured
                        ? "Active provider"
                        : p.configured
                          ? "Connected"
                          : p.category === "local"
                            ? "Local service"
                            : "Not connected",
                    ),
                  ),
                ),
                el(
                  "p",
                  {},
                  p.category === "local"
                    ? "Connect to a model service on your computer."
                    : p.id === "custom"
                      ? "Use your own compatible model endpoint."
                      : "Connect directly to this provider.",
                ),
                el(
                  "div",
                  { class: "card-actions" },
                  button(
                    "Configure",
                    () =>
                      providerEditor(p, async () => {
                        await loadProviders();
                        draw();
                      }),
                    "",
                  ),
                  p.configured
                    ? button(
                        "Use provider",
                        async () => {
                          const r = await api(
                            "/api/quixi/providers/complete-onboarding",
                            {
                              activeProvider: p.id,
                              activeModel: p.selectedModel,
                            },
                          );
                          if (r.error) throw new Error(r.error);
                          await loadProviders();
                          toast("Active provider updated.");
                          draw();
                        },
                        "quiet",
                      )
                    : null,
                ),
              ),
            ),
        ),
        el(
          "p",
          { class: "provider-empty hidden hint", role: "status" },
          "No providers match. Try another name.",
        ),
      );
    };
    draw();
    dialog("Model providers", body, { wide: true });
  }
  function deviceSignIn(d, screen, setup, providerId, account, refresh) {
    const status = el("p", { role: "status" });
    const fallback = el("div", {});
    const browserAction = el("div", {});
    const pollPath = "/api/quixi/providers/oauth/poll";
    let attempt;

    function cancel(state) {
      if (state) void api(pollPath, { providerId, state, cancel: true }).catch(() => {});
    }
    function stop() {
      const a = attempt;
      attempt = null;
      clearTimeout(a?.timer);
      cancel(a?.state);
    }
    const active = (a) => attempt === a && d.open;
    d.addEventListener("close", stop);

    async function start() {
      stop();
      const a = (attempt = {});
      setup.hidden = true;
      status.textContent = `Starting ${account} sign-in…`;
      fallback.replaceChildren();
      browserAction.replaceChildren();
      screen.replaceChildren(status, fallback, browserAction);
      screen.hidden = false;
      screen.focus();

      function fail(message) {
        if (!active(a)) return;
        stop();
        status.textContent = message;
        fallback.replaceChildren();
        browserAction.replaceChildren(button("Try again", start, "primary"));
      }

      try {
        const r = await api("/api/quixi/providers/oauth/start", {
          providerId,
          openBrowser: false,
        });
        if (!active(a)) {
          cancel(r?.state);
          return;
        }
        a.state = r?.state;
        if (!r?.ok || !r.verificationUrl || !a.state) {
          fail(r?.error || `Could not start ${account} sign-in.`);
          return;
        }
        let interval = r.pollIntervalMs || 5000;
        let delay = interval;
        const deadline = Date.now() + (r.expiresInMs || 900000);
        const waiting = `Finish signing in with ${account} in your browser. QuixiDesk will detect approval automatically.`;
        status.textContent = waiting;
        if (r.userCode) {
          fallback.replaceChildren(el("p", {}, providerId === "openai" ? "Enter this code in your browser: " : "If prompted, enter this code: ", el("code", {}, r.userCode)));
        }
        async function openSignInPage() {
          try {
            await openExternal(r.verificationUrl);
            if (active(a)) status.textContent = waiting;
          } catch (_) {
            if (active(a)) status.textContent = "Could not open your browser automatically. Use Open sign-in page to try again.";
          }
        }
        browserAction.replaceChildren(button("Open sign-in page", openSignInPage, "quiet"));
        void openSignInPage();

        function schedule() {
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            fail(`${account} sign-in expired.`);
          } else {
            a.timer = setTimeout(poll, Math.min(delay, remaining, 2147483647));
          }
        }

        async function poll() {
          if (!active(a)) return;
          if (Date.now() >= deadline) {
            fail(`${account} sign-in expired.`);
            return;
          }
          let v;
          try {
            v = await api(pollPath, { providerId, state: a.state });
          } catch (_) {
            v = { status: "retry" };
          }
          if (!active(a)) return;
          switch (v?.status) {
            case "authorized":
              attempt = null;
              status.textContent = `${account} connected.`;
              fallback.replaceChildren();
              browserAction.replaceChildren();
              d.close();
              toast(`${account} connected.`);
              try {
                await refresh();
              } catch (_) {
                toast(`${account} is connected, but the provider list could not refresh.`, true);
              }
              return;
            case "pending":
              delay = interval;
              break;
            case "slow_down":
              interval += 5000;
              delay = Math.max(delay, interval);
              break;
            case "retry":
              delay = Math.max(interval, Math.min(delay * 2, 60000));
              break;
            default:
              fail(v?.error || `Could not finish ${account} sign-in.`);
              return;
          }
          schedule();
        }
        schedule();
      } catch (_) {
        fail(`Could not start ${account} sign-in. Try again.`);
      }
    }
    return start;
  }

  async function providerEditor(p, changed) {
    const error = el("div", { class: "form-error", role: "alert" });
    const hasKey = p.hasApiKey ?? !!(p.apiKeyMasked && p.authMode !== "oauth");
    const keyOptional = p.id === "custom" || p.category === "local";
    const key = el("input", {
      type: "password",
      autocomplete: "new-password",
      placeholder: hasKey
        ? "Leave blank to keep the stored API key"
        : p.keyPlaceholder || "API key",
      "aria-label": "API key",
    });
    const base = el("input", {
      type: "url",
      value: p.baseUrl || "",
      required: true,
    });
    const format = select(
      [
        ["openai", "Chat completions API"],
        ["anthropic", "Messages API"],
      ],
      p.apiFormat || "openai",
    );
    const content = el(
      "div",
      {},
      el(
        "p",
        {},
        p.category === "local"
          ? "Connect to a model service on your computer."
          : p.id === "custom"
            ? "Use your own compatible model endpoint."
            : "Connect directly to this provider.",
      ),
      field(
        "API key",
        key,
        hasKey ? "A key is already saved for this provider."
          : keyOptional ? "Leave blank if this endpoint does not require a key."
            : "Never paste a key into a conversation.",
      ),
      field("Endpoint", base),
      el("p", { class: "hint" }, "Models are loaded from the provider when you save. Choose a model in the chat dropdown; unadvertised models can also be added there."),
    );
    if (p.id === "sybil") {
      const link = (label, url) => button(label, async () => {
        try { await openExternal(url); }
        catch (e) { error.textContent = e.message; }
      }, "quiet");
      content.append(
        link("Get a Sybil API key", "https://sybil.com/keys"),
        link("Sybil pricing", "https://sybil.com/pricing"),
      );
    }
    if (p.id === "custom" || p.id === "deepseek") content.append(field("API format", format));
    const payload = () => {
      const apiKey = key.value.trim();
      if (!apiKey && !hasKey && !keyOptional) throw new Error("Enter an API key for this provider.");
      return {
        providerId: p.id,
        ...(apiKey ? { apiKey } : {}),
        authMode: p.category === "local" ? "local" : p.id === "custom" ? "custom" : "api_key",
        baseUrl: base.value.trim(),
        apiFormat: p.id === "custom" || p.id === "deepseek" ? format.value : p.apiFormat || "openai",
      };
    };
    const actions = el(
      "div",
      { class: "form-actions" },
      button("Cancel", () => d.close(), "quiet"),
      button(
        "Test connection",
        async () => {
          try {
            error.textContent = "Testing…";
            const r = await api("/api/quixi/providers/test", payload());
            error.textContent = r.ok
              ? r.message || "Connection succeeded."
              : r.error || r.message || "Connection failed.";
          } catch (e) {
            error.textContent = e.message;
          }
        },
        "quiet",
      ),
      button(
        "Save & use provider",
        async () => {
          try {
            error.textContent = "Saving provider and loading models…";
            const r = await api("/api/quixi/providers/save", { ...payload(), refreshModels: true, setAsActive: true });
            if (r.error) throw new Error(r.error);
            const r2 = await api("/api/quixi/providers/complete-onboarding", {
              activeProvider: p.id,
              activeModel: r.activeModel || "",
            });
            if (r2.error) throw new Error(r2.error);
            await loadProviders();
            await changed?.();
            d.close();
            toast(r.modelDiscovery?.ok === false
              ? "Provider saved. Could not load its models: " + r.modelDiscovery.message
              : "Provider saved. Models are available in the chat dropdown.", r.modelDiscovery?.ok === false);
          } catch (e) {
            error.textContent = e.message;
          }
        },
        "primary",
      ),
    );
    const account = p.supportsOauth || p.supportsOAuth
      ? ({ xai: "xAI", openai: "ChatGPT" })[p.id]
      : null;
    if (p.configured && ["custom", "openrouter"].includes(p.id))
      content.append(
        button(
          "Manage models",
          () => {
            d.close();
            modelPicker(p.id);
          },
          "quiet",
        ),
      );
    content.append(error, actions);
    const manual = account ? el("details", {}, el("summary", {}, "Use an API key instead"), content) : null;
    const screen = account ? el("div", { hidden: true, tabindex: "-1" }) : null;
    const setup = account ? el("div", {},
      el("p", {}, `Connect your ${account} account.`),
      button(`Sign in with ${account}`, () => startDevice(), "primary"),
      manual,
    ) : null;
    const d = dialog(p.name, account ? el("div", {}, setup, screen) : content);
    const startDevice = account ? deviceSignIn(d, screen, setup, p.id, account, async () => {
      await loadProviders();
      await changed?.();
    }) : null;
    if (account) setup.querySelector("button").focus();
    d.addEventListener("close", () => {
      key.value = "";
    });
  }
  async function modelPicker(providerId) {
    await loadProviders();
    let providers = state.providers.providers.filter((p) => p.configured);
    if (!providers.length) {
      providerDirectory();
      return;
    }
    let selected = providerId || state.providers.activeProvider;
    const ps = select(
      providers.map((p) => [p.id, p.name]),
      selected,
      (v) => {
        selected = v;
        query.value = "";
        catalogStatus.textContent = "";
        draw();
      },
      { "aria-label": "Provider" },
    );
    const models = el("div", { class: "model-options" });
    const additions = el("div", { class: "manual-models" });
    const query = el("input", {
      type: "search",
      placeholder: "Find a model…",
      "aria-label": "Filter models",
      onInput: () => draw(),
    });
    const catalogStatus = el("p", { class: "hint", role: "status" });
    const refresh = button("Refresh models", async () => {
      refresh.disabled = true;
      catalogStatus.textContent = "Loading models…";
      try {
        const r = await api("/api/quixi/providers/test", { providerId: selected });
        await loadProviders();
        providers = state.providers.providers.filter((p) => p.configured);
        catalogStatus.textContent = r.message || (r.ok ? "Models loaded." : "Could not load models.");
        draw();
      } catch (e) { catalogStatus.textContent = e.message; }
      finally { refresh.disabled = false; }
    }, "quiet");
    const anchor=document.querySelector(".model-picker-trigger")?.getBoundingClientRect();
    const d = dialog("Choose model", [
      field("Provider", ps),
      query,
      refresh,
      catalogStatus,
      models,
      additions,
    ]);
    positionPopover(d, anchor);
    function draw() {
      const p = providers.find((x) => x.id === selected) || providers[0];
      models.replaceChildren(
        ...[...(p.models || [])]
          .filter((m) => `${m.id} ${m.label || ""}`.toLowerCase().includes(query.value.trim().toLowerCase()))
          .sort(
            (a, b) =>
              Number(b.id === p.selectedModel) -
                Number(a.id === p.selectedModel) ||
              Number(p.customModels?.includes(b.id)) -
                Number(p.customModels?.includes(a.id)),
          )
          .map((m) =>
            button(
              [
                el(
                  "span",
                  { class: "grow" },
                  m.label || m.id,
                  p.customModels?.includes(m.id)
                    ? el(
                        "small",
                        { class: "hint model-origin" },
                        "Added manually",
                      )
                    : null,
                ),
                m.id === p.selectedModel ? icon("check", 14) : null,
              ],
              async () => {
                const r = await api("/api/quixi/providers/save", {
                  providerId: p.id,
                  selectedModel: m.id,
                  setAsActive: true,
                });
                if (r.error) throw new Error(r.error);
                if (session())
                  await rpc(service(session()), "setModel", [state.id, m.id]);
                await loadProviders();
                d.close();
                renderPage();
                toast("Model updated.");
              },
              "list-row",
            ),
          ),
      );
      if (!models.childElementCount)
        models.append(el("p", { class: "hint" }, query.value.trim()
          ? "No matching models. Try another search."
          : "No models loaded yet. Refresh the catalog or add an unadvertised model below."));
      additions.replaceChildren();
      if (["custom", "openrouter"].includes(p.id)) {
        const input = el("input", {
          placeholder: "e.g. organization/model-name",
          "aria-label": "Model ID",
          autocomplete: "off",
          autocapitalize: "off",
          spellcheck: "false",
        });
        const error = el("div", { class: "form-error", role: "alert" });
        const submit = button(
          "Add model",
          async () => {
            const id = input.value.trim();
            if (!id) {
              error.textContent = "Enter a model ID.";
              input.focus();
              return;
            }
            submit.disabled = true;
            try {
              const r = await api("/api/quixi/providers/save", {
                providerId: p.id,
                customModel: id,
                selectCustomModel: false,
                setAsActive: false,
              });
              if (r.error) throw new Error(r.error);
              await loadProviders();
              providers = state.providers.providers.filter((p) => p.configured);
              query.value = "";
              draw();
              toast("Model saved. Select it above when you’re ready.");
            } catch (e) {
              error.textContent = e.message;
            } finally {
              submit.disabled = false;
            }
          },
          "quiet",
        );
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit.click();
          }
        });
        additions.append(
          el("hr"),
          el("details", {},
          el("summary", {}, "Add an unadvertised model"),
          el(
            "p",
            { class: "hint" },
            "Use an exact model ID even if this provider doesn’t advertise it. Adding a model keeps your current selection.",
          ),
          field("Model ID", input),
          error,
          submit,
          ),
        );
      }
    }
    draw();
  }
  async function openExternal(url) {
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password)
      throw new Error("Only HTTP and HTTPS links can be opened.");
    const result = await api("/__eipc__/open-external", { url: parsed.href });
    if (result?.ok !== true) throw new Error("Could not open the system browser.");
  }
  async function toggleBrowser() {
    state.browser = !state.browser;
    if (state.browser) state.browserState = await api("/api/quixi/browser");
    renderPage();
  }
  async function browserAction(action, extra = {}) {
    state.browserState = await api("/api/quixi/browser", {
      action,
      tabId: state.browserState?.selectedTabId,
      ...extra,
    });
    const host = document.getElementById("page-host");
    renderBrowser(host);
  }
  let browserRenderVersion = 0;
  async function renderBrowser(host) {
    const version = ++browserRenderVersion;
    const data = state.browserState || (await api("/api/quixi/browser"));
    state.browserState = data;
    const selected = (data.tabs || []).find(
      (t) => t.tabId === data.selectedTabId || t.id === data.selectedTabId,
    );
    const address = el("input", {
      value: selected?.url || "",
      placeholder: "https://example.com",
      "aria-label": "Browser address",
      onKeydown: (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          browserAction("navigate", { url: address.value });
        }
      },
    });
    const frame = el("iframe", {
      sandbox: "allow-scripts allow-forms",
      referrerpolicy: "no-referrer",
      title: "Isolated browser content",
      id: "browser-frame",
    });
    frame.srcdoc = await fetch(
      "/api/quixi/browser/render?tab_id=" +
        encodeURIComponent(data.selectedTabId || 1),
    ).then((r) => r.text());
    if (version !== browserRenderVersion || !state.browser || !host.isConnected)
      return;
    const panel = el(
      "aside",
      { class: "browser-panel" },
      el(
        "div",
        { class: "browser-head" },
        icon("browser", 16),
        el("strong", {}, "QuixiDesk Browser"),
        ib("Close browser", "close", () => {
          state.browser = false;
          panel.remove();
        }),
      ),
      el(
        "div",
        { class: "browser-tabs" },
        ...(data.tabs || []).map((t) =>
          button(
            t.title || "New tab",
            () => browserAction("select_tab", { tabId: t.tabId || t.id }),
            data.selectedTabId === (t.tabId || t.id) ? "active" : "",
          ),
        ),
        ib("New browser tab", "plus", () => browserAction("new_tab")),
      ),
      el(
        "div",
        { class: "browser-controls" },
        ib("Browser back", "back", () => browserAction("back")),
        ib("Browser forward", "arrow", () => browserAction("forward")),
        ib("Reload browser", "refresh", () => browserAction("reload")),
        button("Close tab", () => browserAction("close_tab"), "quiet"),
      ),
      el(
        "form",
        {
          class: "browser-address",
          onSubmit: (e) => {
            e.preventDefault();
            browserAction("navigate", { url: address.value }).catch((e) =>
              toast(e.message, true),
            );
          },
        },
        address,
        el("button", { type: "submit" }, "Go"),
      ),
      frame,
      el(
        "div",
        { class: "browser-status" },
        "Isolated page snapshot · remote content cannot access conversations.",
      ),
    );
    host.querySelector(".browser-panel")?.remove();
    host.append(panel);
  }
  addEventListener("message", (e) => {
    const frame = document.getElementById("browser-frame");
    if (
      !frame ||
      e.source !== frame.contentWindow ||
      e.origin !== "null" ||
      !e.data ||
      typeof e.data !== "object"
    )
      return;
    const data = e.data;
    if (data.type === "quixi-browser-click" && typeof data.ref === "string")
      browserAction("click_ref", { ref: data.ref });
    if (data.type === "quixi-browser-navigate" && typeof data.url === "string")
      browserAction("navigate", { url: data.url });
  });
  async function contextDrawer(initialTab, options = null) {
    const host = document.getElementById("page-host");
    const existing = host?.querySelector(".drawer");
    if (existing && !initialTab && !options) {
      existing.remove();
      return;
    }
    existing?.remove();
    const s = session();
    if (!s || !host) return;
    if (initialTab) state.dockTab = initialTab;
    const folder = s.cwd || currentFolder();
    let browseDir = state.dockBrowsePath && folder && state.dockBrowsePath.startsWith(folder) ? state.dockBrowsePath : folder;
    let previewTarget = options?.file ? { path: options.file, line: options.line || null, mode: "code" } : null;
    let fileFilter = "";
    const tabContent = el("div", { class: "dock-body" });
    const tabsBar = el("div", { class: "dock-tabs", role: "tablist" });
    let termTimer = null;
    const stopTermPoll = () => { if (termTimer) { clearInterval(termTimer); termTimer = null; } };
    const drawer = el(
      "aside",
      { class: "drawer workspace-dock" },
      el(
        "div",
        { class: "row" },
        el("h3", { class: "grow" }, "Files & context"),
        ib("Close context", "close", () => { stopTermPoll(); drawer.remove(); }),
      ),
      tabsBar,
      tabContent,
    );

    const mentionPathInPrompt = (absOrRel) => {
      const prompt = document.getElementById("prompt");
      if (!prompt) return;
      const rel = folder && absOrRel.startsWith(folder + "/") ? absOrRel.slice(folder.length + 1) : absOrRel;
      const token = `@${rel} `;
      const pos = prompt.selectionStart ?? prompt.value.length;
      const prefix = pos > 0 && !/\s/.test(prompt.value[pos - 1]) ? " " + token : token;
      prompt.setRangeText(prefix, pos, prompt.selectionEnd ?? pos, "end");
      saveDraft();
      prompt.focus();
      toast(`Inserted @${rel}`);
    };

    async function renderDockTab() {
      stopTermPoll();
      tabsBar.replaceChildren(
        ...[["files", "Files"], ["changes", "Changes"], ["terminal", "Terminal"], ["tasks", "Tasks"]].map(([id, label]) =>
          button(label, () => { state.dockTab = id; previewTarget = null; void renderDockTab(); }, "quiet dock-tab" + (state.dockTab === id ? " active" : "")),
        ),
      );
      if (state.dockTab === "changes") {
        const wt = folder ? await rpc("LocalSessions", "getWorkingTreeStatus", [folder]) : null;
        const collab = state.collab.get(s.sessionId);
        const box = el("div", { class: "dock-section" },
          el("p", { class: "path" }, folder || "No folder selected"),
          wt?.files?.length
            ? el("div", {},
                el("p", { class: "hint" }, `Working tree: ${wt.files.length} changed (+${wt.additions || 0} -${wt.deletions || 0}) — click any file to inspect diff`),
                ...wt.files.map(f => button(
                  [
                    icon("code", 13),
                    el("span", { class: "grow" }, f.path),
                    el("small", { class: "diff-stat-pill" }, `${f.status} · +${f.additions || 0} -${f.deletions || 0}`),
                  ],
                  () => openWorkspaceDiffModal(folder, f.path),
                  "dock-change-row file-button",
                )),
              )
            : el("p", { class: "muted" }, "Working tree is clean."),
        );
        if (collab?.deliverables?.length) {
          box.append(el("h4", {}, "Recent turn deliverables"));
          for (const rec of collab.deliverables.slice().reverse().slice(0, 5)) {
            const c = deliverablesCard(rec, s);
            if (c) box.append(c);
          }
        }
        tabContent.replaceChildren(box);
        return;
      }
      if (state.dockTab === "terminal") {
        if (!folder) {
          tabContent.replaceChildren(el("p", { class: "muted" }, "Choose a workspace folder to open an interactive terminal."));
          return;
        }
        const ptyKey = "dock-" + s.sessionId;
        await rpc(service(s), "startShellPty", [ptyKey, folder]);
        const screen = el("pre", { class: "code-preview dock-terminal-screen" }, "Connecting…");
        const refreshScreen = async () => {
          if (!drawer.isConnected || state.dockTab !== "terminal") { stopTermPoll(); return; }
          const snap = await rpc(service(s), "readShellPty", [ptyKey, 0]);
          if (snap?.text !== undefined) {
            screen.textContent = snap.text || "$ ";
            screen.scrollTop = screen.scrollHeight;
          }
        };
        const cmdInput = el("input", {
          placeholder: "Run command in persistent PTY…",
          "aria-label": "Terminal command",
        });
        const form = el("form", {
          class: "dock-terminal-form",
          onSubmit: async (e) => {
            e.preventDefault();
            const line = cmdInput.value;
            cmdInput.value = "";
            await rpc(service(s), "writeShellPty", [ptyKey, line + "\n"]);
            setTimeout(refreshScreen, 90);
          },
        }, cmdInput, el("button", { type: "submit" }, "Send"));
        const controls = el("div", { class: "row" },
          el("span", { class: "path grow" }, folder),
          button("Reset", async () => {
            await rpc(service(s), "stopShellPty", [ptyKey]);
            await rpc(service(s), "startShellPty", [ptyKey, folder]);
            await refreshScreen();
          }, "quiet"),
        );
        tabContent.replaceChildren(controls, screen, form);
        await refreshScreen();
        termTimer = setInterval(refreshScreen, 900);
        return;
      }
      if (state.dockTab === "tasks") {
        const collab = state.collab.get(s.sessionId) || {};
        const teamEnabled = Boolean(collab.team?.enabled);
        const teamTasks = collab.team?.tasks || [];
        const todos = collab.todos || [];
        const box = el("div", { class: "dock-section" },
          el("div", { class: "row" },
            el("strong", { class: "grow" }, "Agent Team task board"),
            button(teamEnabled ? "Disable Team" : "Enable Team", async () => {
              await rpc(service(s), "setTeamMode", [s.sessionId, !teamEnabled]);
              await refreshSession(s.sessionId);
              await renderDockTab();
            }, "quiet"),
          ),
          teamTasks.length
            ? el("div", { class: "team-task-list" },
                ...teamTasks.map(t => el("div", { class: "team-task-card" },
                  el("strong", {}, `${t.id}: ${t.subject}`),
                  el("p", { class: "hint" }, [t.status, t.ready ? "ready" : null, t.blockedBy?.length ? `blocked by ${t.blockedBy.join(", ")}` : null].filter(Boolean).join(" · ")),
                  ...(t.writeScopeWarnings || []).map(w => el("p", { class: "error-text" }, w)),
                )),
              )
            : el("p", { class: "muted" }, teamEnabled ? "No team tasks created yet." : "Enable Team mode for multi-agent shared task DAGs."),
          el("hr"),
          el("strong", {}, "Checklist"),
          todos.length
            ? el("ul", { class: "todo-list" }, ...todos.map(t => el("li", { class: "todo-item " + t.status }, `${t.status === "completed" ? "✓" : t.status === "in_progress" ? "▸" : "○"} ${t.content}`)))
            : el("p", { class: "muted" }, "No checklist items recorded yet."),
        );
        tabContent.replaceChildren(box);
        return;
      }

      // In-dock Document Preview (`dsh-client-ui-sidebar-documentpreview`):
      if (previewTarget) {
        const r = await api("/api/quixi/workspace/read", { path: previewTarget.path });
        if (r?.error) {
          tabContent.replaceChildren(
            button("← Files", () => { previewTarget = null; void renderDockTab(); }, "quiet"),
            el("p", { class: "error-text" }, r.error),
          );
          return;
        }
        const isMd = /\.(md|markdown)$/i.test(previewTarget.path);
        if (!previewTarget.mode) previewTarget.mode = isMd ? "rendered" : "code";
        const fname = previewTarget.path.split(/[\\/]/).pop() || previewTarget.path;
        const headerRow = el("div", { class: "row dock-preview-toolbar" },
          button("← Files", () => { previewTarget = null; void renderDockTab(); }, "quiet"),
          el("strong", { class: "grow dock-preview-title", title: previewTarget.path }, fname),
          isMd ? el("div", { class: "cordis-segmented" },
            button("Rendered", () => { previewTarget.mode = "rendered"; void renderDockTab(); }, "quiet" + (previewTarget.mode === "rendered" ? " active" : "")),
            button("Code", () => { previewTarget.mode = "code"; void renderDockTab(); }, "quiet" + (previewTarget.mode === "code" ? " active" : "")),
          ) : null,
          button("@", () => mentionPathInPrompt(previewTarget.path), "quiet", null),
          button("Copy", async () => { await copy(r.contents || ""); toast("File contents copied."); }, "quiet"),
        );
        let bodyNode;
        if (isMd && previewTarget.mode === "rendered") {
          bodyNode = el("div", { class: "dock-markdown-preview" }, plainBody(r.contents || ""));
        } else {
          const lines = (r.contents || "").split("\n");
          let targetRowEl = null;
          const pre = el("div", { class: "code-preview dock-code-lines" },
            ...lines.map((lnText, i) => {
              const lnNo = i + 1;
              const isTarget = previewTarget.line === lnNo;
              const row = el("div", { class: "dock-code-row" + (isTarget ? " is-target-line" : "") },
                el("span", { class: "dock-ln" }, String(lnNo)),
                el("span", { class: "dock-ln-text" }, lnText || " "),
              );
              if (isTarget) targetRowEl = row;
              return row;
            }),
          );
          bodyNode = pre;
          if (targetRowEl) requestAnimationFrame(() => targetRowEl.scrollIntoView?.({ block: "center" }));
        }
        tabContent.replaceChildren(headerRow, el("p", { class: "path" }, previewTarget.path), bodyNode);
        return;
      }

      // Default tab: Breadcrumb Workspace File Tree (`dsh-client-ui-sidebar-files`)
      if (!folder) {
        tabContent.replaceChildren(el("p", { class: "muted" }, "Choose a workspace folder to browse files."));
        return;
      }
      const activeDir = browseDir || folder;
      const files = await rpc("LocalSessions", "listDirectoryAtCwd", [activeDir]);
      const fragment = document.createDocumentFragment();
      // Build clickable path breadcrumbs relative to workspace root:
      const rootName = folder.split(/[\\/]/).filter(Boolean).pop() || "workspace";
      const relSub = activeDir.startsWith(folder) ? activeDir.slice(folder.length).replace(/^\/+/, "") : "";
      const relParts = relSub ? relSub.split("/").filter(Boolean) : [];
      const crumbsBar = el("div", { class: "dock-breadcrumbs" },
        button(rootName, () => { browseDir = folder; state.dockBrowsePath = folder; void renderDockTab(); }, "quiet dock-crumb" + (!relParts.length ? " active" : "")),
      );
      let accPath = folder;
      relParts.forEach((seg, idx) => {
        accPath += "/" + seg;
        const targetDir = accPath;
        crumbsBar.append(
          el("span", { class: "dock-crumb-sep" }, "/"),
          button(seg, () => { browseDir = targetDir; state.dockBrowsePath = targetDir; void renderDockTab(); }, "quiet dock-crumb" + (idx === relParts.length - 1 ? " active" : "")),
        );
      });
      fragment.append(crumbsBar);

      if (project()?.instructions) {
        fragment.append(el("details", {}, el("summary", {}, "Project instructions"), el("pre", {}, project().instructions)));
      }
      const filterInput = el("input", {
        type: "search",
        placeholder: "Filter files in folder…",
        "aria-label": "Filter files in folder",
        value: fileFilter,
      });
      const listBox = el("div", { class: "dock-file-list" });
      const drawFileRows = () => {
        const q = fileFilter.trim().toLowerCase();
        const sorted = [...(files || [])]
          .filter((f) => !q || String(f.name || "").toLowerCase().includes(q))
          .sort((a, b) => {
            const ad = Boolean(a.isDir || a.isDirectory);
            const bd = Boolean(b.isDir || b.isDirectory);
            if (ad !== bd) return ad ? -1 : 1;
            return String(a.name || "").localeCompare(String(b.name || ""));
          });
        listBox.replaceChildren(
          ...sorted.map((f) => {
            const isDir = Boolean(f.isDir || f.isDirectory);
            return el("div", { class: "dock-file-entry" },
              button(
                [icon(isDir ? "folder" : "file", 14), el("span", { class: "grow" }, f.name)],
                async () => {
                  if (isDir) {
                    browseDir = f.path;
                    state.dockBrowsePath = f.path;
                    fileFilter = "";
                    await renderDockTab();
                    return;
                  }
                  previewTarget = { path: f.path, line: null, mode: /\.(md|markdown)$/i.test(f.path) ? "rendered" : "code" };
                  await renderDockTab();
                },
                "file-button",
              ),
              button("@", () => mentionPathInPrompt(f.path), "icon quiet dock-mention-btn"),
            );
          }),
        );
        if (!sorted.length) {
          listBox.append(el("p", { class: "muted" }, q ? "No matching entries in this folder." : "This folder has no visible entries."));
        }
      };
      filterInput.addEventListener("input", () => {
        fileFilter = filterInput.value;
        drawFileRows();
      });
      drawFileRows();
      fragment.append(filterInput, listBox);
      tabContent.replaceChildren(fragment);
    }

    host.append(drawer);
    await renderDockTab();
  }
  const refreshTimers = new Map();
  let streamFrame = null;
  function scheduleStreamRender() {
    if (streamFrame !== null) return;
    streamFrame = requestAnimationFrame(() => {
      streamFrame = null;
      if (state.page === "chat") renderTranscript();
    });
  }
  addEventListener("quixi:event", ({ detail: { channel, payload } }) => {
    if (channel === "quixi:open-tools") { navigate("tools"); return; }
    if (channel === "cordis:changed" || channel.includes("CordisPlugins_$_onChanged")) {
      window.QuixiCordis?.syncFromHostSnapshot(payload);
      return;
    }
    if (channel === "superagent:changed" || channel.includes("Superagent_$_onChanged")) {
      window.dispatchEvent(new CustomEvent("quixi:superagent-changed", { detail: payload }));
      return;
    }
    if (channel === "quixi:mcp-interaction") { pollMcpInteractions(); return; }
    if (channel === "quixi:mcp-updated") {
      if (state.page === "tools") loadTools({ poll: true });
      return;
    }
    if (channel === "quixi:browser-updated") {
      state.browserState = payload;
      if (state.browser) renderBrowser(document.getElementById("page-host"));
      return;
    }
    if (channel.includes("ScheduledTasks")) {
      Promise.all([loadSessions(), loadSchedules()]).catch(e=>toast(e.message,true));
      return;
    }
    if (channel === "quixi:artifact-preview") {
      loadArtifacts();
      return;
    }
    if (
      !payload ||
      (!channel.includes("LocalAgentModeSessions") &&
        !channel.includes("LocalSessions"))
    )
      return;
    const id = payload.sessionId;
    if (!id) return;
    if (payload.type === "session_collab_updated" && payload.collab) {
      state.collab.set(id, payload.collab);
      if (state.id === id && state.page === "chat") {
        renderTranscript();
        updateSendButton();
      }
      return;
    }
    if (payload.type === "turn_activity" && payload.activity) {
      const actIn = payload.activity;
      let curAct = state.turnActivities.get(id);
      if (!curAct) {
        curAct = { startedAtMs: Date.now(), phase: "analyzing", step: 1, preparingTools: new Map() };
        state.turnActivities.set(id, curAct);
      }
      curAct.phase = actIn.phase || curAct.phase;
      if (actIn.step) curAct.step = actIn.step;
      if (actIn.phase === "analyzing") {
        curAct.preparingTools.clear();
        curAct.toolName = null;
        curAct.detail = "";
        curAct.bashTail = "";
      } else if (actIn.phase === "tool_running") {
        curAct.preparingTools.clear();
        curAct.toolId = actIn.toolId || null;
        curAct.toolName = actIn.toolName || null;
        curAct.detail = actIn.detail || extractLiveToolDetail(actIn.toolName, actIn.input);
        curAct.bashTail = "";
      } else if (actIn.phase === "bash_output") {
        curAct.toolId = actIn.toolId || curAct.toolId;
        curAct.toolName = "Bash";
        if (actIn.line) curAct.bashTail = actIn.line;
      } else if (actIn.phase === "subagent_step") {
        curAct.subagentTitle = actIn.title || "Subagent";
        curAct.subagentStep = actIn.subagentStep || 1;
        curAct.detail = actIn.toolName
          ? `${actIn.toolName}${actIn.detail ? " · " + actIn.detail : ""}`
          : actIn.detail || "";
      } else if (actIn.phase === "tool_settled") {
        if (curAct.toolId === actIn.toolId) curAct.bashTail = "";
      }
      if (state.id === id) scheduleStreamRender();
      return;
    }
    const message = payload.message;
    if (message?.type === "stream_event") {
      let stream = state.streams.get(id);
      if (!stream) {
        stream = { text: "", thinking: "" };
        state.streams.set(id, stream);
      }
      let curAct = state.turnActivities.get(id);
      if (!curAct) {
        curAct = { startedAtMs: Date.now(), phase: "analyzing", step: 1, preparingTools: new Map() };
        state.turnActivities.set(id, curAct);
      }
      const event = message.event;
      if (event?.type === "message_start") {
        stream.text = "";
        stream.thinking = "";
        curAct.preparingTools.clear();
      }
      if (event?.type === "tool_preparing") {
        const tName = event.name || "Tool";
        curAct.phase = "preparing_tool";
        curAct.preparingTools.set(event.id || tName, {
          name: tName,
          bytes: event.total_bytes || 0,
          detail: extractLiveToolDetail(tName, event.arguments_preview || ""),
        });
      }
      if (event?.delta?.type === "text_delta")
        stream.text += event.delta.text || "";
      if (event?.delta?.type === "thinking_delta")
        stream.thinking += event.delta.thinking || "";
      if (state.id === id) scheduleStreamRender();
      return;
    }
    if (message?.type === "assistant") {
      state.streams.delete(id);
      const curAct = state.turnActivities.get(id);
      if (curAct) curAct.preparingTools.clear();
    }
    if (payload.type === "close" || payload.type === "error") {
      state.streams.delete(id);
      state.turnActivities.delete(id);
    }
    clearTimeout(refreshTimers.get(id));
    refreshTimers.set(
      id,
      setTimeout(async () => {
        try {
          await refreshSession(id);
          if (state.id === id) {
            renderTranscript();
            updateSendButton();
          }
        } catch (e) {
          toast(e.message, true);
        } finally {
          refreshTimers.delete(id);
        }
      }, 50),
    );
  });
  async function boot() {
    applyTheme();
    state.permission = localStorage.getItem("quixi.permission") || "default";
    document.body.dataset.platform = /Mac/.test(navigator.platform)
      ? "macos"
      : /Win/.test(navigator.platform)
        ? "windows"
        : "linux";
    try {
      await Promise.all([
        loadSessions(),
        loadProjects(),
        loadProviders(),
        Promise.resolve(rpc("CordisPlugins", "snapshot", []))
          .then((snap) => {
            if (snap && !snap.error) window.QuixiCordis?.syncFromHostSnapshot(snap);
          })
          .catch(() => {}),
      ]);
      state.folder = ""; // A new conversation has no implicit access to the source checkout.
      const path = decodeURIComponent(location.pathname.slice(1));
      navigate(path || "new", null, { replace: true });
      pollMcpInteractions();
      if (!state.providers.hasConfiguredProvider)
        toast("Welcome. Connect a provider to start your first task.");
    } catch (e) {
      root.replaceChildren(
        el(
          "div",
          { class: "page" },
          el("h1", {}, "Unable to open the workspace"),
          el("p", { class: "error-text" }, e.message),
          button("Try again", () => boot(), "primary"),
        ),
      );
    }
  }
  addEventListener("keydown", (e) => {
    const command = e.metaKey || e.ctrlKey;
    if (command && e.key.toLowerCase() === "f" && state.page === "chat") {
      e.preventDefault(); openConversationFind();
    } else if (command && e.key.toLowerCase() === "g" && conversationFind) {
      e.preventDefault(); stepConversationFind(e.shiftKey ? -1 : 1);
    } else if (command && e.key.toLowerCase() === "n") {
      e.preventDefault();
      saveDraft();state.project=null;state.folder="";navigate("new");
    } else if (command && e.key.toLowerCase() === "k") {
      e.preventDefault();
      navigate("search");
    } else if (command && e.key === ",") {
      e.preventDefault();
      navigate("settings");
    }
  });
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change", () =>
    applyTheme(),
  );
  // Refresh persisted state after returning from a background native window.
  addEventListener("focus", () => {
    if (state.sessions.length)
      loadSessions()
        .then(() => {
          if (state.page === "chat") openTranscript();
        })
        .catch(() => {});
  });
  function positionPopover(d, anchor) {
    d.classList.add("workflow-popover");
    function place() {
      const width=Math.min(450,innerWidth-32),height=d.getBoundingClientRect().height;
      d.style.left=Math.max(16,Math.min(anchor?.left ?? innerWidth/2-width/2,innerWidth-width-16))+"px";
      d.style.top=Math.max(16,Math.min(anchor?anchor.top-height-10:80,innerHeight-height-16))+"px";
    }
    place();requestAnimationFrame(place);
    const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(place):null;
    observer?.observe(d);window.addEventListener("resize",place);
    d.addEventListener("close",()=>{observer?.disconnect();window.removeEventListener("resize",place);},{once:true});
  }
  const workflowContext={deleteSession,deleteProject,state,el,button,ib,icon,select,field,dialog,formDialog,confirmDialog,toast,api,rpc,copy,navigate,header,empty,date,currentFolder,loadSchedules,loadProjects,loadSessions,loadArtifacts,render,renderPage,saveDraft,renderChips,sessionMenu,projectEditor,manageProjectFolders,scheduleEditor,artifactThumbnail};
  const cordisAppBridge={...workflowContext,session,service,plainBody,refreshSession,renderTranscript,forkConversationBranch,downloadSessionZip,openArtifact:(id)=>openArtifact(id),openWorkspaceFileInDock,contextDrawer,applyTheme,navBack,navForward,openConversationFind,queueFiles:(files)=>{const key=draftKey();const items=window.QuixiChat.queueFiles(files,()=>{if(draftKey()===key)renderChips();});state.attachments.push(...items);saveDraft();renderChips();},onSlotsChanged:()=>{if(document.getElementById("page-host"))render();}};
  window.QuixiCordis?.attachAppBridge(cordisAppBridge);
  const workspaceUI=window.QuixiWorkspace.create(workflowContext);
  const capabilityUI=window.QuixiCapabilityWorkflows.create({...workflowContext,plainBody,openExternal,getToolsData:()=>toolsData,reloadTools:()=>loadTools(),updateMcpConnections,advancedMcpEditor:()=>mcpEditor(),
    startSkill:async(skill,files)=>{saveDraft();navigate("new");state.attachments.push(...files.map(f=>({name:f.name||f.path||"SKILL.md",text:f.content||f.contents||""})));const input=document.getElementById("prompt");input.value=`Use the attached ${skill.name||skill.id} instructions to help me with: `+(input.value.trim()?"\n\n"+input.value:"");saveDraft();renderChips();input.focus();}});
  window.__quixi_confirm_quit_active_work__ = (summary) => {
    const parts = [];
    if (summary?.runningSessions) parts.push(`${summary.runningSessions} running conversation(s)`);
    if (summary?.pendingApprovals) parts.push(`${summary.pendingApprovals} pending approval(s)`);
    if (summary?.activeJobs) parts.push(`${summary.activeJobs} background job(s)`);
    if (summary?.armedSchedules) parts.push(`${summary.armedSchedules} scheduled task(s)`);
    confirmDialog(
      "Quit QuixiDesk?",
      `Active work will be interrupted (${parts.join(", ") || "in-progress work"}). Scheduled tasks also pause while QuixiDesk is closed.`,
      async () => {
        await fetch("/__eipc__/window-action", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "force_close" }),
        });
      },
      "Quit anyway",
    );
  };
  boot();
})();
