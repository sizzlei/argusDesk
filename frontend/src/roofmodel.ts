// The roof garden's multi-agent projects, rebuilt from their event stream.
// Moved over from ArgusClaude's screen (web/src/model.ts) with its logic
// unchanged: every change of a project arrives as an item, and the state of
// each project is computed from the items in order.

/** One change of a project (internal/claude/feed.Item). */
export type Item = {
  seq: number;
  id: string;
  runId: string;
  type: string;
  actor: string;
  role?: string;
  subject?: string;
  at: string;
  meta?: Record<string, unknown>;
  text?: string;
  cut?: boolean; // text was shortened by the core
};

/** Where the multi-agent part stands (internal/claude/app.Status). */
export type RoofStatus = {
  ready: boolean;
  error?: string;
  dbPath: string;
  claudeBin: string;
  running: boolean;
  runIds?: string[];
  agents: number;
  canStart: boolean;
  limit?: string;
  queued?: string[];
  chatting?: string[]; // chats writing an answer now
};

/** Something waiting for me (internal/claude/human.Request). */
export type PendingReq = { id: string; kind: 'gate' | 'ask'; runId: string; role: string; tool?: string; risk?: string; at: string };

/** How a role may use a group of tools (internal/claude/roles.Mode). */
export type ToolMode = 'allow' | 'gate' | 'deny';
/** One role of a team (internal/claude/roles.Role). */
export type RoofRole = { id: string; name: string; abbr: string; color: string; mission: string; model: string; tools: Record<string, ToolMode>; mcp?: Record<string, ToolMode>; onlySkills?: boolean; skills?: string[] };
/** A team template (internal/claude/roles.Template). */
export type RoofTemplate = { id: string; name: string; description: string; lead: string; roles: RoofRole[]; builtin?: boolean; modified?: boolean; version?: number; updatedAt?: string };
/** A row of a role's permission table (internal/claude/roles.ToolGroup). */
export type ToolGroup = { key: string; label: string; note: string; tools: string[]; noAllow: boolean };

/** The multi-agent settings (internal/claude/app.Settings). */
export type RoofSettings = {
  claudeBin: string;
  defaultModel: string;
  projectBudget: number;
  dailyLimit: number;
  gateWaitMinutes: number;
  budgetAction: 'stop' | 'warn';
  maxProjects: number;
  maxAgents: number;
  notifyGate: boolean;
  notifyAsk: boolean;
  autoWrite?: boolean; // file writes inside the work folder pass without asking
  safeShell?: boolean; // shell commands that only read pass without asking
  animation: string;
  neon: string;
};

/** A registered MCP server (internal/claude/mcpreg.Server). */
export type MCPTool = { name: string; description?: string; readOnly: boolean; destructive: boolean; risk: string };
export type MCPServer = {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  secrets?: string[];
  tools?: MCPTool[];
  testedAt?: string;
  lastError?: string;
  auth?: '' | 'oauth' | 'connector'; // oauth: Claude Code keeps the sign-in; connector: the Claude account's (claude.ai) connector
};

/** A project guideline (internal/claude/app.Guide): rules every member follows. */
export type Guide = { id: string; name: string; body: string; updatedAt?: string };
/** What a project starts from (internal/claude/app.ProjectSpec). */
export type ProjectSpec = { template: string; title: string; goal: string; model: string; dir: string; ticket: string; guide: string; auto?: boolean };
/** What a chat is opened with (internal/claude/app.ChatSpec). */
export type ChatSpec = { title: string; dir: string; model: string; onlySkills: boolean; skills: string[]; guide: string; mcp: string[]; kind?: string; readOnly?: boolean; auto?: boolean; ticket?: string; routine?: { at: string; prompt: string; save?: boolean; saveDir?: string; days?: number[] } };

/** One of my Claude Code skills (internal/claude/skills). */
export type SkillInfo = { name: string; title: string; description: string; files: number; modified: string; problem?: string };
export type SkillDetail = SkillInfo & { content: string; others: string[]; dir: string };
/** An earlier SKILL.md, kept when it was replaced. */
export type SkillVersion = { id: string; at: string; size: number; title: string };

// Phase 0 maps the HUD's "project" to a Run. Tasks arrive in Phase 1, so the
// flow strip shows the Run's milestones instead.

export type Call = { seq: number; at: string; tool: string; ok?: boolean };

export type AgentView = {
  role: string;
  name: string;
  abbr: string;
  color: string;
  state: string; // idle | thinking | tool | waiting | done | stopped
  model: string;
  lastTool?: string;
  tokens: number; // budget tokens: in + cache writes + out (cache reads left out)
  cacheRead: number;
  live: boolean; // tokens are a running estimate (agent still working)
  cost: number;
  calls: Call[];
  reported: boolean; // report_status succeeded
  exit?: string;
};

export type Step = { id: string; label: string; s: "done" | "run" | "block" | "q"; owner?: string };

export type TaskView = {
  code: string;
  owner: string;
  title: string;
  doneWhen: string;
  dependsOn: string[];
  status: "queued" | "running" | "done" | "blocked";
  summary?: string;
};

export type AskView = { id: string; role: string; question: string; options: string[]; at: string };

export type RunView = {
  id: string;
  title: string;
  template: string;
  lead: string;
  model: string;
  startedAt: string;
  lastAt: string;
  ended?: string; // done | error | canceled
  queued?: boolean; // waiting for a free slot, not started yet
  endNote?: string;
  roles: string[];
  agents: AgentView[];
  messages: Item[];
  gatesPending: Item[];
  asksPending: AskView[];
  lastGate?: Item;
  tokens: number;
  tokensLive: boolean;
  cost: number;
  budget?: { level: "warn" | "over"; used: number; limit: number; stopping: boolean };
  activity: number[]; // 10 buckets
  tasks: TaskView[];
  steps: Step[]; // tasks when there are any, otherwise run milestones
  pct: number;
  ticket?: string; // the Jira ticket it was handed over from (the cargo lift)
  guide?: string; // the guideline it followed, by name
  auto?: boolean; // under Claude Code's auto mode
  mcpIssues?: string[]; // MCP servers an agent could not use ("name · state"), from its start
  result?: string; // its final result: the lead's post to the board, or its last answer
  posted?: boolean; // the result went onto the ticket as an internal note
};

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
/** A tool's name without its MCP server ("mcp__claude_ai_Slack__slack_read_thread" → "slack_read_thread"). */
export const shortTool = (t: string) => (t.startsWith("mcp__") && t.indexOf("__", 5) > 0 ? t.slice(t.indexOf("__", 5) + 2) : t);

const ROLE: Record<string, { name: string; abbr: string; color: string }> = {
  lead: { name: "Lead", abbr: "LEAD", color: "#8b7cff" },
  researcher: { name: "Researcher", abbr: "RSCH", color: "#22d3ee" },
  writer: { name: "Writer", abbr: "WRTR", color: "#34d399" },
  coder: { name: "Coder", abbr: "CODE", color: "#f59e0b" },
  reviewer: { name: "Reviewer", abbr: "RVW", color: "#ff4d8d" },
};
export const roleInfo = (role: string) =>
  ROLE[role] ?? { name: role.charAt(0).toUpperCase() + role.slice(1), abbr: role.slice(0, 4).toUpperCase(), color: "#a3e635" };

export const RUN_COLOR: Record<string, string> = {
  live: "#38bdf8",
  queued: "#94a3b8",
  done: "#34d399",
  canceled: "#fbbf24",
  error: "#ff4d8d",
};
export const runStatus = (r: RunView) => r.ended ?? (r.queued ? "queued" : "live");
export const runStatusLabel: Record<string, string> = { live: "진행", queued: "대기", done: "완료", canceled: "중지", error: "오류" };

export const stateLabel: Record<string, string> = {
  idle: "차례 전",
  thinking: "생각 중",
  tool: "도구 사용",
  waiting: "답장 기다림",
  done: "완료",
  stopped: "멈춤",
};

// One item per seq, ordered by seq. Live events and history overlap at
// startup; seq is the identity.
export function merge(into: Map<number, Item>, items: Item[]): Map<number, Item> {
  const next = new Map(into);
  for (const it of items) next.set(it.seq, it);
  return new Map([...next.entries()].sort((a, b) => a[0] - b[0]));
}

type Acc = {
  view: RunView;
  info: Record<string, { name: string; abbr: string; color: string }>;
  byRole: Record<string, AgentView>;
  calls: Map<string, Call>;
  events: Item[];
  gateOpen: Map<string, Item>;
  askOpen: Map<string, AskView>;
  board?: string; // the lead's final post to the board
  leadFinal?: string; // the lead's last answer
};

export function buildRuns(items: Iterable<Item>): RunView[] {
  const runs = new Map<string, Acc>();
  const get = (it: Item) => {
    let r = runs.get(it.runId);
    if (!r) {
      r = {
        view: {
          id: it.runId, title: "", template: "", lead: "", model: "", startedAt: it.at, lastAt: it.at, roles: [], agents: [],
          messages: [], gatesPending: [], asksPending: [], tokens: 0, tokensLive: false, cost: 0, activity: [], tasks: [], steps: [], pct: 0,
        },
        info: {}, byRole: {}, calls: new Map(), events: [], gateOpen: new Map(), askOpen: new Map(),
      };
      runs.set(it.runId, r);
    }
    return r;
  };
  const agent = (r: Acc, role: string) => {
    if (!r.byRole[role]) {
      const info = r.info[role] ?? roleInfo(role);
      r.byRole[role] = { role, ...info, state: "idle", model: r.view.model, tokens: 0, cacheRead: 0, live: false, cost: 0, calls: [], reported: false };
    }
    return r.byRole[role];
  };

  for (const it of items) {
    if (!it.runId) continue;
    const r = get(it);
    const v = r.view;
    v.lastAt = it.at;
    r.events.push(it);
    const m = it.meta ?? {};
    const role = it.role ?? "";
    switch (it.type) {
      case "run.queued":
      case "run.started":
        if (it.type === "run.queued" && v.queued === false) break; // already started
        v.queued = it.type === "run.queued";
        v.startedAt = it.at;
        v.title = it.text ?? "";
        v.model = str(m.model);
        v.lead = str(m.lead);
        v.template = str(m.template);
        if (Array.isArray(m.members)) {
          for (const x of m.members as Record<string, unknown>[]) {
            const id = str(x.id);
            const base = roleInfo(id);
            r.info[id] = { name: str(x.name) || base.name, abbr: str(x.abbr) || base.abbr, color: str(x.color) || base.color };
          }
        }
        if (m.ticket) v.ticket = str(m.ticket);
        if (m.guide) v.guide = str(m.guide);
        if (m.auto) v.auto = true;
        v.roles = str(m.roles).split(",").filter(Boolean);
        v.roles.forEach((x) => agent(r, x));
        break;
      case "run.ended":
        v.ended = str(m.reason);
        v.endNote = it.text;
        break;
      case "message.sent":
        v.messages.push(it);
        if (str(m.to) === "board" && it.text) r.board = it.text;
        break;
      case "agent.output":
        if (m.final === true && role && role === v.lead && it.text) r.leadFinal = it.text;
        break;
      case "run.handoff":
        v.posted = true;
        break;
      case "agent.state": {
        if (m.mcp && typeof m.mcp === "object") {
          for (const [n, st] of Object.entries(m.mcp as Record<string, unknown>)) {
            const line = `${n} · ${str(st)}`;
            if (str(st) !== "connected" && !(v.mcpIssues ??= []).includes(line)) v.mcpIssues.push(line);
          }
        }
        if (!role) break;
        const a = agent(r, role);
        a.state = str(m.to);
        if (m.model) a.model = str(m.model);
        break;
      }
      case "tool.called": {
        if (!role) break;
        const a = agent(r, role);
        const c: Call = { seq: it.seq, at: it.at, tool: shortTool(str(m.tool)) };
        a.calls.push(c);
        a.lastTool = c.tool;
        if (it.subject) r.calls.set(it.subject, c);
        if (a.state !== "waiting") a.state = "tool";
        break;
      }
      case "tool.result": {
        const c = it.subject ? r.calls.get(it.subject) : undefined;
        if (c) c.ok = m.ok === true;
        if (!role) break;
        const a = agent(r, role);
        if (a.state === "tool") a.state = "thinking";
        if (m.ok === true && str(m.tool).endsWith("report_status")) a.reported = true;
        break;
      }
      case "agent.tokens": {
        if (!role) break;
        const a = agent(r, role);
        a.tokens = num(m.in) + num(m.cache_write) + num(m.out);
        a.cacheRead = num(m.cache_read);
        a.live = m.live === true;
        if (!a.live) a.cost = num(m.cost_usd);
        break;
      }
      case "run.budget":
        v.budget = { level: str(m.level) === "over" ? "over" : "warn", used: num(m.used), limit: num(m.budget), stopping: m.stopping === true };
        break;
      case "agent.exited":
        if (role) agent(r, role).exit = str(m.reason);
        break;
      case "task.planned": {
        let body: { title?: string; done_when?: string } = {};
        try { body = JSON.parse(it.text ?? "{}"); } catch { /* old or empty payload */ }
        v.tasks.push({
          code: str(m.code), owner: str(m.owner), title: body.title ?? "", doneWhen: body.done_when ?? "",
          dependsOn: Array.isArray(m.depends_on) ? (m.depends_on as unknown[]).map(str) : [], status: "queued",
        });
        break;
      }
      case "task.claimed": {
        const t = v.tasks.find((x) => x.code === str(m.code));
        if (t) t.status = "running";
        break;
      }
      case "task.status": {
        const t = v.tasks.find((x) => x.code === str(m.code));
        if (t) {
          t.status = str(m.to) === "blocked" ? "blocked" : "done";
          t.summary = it.text;
        }
        break;
      }
      case "gate.requested":
        if (it.subject) r.gateOpen.set(it.subject, it);
        break;
      case "gate.decided":
        if (it.subject) r.gateOpen.delete(it.subject);
        v.lastGate = it;
        break;
      case "user.asked": {
        let body: { question?: string; options?: string[] } = {};
        try { body = JSON.parse(it.text ?? "{}"); } catch { /* empty */ }
        if (it.subject) r.askOpen.set(it.subject, { id: it.subject, role, question: body.question ?? "", options: body.options ?? [], at: it.at });
        break;
      }
      case "user.answered":
        if (it.subject) r.askOpen.delete(it.subject);
        break;
    }
  }

  const out: RunView[] = [];
  for (const r of runs.values()) {
    const v = r.view;
    v.agents = (v.roles.length ? v.roles : Object.keys(r.byRole)).map((x) => agent(r, x));
    v.tokens = v.agents.reduce((s, a) => s + a.tokens, 0);
    v.tokensLive = !v.ended && v.agents.some((a) => a.live);
    v.cost = v.agents.reduce((s, a) => s + a.cost, 0);
    // A finished run cannot be waiting for anyone, even if its last events
    // were a request (the app was closed mid-run).
    v.gatesPending = v.ended ? [] : [...r.gateOpen.values()];
    v.asksPending = v.ended ? [] : [...r.askOpen.values()];
    v.activity = buckets(r.events, 10);
    v.steps = v.tasks.length ? taskSteps(v) : steps(v);
    v.pct = Math.round((v.steps.filter((s) => s.s === "done").length / v.steps.length) * 100);
    v.result = r.board ?? r.leadFinal;
    out.push(v);
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function buckets(events: Item[], n: number): number[] {
  const b = new Array(n).fill(0);
  if (events.length === 0) return b;
  const t0 = Date.parse(events[0].at);
  const span = Math.max(1, Date.parse(events[events.length - 1].at) - t0);
  for (const e of events) {
    const i = Math.min(n - 1, Math.floor(((Date.parse(e.at) - t0) / span) * n));
    b[i]++;
  }
  return b;
}

const TASK_STEP: Record<TaskView["status"], Step["s"]> = { done: "done", running: "run", blocked: "block", queued: "q" };

function taskSteps(v: RunView): Step[] {
  return v.tasks.map((t) => ({ id: t.code, label: t.title, s: TASK_STEP[t.status], owner: t.owner }));
}

// One short line for the project list: what is happening right now.
export function nowLine(v: RunView, queuePos = 0): string {
  if (v.queued && !v.ended) return queuePos ? `대기 ${queuePos}번째 · 자리가 나면 시작` : "자리가 나면 시작";
  const b = v.budget;
  const bTok = b ? `${kTok(b.used)}/${kTok(b.limit)}` : "";
  if (v.ended) {
    if (b?.level === "over" && b.stopping) return `예산 초과로 멈춤 · ${bTok}`;
    return v.endNote ? v.endNote : v.tasks.length ? `${tasksDone(v)}/${v.tasks.length} Task 끝냄` : "";
  }
  const wait = [v.gatesPending.length && `승인 ${v.gatesPending.length}`, v.asksPending.length && `질문 ${v.asksPending.length}`].filter(Boolean);
  if (wait.length) return `${wait.join(" · ")} 기다림`;
  if (b?.level === "over") return b.stopping ? `예산 초과 · 멈추는 중` : `예산 초과 · 계속 진행 · ${bTok}`;
  if (b?.level === "warn") return `예산 ${Math.round((v.tokens / b.limit) * 100)}% 사용 · ${kTok(v.tokens)}/${kTok(b.limit)}`;
  const running = v.tasks.find((t) => t.status === "running");
  if (running) return `${running.code} ${running.title}`;
  const busy = v.agents.find((a) => a.state === "tool" || a.state === "thinking");
  if (busy) return `${busy.name} ${busy.state === "tool" && busy.lastTool ? busy.lastTool : stateLabel[busy.state]}`;
  return v.agents.length ? "팀원 답장 기다림" : "시작 중";
}

export const tasksDone = (v: RunView) => v.tasks.filter((t) => t.status === "done").length;
export const currentTask = (v: RunView, role: string) =>
  v.tasks.find((t) => t.owner === role && t.status === "running") ??
  v.tasks.find((t) => t.owner === role && t.status === "blocked");

function steps(v: RunView): Step[] {
  const live = !v.ended;
  const lead = v.lead || v.roles[0] || "";
  const others = v.agents.filter((a) => a.role !== lead).map((a) => a.role);
  const pairs = v.messages.map((m) => [str(m.meta?.from), str(m.meta?.to)]);
  const assigned = others.every((o) => pairs.some(([f, t]) => f === lead && t === o));
  const answered = others.every((o) => pairs.some(([f, t]) => f === o && t === lead));
  const connected = v.agents.length > 0 && v.agents.every((a) => a.state !== "idle");
  const reported = v.agents.length > 0 && v.agents.every((a) => a.reported);
  const marks: [string, string, boolean][] = [
    ["S1", v.queued ? "자리 대기" : "Run 시작", !v.queued],
    ["S2", "에이전트 연결", connected],
    ["S3", "일 나눔", assigned],
    ["S4", "결과 수신", answered],
    ["S5", "완료 보고", reported],
    ["S6", "종료", !!v.ended],
  ];
  let current = false;
  return marks.map(([id, label, done]): Step => {
    if (done) return { id, label, s: "done" };
    if (!current) {
      current = true;
      if (v.ended === "error" || v.ended === "canceled") return { id, label, s: "block" };
      if (live) return { id, label, s: "run" };
    }
    return { id, label, s: "q" };
  });
}

export const waitingCount = (v: RunView) => v.gatesPending.length + v.asksPending.length;

// What a gated call will do, for the approval card.
// What an approval will do, in full: the person approving must see all of
// it, so nothing is clipped here (the pop-up scrolls).
export function gatePreview(g: Item): { label: string; body: string; cut: boolean } {
  const m = g.meta ?? {};
  const tool = str(m.tool);
  const cut = !!g.cut;
  let input: Record<string, unknown> | null = null;
  try { input = JSON.parse(g.text ?? "{}"); } catch { /* not JSON, or cut */ }
  if (!input) return { label: "입력", body: g.text ?? "", cut };
  const diff = (o: unknown, n: unknown) =>
    [...str(o).split("\n").map((l) => "- " + l), ...str(n).split("\n").map((l) => "+ " + l)].join("\n");
  switch (tool) {
    case "Bash":
      return { label: "실행할 명령", body: str(input.command), cut };
    case "Write":
      return { label: str(input.file_path), body: str(input.content), cut };
    case "Edit":
      return { label: str(input.file_path), body: diff(input.old_string, input.new_string), cut };
    case "MultiEdit": {
      const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
      return { label: str(input.file_path), body: edits.map((e, i) => `@@ 수정 ${i + 1}/${edits.length}\n${diff(e.old_string, e.new_string)}`).join("\n\n"), cut };
    }
    case "Read":
    case "Glob":
    case "Grep":
      return { label: "경로", body: str(input.file_path || input.path || input.pattern), cut };
  }
  return { label: "입력", body: JSON.stringify(input, null, 2), cut };
}

const pad = (n: number) => String(n).padStart(2, "0");
export function clock(at: string, seconds = false) {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? ":" + pad(d.getSeconds()) : ""}`;
}

export function elapsed(from: string, to: string | number) {
  const ms = Math.max(0, (typeof to === "number" ? to : Date.parse(to)) - Date.parse(from));
  const s = Math.floor(ms / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export const kTok = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));


// ---- what the roof garden draws ----------------------------------------------

/** Band colours for roles, in order: the lead first (ArgusDesk's tag colours, not the old neon). */
const ROLE_TAGS = ['navy', 'teal', 'orange', 'pink', 'green', 'purple', 'blue', 'yellow'] as const;

export type BeeState = 'think' | 'tool' | 'wait' | 'idle';
const BEE: Record<string, BeeState> = { thinking: 'think', tool: 'tool', waiting: 'wait' };
const TASK_STATE: Record<TaskView['status'], 'planned' | 'running' | 'done' | 'blocked'> = { queued: 'planned', running: 'running', done: 'done', blocked: 'blocked' };

/** One project as the roof draws it: a hive, its bees and flowers. */
export interface HiveView {
  id: string;
  name: string;
  template: string;
  agents: { role: string; name: string; short: string; colour: (typeof ROLE_TAGS)[number]; lead: boolean; state: BeeState; task?: number }[];
  tasks: { code: string; title: string; state: 'planned' | 'running' | 'done' | 'blocked'; role: string }[];
  budget: number; // 0..1 of the project budget used
  gate?: { id: string; tool: string; label: string; body: string; by: string; cut: boolean; risk: string };
  waiting: number; // approvals and questions waiting for me
  ask?: AskView;
  run: RunView;
}

/** The hives: running projects (newest last), the queue, and those that finished. */
export function hivesOf(runs: RunView[], projectBudget: number): { live: HiveView[]; queued: RunView[]; done: RunView[] } {
  const live: HiveView[] = [];
  const queued: RunView[] = [];
  const done: RunView[] = [];
  for (const v of [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    if (v.ended) {
      done.push(v);
      continue;
    }
    if (v.queued) {
      queued.push(v);
      continue;
    }
    const order = [v.lead, ...v.agents.map((a) => a.role).filter((r) => r !== v.lead)].filter(Boolean);
    const g = v.gatesPending[0];
    const pv = g ? gatePreview(g) : null;
    live.push({
      id: v.id,
      name: v.title || '이름 없는 프로젝트',
      template: v.template,
      agents: v.agents.map((a) => {
        const t = currentTask(v, a.role);
        return {
          role: a.role,
          name: a.name,
          short: a.abbr,
          colour: ROLE_TAGS[Math.max(0, order.indexOf(a.role)) % ROLE_TAGS.length],
          lead: a.role === v.lead,
          state: v.asksPending.some((q) => q.role === a.role) || v.gatesPending.some((x) => x.role === a.role) ? 'wait' : BEE[a.state] ?? 'idle',
          task: t ? v.tasks.indexOf(t) : undefined,
        };
      }),
      tasks: v.tasks.map((t) => ({ code: t.code, title: t.title, state: TASK_STATE[t.status], role: t.owner })),
      budget: projectBudget > 0 ? Math.min(1, v.tokens / projectBudget) : 0,
      gate: g && pv ? { id: g.subject ?? String(g.seq), tool: shortTool(str(g.meta?.tool)), label: pv.label, body: pv.body, by: v.agents.find((a) => a.role === g.role)?.name ?? roleInfo(g.role ?? '').name, cut: pv.cut, risk: str(g.meta?.risk) } : undefined,
      waiting: v.gatesPending.length + v.asksPending.length,
      ask: v.asksPending[0],
      run: v,
    });
  }
  return { live, queued, done: done.reverse() };
}
