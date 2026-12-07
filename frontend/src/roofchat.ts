// The roof garden's 1:1 chats: one Claude Code session continued turn by
// turn (internal/claude/app/chat.go). Each chat is a planter with a
// gardener; clicking it opens this window. Writing files and running
// commands wait for my approval, here in the window.

import type { Backend } from './backend';
import { type Item, type PendingReq, clock, gatePreview, shortTool } from './roofmodel';
import { confirmAction, errText, h, toast } from './ui';
import { skillPicker } from './roofskills';
import { guidePicker, keepGuide, openGuides } from './roofguides';
import { dayLabel, markJobSeen } from './roofjobs';
import { markdown } from './md';
import { approvalPicker } from './roofapproval';
import { type LiftTicket, liftOfChat, openHandoff, ticketGoal } from './roofticket';

/** Chat ids start with this (app.ChatPrefix); projects never do. */
export const CHAT = 'chat_';
export const isChat = (runId: string) => runId.startsWith(CHAT);

export type ChatLine = { who: 'me' | 'auto' | 'bot' | 'tool' | 'note'; text: string; at: string };
/** A message a chat sends itself every day (app.Routine). */
export type Routine = { at: string; prompt: string; save?: boolean; saveDir?: string; days?: number[] };
export type ChatGate = { id: string; tool: string; label: string; body: string; cut: boolean; risk: string };

export interface ChatView {
  id: string;
  title: string;
  dir: string;
  scratch: boolean; // its own empty folder
  onlySkills: boolean; // only the picked skills, not every personal one
  guide: string; // the guideline's name ('' = none)
  skills: string[];
  mcp: string[]; // antenna servers it may use
  kind: string; // 'job' (a repeated job, a binder by the printer; 'slack' for the first Slack summaries)
  readOnly: boolean; // only reads: anything else is refused without asking
  auto: boolean; // under Claude Code's auto mode
  routine?: Routine; // sent by itself once a day
  ticket?: string; // the Jira ticket it was handed over from (the cargo lift)
  posted?: boolean; // an answer went onto the ticket as an internal note
  ranDay: string; // the day the routine last ran (YYYY-MM-DD)
  model: string;
  startedAt: string;
  lastAt: string;
  lines: ChatLine[];
  busy: boolean; // writing an answer now
  state: 'think' | 'tool' | 'wait' | 'idle';
  tool?: string; // the tool at work
  tokens: number;
  gate?: ChatGate; // an approval waiting for me
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const list = (v: unknown) => (Array.isArray(v) ? v.map(str) : []);
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
const NEW = '새 대화';

/** The open chats, oldest first. `pending` keeps only the approvals still waiting. */
export function chatsOf(items: Iterable<Item>, pending: PendingReq[]): ChatView[] {
  const open = new Set(pending.map((p) => p.id));
  const chats = new Map<string, ChatView & { use: Map<string, number> }>();
  const gates = new Map<string, Item>();
  for (const it of items) {
    if (!isChat(it.runId)) continue;
    if (it.type === 'chat.started') {
      chats.set(it.runId, { id: it.runId, title: it.text || NEW, dir: str(it.meta?.dir), scratch: !!it.meta?.scratch, onlySkills: !!it.meta?.onlySkills, guide: str(it.meta?.guide), skills: list(it.meta?.skills), mcp: list(it.meta?.mcp), kind: str(it.meta?.kind), readOnly: !!it.meta?.readOnly || it.meta?.kind === 'slack', auto: !!it.meta?.auto, ticket: str(it.meta?.ticket) || undefined, ranDay: '', model: str(it.meta?.model), startedAt: it.at, lastAt: it.at, lines: [], busy: false, state: 'idle', tokens: 0, use: new Map() });
      continue;
    }
    const c = chats.get(it.runId);
    if (!c) continue;
    if (it.type === 'chat.ended') {
      chats.delete(it.runId);
      continue;
    }
    if (it.type === 'run.handoff') {
      c.posted = true;
      c.lines.push({ who: 'note', text: `${c.ticket ?? '티켓'}에 결과 메모를 올렸습니다`, at: it.at });
      continue;
    }
    if (it.type !== 'chat.routine' && it.type !== 'chat.saved') c.lastAt = it.at;
    const last = c.lines[c.lines.length - 1];
    switch (it.type) {
      case 'chat.routine':
        c.routine = it.meta?.off || !it.text ? undefined : { at: str(it.meta?.at), prompt: it.text, save: !!it.meta?.save, saveDir: str(it.meta?.saveDir), days: Array.isArray(it.meta?.days) ? (it.meta.days as unknown[]).map(Number) : [] };
        break;
      case 'chat.saved':
        c.lines.push({ who: 'note', text: it.meta?.path ? `요약을 파일로 저장했습니다 · ${str(it.meta.path).split(/[\\/]/).pop()}` : `요약을 저장하지 못했습니다 · ${str(it.meta?.error)}`, at: it.at });
        break;
      case 'chat.turn':
        if (it.meta?.state === 'start') {
          c.busy = true;
          c.state = 'think';
          c.tool = undefined;
          const day = str(it.meta?.routine);
          if (day) c.ranDay = day;
          c.lines.push({ who: day ? 'auto' : 'me', text: it.text ?? '', at: it.at });
          if (c.title === NEW && it.text && !day) c.title = it.text.split('\n')[0].slice(0, 40);
        } else {
          c.busy = false;
          c.state = 'idle';
          c.tool = undefined;
          const why = str(it.meta?.reason);
          if (why === 'canceled') c.lines.push({ who: 'note', text: it.text || '답을 멈췄습니다', at: it.at });
          else if (why === 'error') c.lines.push({ who: 'note', text: it.text ? `오류 · ${it.text}` : '답을 쓰지 못했습니다', at: it.at });
        }
        break;
      case 'agent.output':
        // the final answer repeats the last text when nothing came after it
        if (it.meta?.final && last?.who === 'bot' && last.text === it.text) break;
        if (it.text) c.lines.push({ who: 'bot', text: it.text, at: it.at });
        break;
      case 'agent.state':
        if (c.busy) c.state = it.meta?.to === 'tool' ? 'tool' : it.meta?.to === 'waiting' ? 'wait' : 'think';
        break;
      case 'tool.called': {
        const tool = shortTool(str(it.meta?.tool));
        c.tool = tool;
        if (c.busy) c.state = 'tool';
        if (last?.who === 'tool') {
          const parts = last.text.split(' · ');
          const end = parts[parts.length - 1].match(/^(.*?)(?: ×(\d+))?$/)!;
          if (end[1] === tool) parts[parts.length - 1] = `${tool} ×${Number(end[2] ?? 1) + 1}`; // the same tool again
          else parts.push(tool);
          last.text = parts.join(' · ');
        }
        else c.lines.push({ who: 'tool', text: tool, at: it.at });
        break;
      }
      case 'gate.requested':
        gates.set(it.runId, it);
        break;
      case 'gate.decided': {
        const ok = it.meta?.decision === 'approved';
        if (it.meta?.by === 'human') c.lines.push({ who: 'note', text: `${ok ? '승인했습니다' : '반려했습니다'}${it.text ? ` · ${it.text}` : ''}`, at: it.at });
        if (gates.get(it.runId)?.subject === it.subject) gates.delete(it.runId);
        break;
      }
      case 'agent.tokens':
        // live estimates of a turn are replaced by its exit report; turns add up
        c.use.set(it.actor, num(it.meta?.in) + num(it.meta?.cache_write) + num(it.meta?.out));
        break;
    }
  }
  const out: ChatView[] = [];
  for (const { use, ...c } of chats.values()) {
    c.tokens = [...use.values()].reduce((a, b) => a + b, 0);
    const g = gates.get(c.id);
    if (g && open.has(g.subject ?? '')) {
      const pv = gatePreview(g);
      c.gate = { id: g.subject ?? '', tool: shortTool(str(g.meta?.tool)), label: pv.label, body: pv.body, cut: pv.cut, risk: str(g.meta?.risk) };
      c.state = 'wait';
    }
    out.push(c);
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** Today, local, as YYYY-MM-DD (the day a routine ran). */
export function today(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const folderName = (c: ChatView) => (c.scratch ? '폴더 없음' : c.dir.split(/[\\/]/).filter(Boolean).pop() ?? c.dir);

// ---- starting one ---------------------------------------------------------------------

const MODELS: [string, string][] = [
  ['', '설정의 기본 모델'],
  ['sonnet', 'Sonnet'],
  ['opus', 'Opus'],
  ['haiku', 'Haiku'],
];

/**
 * Asks for a title, a folder (optional) and a model. `started` is told the id.
 * With a ticket (the cargo lift) the chat starts with the ticket and what to do.
 */
export function openNewChat(backend: Backend, started: (id: string) => void, ticket?: LiftTicket) {
  const dlg = h('dialog', { class: 'confirm roof-new' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const title = h('input', { id: 'nc-title', type: 'text', maxlength: '60', placeholder: '비워 두면 첫 메시지가 이름이 됩니다' }) as HTMLInputElement;
  if (ticket) title.value = ticket.title.slice(0, 60);
  const todo = h('textarea', { id: 'nc-todo', rows: '4', placeholder: '이 티켓에서 할 일. 예: 실행 계획을 보고 인덱스 후보와 위험을 정리' }) as HTMLTextAreaElement;
  let dir = '';
  const where = h('span', { class: 'quiet rn-dir' }, '폴더 없이 대화합니다');
  const pick = h('button', { type: 'button' }, '폴더 고르기') as HTMLButtonElement;
  const drop = h('button', { type: 'button', hidden: true }, '폴더 빼기') as HTMLButtonElement;
  const model = h('select', { id: 'nc-model' }, ...MODELS.map(([v, n]) => h('option', { value: v }, n))) as HTMLSelectElement;
  let only = false;
  let picked: string[] = [];
  const skillsBox = h('div', {}, h('p', { class: 'quiet' }, '스킬을 읽는 중…'));
  void backend.roofSkills().then(
    (list) => skillsBox.replaceChildren(skillPicker(list, false, [], (o, p) => ((only = o), (picked = p)), 'nc-skills')),
    (e) => skillsBox.replaceChildren(h('p', { class: 'error' }, `스킬을 읽지 못했습니다: ${errText(e)}`)),
  );
  const guide = guidePicker(backend, 'nc-guide');
  const approval = approvalPicker('nc-approval');
  // the antenna's servers: tools whose names only read run without asking
  let mcp: string[] = [];
  const mcpBox = h('div', { class: 'nc-mcp' }, h('p', { class: 'quiet' }, '통신 랙을 읽는 중…'));
  void backend.roofMCPServers().then(
    (list) =>
      mcpBox.replaceChildren(
        list.length
          ? h('div', { class: 'rn-checks' }, ...list.map((x) => h('label', { class: 'rn-check' }, h('input', { type: 'checkbox', value: x.id, onchange: (e: Event) => ((mcp = (e.target as HTMLInputElement).checked ? [...mcp, x.id] : mcp.filter((m) => m !== x.id)), undefined) }), ` ${x.name}`)))
          : h('p', { class: 'quiet' }, '통신 랙에 등록한 서버가 없습니다.'),
      ),
    () => mcpBox.replaceChildren(h('p', { class: 'quiet' }, '통신 랙을 읽지 못했습니다.')),
  );
  // a message it sends itself every day
  const daily = h('input', { type: 'checkbox', id: 'nc-daily' }) as HTMLInputElement;
  const at = h('input', { type: 'time', value: '09:00', 'aria-label': '매일 보낼 시각' }) as HTMLInputElement;
  const prompt = h('textarea', { rows: '3', placeholder: '매일 보낼 내용. {어제}는 전날(월요일엔 금~일)로 바뀝니다.', 'aria-label': '매일 보낼 내용' }) as HTMLTextAreaElement;
  const dailyBox = h('div', { class: 'nc-daily', hidden: true }, h('div', { class: 'rn-row' }, at, h('span', { class: 'quiet' }, '앱이 켜져 있으면 그 시각 뒤 첫 기회에 하루 한 번 보냅니다.')), prompt);
  daily.addEventListener('change', () => (dailyBox.hidden = !daily.checked));
  const error = h('p', { class: 'error', hidden: true });
  const go = h('button', { class: 'primary', disabled: !!ticket || undefined }, '대화 시작') as HTMLButtonElement;
  todo.addEventListener('input', () => (go.disabled = !todo.value.trim()));
  pick.addEventListener('click', async () => {
    const chosen = await backend.chooseFolder('대화에서 다룰 폴더').catch(() => '');
    if (!chosen) return;
    dir = chosen;
    where.textContent = chosen;
    drop.hidden = false;
  });
  drop.addEventListener('click', () => {
    dir = '';
    where.textContent = '폴더 없이 대화합니다';
    drop.hidden = true;
  });
  go.addEventListener('click', async () => {
    go.disabled = true;
    error.hidden = true;
    try {
      const routine = !ticket && daily.checked ? { at: at.value, prompt: prompt.value.trim() } : undefined;
      const id = await backend.roofChatOpen({ title: title.value.trim(), dir, model: model.value, onlySkills: only, skills: picked, guide: guide.sel.value, mcp, routine, auto: approval.auto(), ...(ticket ? { ticket: ticket.key } : {}) });
      keepGuide(guide.sel.value);
      if (ticket) await backend.roofChatSend(id, ticketGoal(ticket.context, todo.value));
      close();
      started(id);
    } catch (e) {
      error.textContent = errText(e);
      error.hidden = false;
      go.disabled = false;
    }
  });
  dlg.append(h('h3', {}, ticket ? `화물 리프트 · ${ticket.key} · 1:1 대화` : '새 대화'));
  if (ticket)
    dlg.append(
      h('p', { class: 'quiet' }, '티켓 내용과 할 일을 첫 메시지로 보냅니다. 답을 보며 이어서 묻고, 마음에 드는 답을 내부 메모 초안으로 올립니다.'),
      h('details', { class: 'rn-ticket' }, h('summary', {}, '넘길 티켓 내용 (요약 · 설명 · 필드, 댓글과 첨부는 빼고)'), h('pre', { class: 'roof-pre' }, ticket.context)),
      h('label', { for: 'nc-todo' }, '할 일'),
      todo,
    );
  dlg.append(
    h('label', { for: 'nc-title' }, '이름'),
    title,
    h('label', {}, '폴더'),
    h('div', { class: 'rn-row' }, pick, drop, where),
    h('p', { class: 'quiet' }, '폴더를 고르면 그 안의 파일을 읽고 고칠 수 있습니다. 폴더가 없으면 빈 작업 폴더에서 대화합니다.'),
    h('label', { for: 'nc-approval' }, '승인 방식'),
    approval.sel,
    approval.note,
    h('label', { for: 'nc-model' }, '모델'),
    model,
    h('label', { for: 'nc-guide' }, '지침'),
    h('div', { class: 'rn-row' }, guide.sel, h('button', { type: 'button', onclick: () => void openGuides(backend, () => void guide.reload()) }, '지침 관리')),
    h('label', {}, '스킬'),
    skillsBox,
    h('label', {}, 'MCP 서버'),
    mcpBox,
    error,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '취소'), go),
  );
  if (!ticket) error.before(h('label', { class: 'rn-check' }, daily, ' 매일 정해진 시각에 스스로 보내기'), dailyBox);
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  (ticket ? todo : title).focus();
}

// ---- the chat window ---------------------------------------------------------------------

let win: { id: string; update: (c: ChatView | undefined) => void } | null = null;

/** The chat whose window is open ('' = none). */
export const openChatId = () => win?.id ?? '';

/** Gives the open window the latest state (called on every roof redraw). */
export function refreshChat(chats: ChatView[]) {
  if (win) win.update(chats.find((c) => c.id === win?.id));
}

/** Opens the window of one chat. */
export function openChat(backend: Backend, chats: ChatView[], id: string) {
  const first = chats.find((c) => c.id === id);
  if (!first) return;
  document.querySelector('dialog.roof-chat')?.remove();
  const dlg = h('dialog', { class: 'confirm roof-chat' }) as HTMLDialogElement;
  const close = () => {
    win = null;
    dlg.close();
    dlg.remove();
  };
  const head = h('h3', {});
  const meta = h('p', { class: 'quiet' });
  const log = h('div', { class: 'rc-log', role: 'log', 'aria-live': 'polite' });
  const gate = h('div', {});
  const state = h('p', { class: 'quiet rc-state' });
  const text = h('textarea', { rows: '3', placeholder: '메시지 (Enter 보내기 · Shift+Enter 줄바꿈)', 'aria-label': '메시지' }) as HTMLTextAreaElement;
  const send = h('button', { class: 'primary' }, '보내기') as HTMLButtonElement;
  const stop = h('button', {}, '멈추기') as HTMLButtonElement;
  const end = h('button', { class: 'danger rt-left-btn' }, '대화 닫기') as HTMLButtonElement;
  const error = h('p', { class: 'error', hidden: true });
  // the daily message: when, and a button to get today's now
  const rAt = h('input', { type: 'time', 'aria-label': '매일 보낼 시각' }) as HTMLInputElement;
  const rDays = h('b', {}, '매일');
  const rSaveAt = h('button', { type: 'button' }, '시각 바꾸기') as HTMLButtonElement;
  const rNow = h('button', { type: 'button', class: 'primary', title: '정한 시각을 기다리지 않고 지금 보냅니다. 오늘 몫으로 칩니다.' }, '지금 받기') as HTMLButtonElement;
  const rOff = h('button', { type: 'button' }, '끄기') as HTMLButtonElement;
  const rSave = h('input', { type: 'checkbox', 'aria-label': '요약을 md 파일로 저장' }) as HTMLInputElement;
  const rFolder = h('button', { type: 'button', class: 'link', title: '저장 폴더 열기' }, '폴더') as HTMLButtonElement;
  const rNote = h('span', { class: 'quiet' });
  const routineBar = h('div', { class: 'rc-routine', hidden: true }, rDays, rAt, rSaveAt, rNote, h('span', { class: 'rc-gap' }), h('label', { class: 'rc-save', title: '답을 기간과 함께 Markdown 파일로 남깁니다' }, rSave, ' md로 저장'), rFolder, rNow, rOff);
  // a ticket's chat: its latest answer goes back as an internal note
  const tKey = h('b', {});
  const tNote = h('span', { class: 'quiet' });
  const tPost = h('button', { type: 'button', class: 'primary' }, '결과 메모 올리기') as HTMLButtonElement;
  tPost.addEventListener('click', () => {
    const l = liftOfChat(cur);
    if (l.ready) openHandoff(backend, l, () => toast(`${l.ticket}에 결과 메모를 올렸습니다.`));
  });
  const ticketBar = h('div', { class: 'rc-routine', hidden: true }, h('span', {}, '티켓 '), tKey, tNote, h('span', { class: 'rc-gap' }), tPost);
  let cur = first;
  let shown = -1; // lines drawn
  let gateId = '';

  const fail = (e: unknown) => {
    error.textContent = errText(e);
    error.hidden = false;
  };
  const submit = async () => {
    const t = text.value.trim();
    if (!t || cur.busy) return;
    send.disabled = true;
    error.hidden = true;
    try {
      await backend.roofChatSend(cur.id, t);
      text.value = '';
    } catch (e) {
      fail(e);
    }
    send.disabled = cur.busy;
  };
  send.addEventListener('click', () => void submit());
  rSaveAt.addEventListener('click', async () => {
    if (!cur.routine) return;
    error.hidden = true;
    await backend.roofChatSetRoutine(cur.id, { ...cur.routine, at: rAt.value }).catch(fail);
  });
  rSave.addEventListener('change', async () => {
    if (!cur.routine) return;
    error.hidden = true;
    await backend.roofChatSetRoutine(cur.id, { ...cur.routine, save: rSave.checked }).catch(fail);
  });
  rFolder.addEventListener('click', () => void backend.roofChatOpenSaved(cur.id).catch(fail));
  rNow.addEventListener('click', async () => {
    rNow.disabled = true;
    error.hidden = true;
    await backend.roofChatRunRoutine(cur.id).catch(fail);
  });
  rOff.addEventListener('click', async () => {
    if (!(await confirmAction('매일 보내기 끄기', `"${cur.title}"이(가) 더는 스스로 보내지 않습니다. 대화는 그대로 남습니다.`, '끄기'))) return;
    await backend.roofChatSetRoutine(cur.id, null).catch(fail);
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  });
  stop.addEventListener('click', async () => {
    stop.disabled = true;
    await backend.roofChatStop(cur.id).catch(fail);
  });
  end.addEventListener('click', async () => {
    const what = cur.scratch ? '대화와 대화용 빈 폴더를 지웁니다.' : `고른 폴더(${folderName(cur)})는 그대로 둡니다.`;
    if (!(await confirmAction('대화 닫기', `"${cur.title}"을(를) 닫을까요? 다시 이어 갈 수 없습니다. ${what}`, '닫기', true))) return;
    try {
      await backend.roofChatEnd(cur.id);
      close();
    } catch (e) {
      fail(e);
    }
  });

  const update = (c: ChatView | undefined) => {
    if (!c) return close(); // closed elsewhere
    cur = c;
    head.textContent = c.title;
    meta.textContent = `${c.scratch ? '폴더 없음' : c.dir} · ${c.model || '기본 모델'} · ${c.onlySkills ? (c.skills.length ? `스킬 ${c.skills.join(', ')}` : '스킬 없음') : '내 스킬 모두'}${c.guide ? ` · 지침 ${c.guide}` : ''}${c.mcp.length ? ` · MCP ${c.mcp.join(', ')}` : ''}${c.readOnly ? ' · 읽기 전용(승인 없이 읽기만)' : c.auto ? ` · Auto 승인${c.mcp.length ? '(MCP 도구는 직접 승인)' : ''}` : ''} · ${clock(c.startedAt)} 시작 · ${Math.round(c.tokens / 1000)}k 토큰`;
    // only new lines are added, so a selection or the scroll is not lost
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    if (c.lines.length < shown || (shown <= 0 && c.lines.length)) {
      log.replaceChildren();
      shown = 0;
    }
    for (let i = Math.max(0, shown - 1); i < c.lines.length; i++) {
      const l = c.lines[i];
      const el = h('div', { class: `rc-line ${l.who}` }, l.who === 'me' || l.who === 'bot' || l.who === 'auto' ? h('span', { class: 'rc-at' }, clock(l.at)) : null, l.who === 'bot' ? h('div', { class: 'rc-text' }, markdown(l.text, (u) => backend.openUrl(u))) : h('div', { class: 'rc-text' }, l.text));
      if (i < shown) log.lastElementChild?.replaceWith(el); // the last line may have grown (tools)
      else log.append(el);
    }
    shown = c.lines.length;
    if (!c.lines.length) log.replaceChildren(h('p', { class: 'quiet rc-empty' }, '무엇이든 물어보세요. 답은 이 창에 이어서 쌓입니다.'));
    if (near || shown <= 1) log.scrollTop = log.scrollHeight;
    // the approval in full: what will be written or run
    if (c.gate?.id !== gateId) {
      gateId = c.gate?.id ?? '';
      if (!c.gate) gate.replaceChildren();
      else {
        const g = c.gate;
        const note = h('input', { type: 'text', placeholder: '반려할 때 남길 말 (선택)' }) as HTMLInputElement;
        const yes = h('button', { class: 'primary' }, '승인') as HTMLButtonElement;
        const no = h('button', {}, '반려') as HTMLButtonElement;
        const always = h('button', { title: `이 대화를 닫을 때까지 ${g.tool}을(를) 묻지 않습니다. 폴더 밖은 여전히 막힙니다.` }, `승인 · ${g.tool} 계속 허용`) as HTMLButtonElement;
        const decide = (ok: boolean, b: HTMLButtonElement, keep = false) => {
          b.disabled = true;
          void backend.roofDecide(g.id, ok, ok ? '' : note.value.trim(), keep).catch((e) => (fail(e), (b.disabled = false)));
        };
        yes.onclick = () => decide(true, yes);
        always.onclick = () => decide(true, always, true);
        no.onclick = () => decide(false, no);
        gate.replaceChildren(h('div', { class: 'roof-gate' }, h('b', {}, `승인 요청 · ${g.tool}`), h('span', { class: 'quiet rg-label', title: g.label }, g.label), h('pre', { class: 'roof-pre' }, g.body + (g.cut ? '\n…(잘림)' : '')), note, h('div', { class: 'buttons' }, ...(g.risk === 'high' ? [yes, no] : [yes, always, no]))));
      }
    }
    if (c.routine && c.ranDay && !c.busy) markJobSeen(c.id, c.ranDay); // its result read here
    routineBar.hidden = !c.routine;
    if (c.routine) {
      if (document.activeElement !== rAt) rAt.value = c.routine.at;
      rNote.textContent = c.ranDay === today() ? '오늘 받음' : '오늘 아직';
      rNow.disabled = c.busy;
      rNow.textContent = c.kind === 'slack' ? '지금 요약하기' : '지금 실행';
      rNow.title = '지난 실행 뒤부터 지금까지를 바로 실행합니다. 오늘 몫으로 칩니다.';
      rDays.textContent = dayLabel(c.routine.days);
      rSave.checked = !!c.routine.save;
      rFolder.hidden = !c.routine.save;
    }
    ticketBar.hidden = !c.ticket;
    if (c.ticket) {
      const l = liftOfChat(c);
      tKey.textContent = c.ticket;
      tNote.textContent = c.posted ? '메모 올림 · 고쳐서 다시 올릴 수 있습니다' : l.ready ? '마지막 답을 메모 초안으로 씁니다' : '답을 기다립니다';
      tPost.disabled = !l.ready;
      tPost.textContent = c.posted ? '메모 다시 올리기' : '결과 메모 올리기';
    }
    state.textContent = c.gate ? '승인을 기다립니다' : c.busy ? (c.state === 'tool' && c.tool ? `작업 중 · ${c.tool}` : '답을 쓰는 중…') : '';
    send.disabled = c.busy;
    stop.hidden = !c.busy;
    stop.disabled = false;
  };

  dlg.append(
    h('button', { class: 'close', 'aria-label': '닫기', onclick: close }, '×'),
    head,
    meta,
    routineBar,
    ticketBar,
    log,
    gate,
    state,
    text,
    error,
    h('div', { class: 'buttons' }, end, stop, send),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  win = { id, update };
  update(first);
  text.focus();
}
