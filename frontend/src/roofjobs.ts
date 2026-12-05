// Repeated jobs of the AI office. The printer makes one: a template (the
// Slack summary, today's deployments, the weekly report, or a blank form),
// when it runs, which MCP servers it reads, what it is asked and where its
// answers are kept. Each job is then a binder on the shelf by the printer:
// a 1:1 chat with a daily message (app.Routine) whose answers are also
// written to Markdown files. More jobs, more binders.

import type { Backend } from './backend';
import type { MCPServer } from './roofmodel';
import { PRESETS } from './roofmcp';
import { errText, h, toast } from './ui';

/** A chat is a job (a binder) when it has a daily message; the first Slack summaries were made as kind 'slack'. */
export const isJob = (c: { kind: string; routine?: unknown }) => !!c.routine || c.kind === 'slack' || c.kind === 'job';

const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const WEEKDAYS = [1, 2, 3, 4, 5];

/** How a job's weekdays read: 매일, 평일, or the days ("월·금"). */
export function dayLabel(days?: number[]) {
  if (!days?.length || days.length === 7) return '매일';
  if (days.length === 5 && WEEKDAYS.every((d) => days.includes(d))) return '평일';
  return [...days].sort().map((d) => DAYS[d]).join('·');
}

// ---- which results I have read: a fresh binder until then ----------------------------

const SEEN = 'argusdesk.jobSeen';
const seenAll = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
};
/** The day of the last result of this job I opened. */
export const jobSeen = (id: string) => seenAll()[id] ?? '';
export const markJobSeen = (id: string, day: string) => {
  if (!day || jobSeen(id) === day) return;
  try {
    localStorage.setItem(SEEN, JSON.stringify({ ...seenAll(), [id]: day }));
  } catch {
    /* private mode: the binder just stays fresh */
  }
};

// ---- the templates ---------------------------------------------------------------------

type Template = {
  id: string;
  name: string; // the job's name, and its files'
  note: string;
  server?: string; // the preset (roofmcp PRESETS id) it reads
  at: string;
  days: number[];
  prompt: string;
};

export const TEMPLATES: Template[] = [
  {
    id: 'slack',
    name: '슬랙 요약',
    note: '지난 요약 뒤의 Slack: 논의·결정, 답할 멘션과 DM, 할 일',
    server: 'slack',
    at: '09:00',
    days: [],
    prompt: `{기간} 동안 Slack에서 있었던 일을 요약해 줘.
- 내가 속한 채널의 주요 논의와 결정 사항
- 나를 멘션했거나 나에게 온 DM 가운데 답이 필요한 것
- 내가 해야 할 일 (누가 무엇을 요청했는지, 기한)
- 장애·배포·변경처럼 운영에 영향이 있는 소식
채널별로 묶고, 각 항목에 원문 링크를 달아 줘. 메시지는 읽기만 하고 보내거나 반응을 달지 마.
마지막에 "오늘 먼저 볼 것" 3가지를 꼽아 줘.`,
  },
  {
    id: 'deploy',
    name: '오늘 배포 점검',
    note: '오늘 배포 예정인 Jira 티켓: 대상 DB, 승인 상태, 겹치는 작업',
    server: 'atlassian',
    at: '08:30',
    days: WEEKDAYS,
    prompt: `오늘 배포(작업) 예정인 Jira 티켓을 찾아 점검해 줘.
- 티켓마다 대상 DB, 작업 내용 한 줄, 승인 상태, 담당자
- 같은 DB나 같은 시간대에 겹치는 작업
- 승인이 덜 됐거나 정보가 빠져 위험해 보이는 것을 맨 위에
티켓은 읽기만 하고 바꾸지 마. 참고로 지난 점검 뒤의 기간은 {기간}이야.`,
  },
  {
    id: 'weekly',
    name: '주간 업무 보고',
    note: '이번 주에 끝난 티켓을 묶은 주간 보고 초안',
    server: 'atlassian',
    at: '16:30',
    days: [5],
    prompt: `{기간} 동안 끝난 Jira 티켓으로 주간 업무 보고 초안을 써 줘.
- 유형별 건수와 주요 건 3~5개 (무엇을 왜 했는지 한 줄씩)
- 진행 중이거나 막힌 것
- 다음 주에 할 일
개인정보와 비밀값은 옮겨 적지 말고, 티켓은 읽기만 해.`,
  },
  { id: 'blank', name: '새 반복 작업', note: '직접 적기', at: '09:00', days: [], prompt: '{기간} 동안 ' },
];

const presetOf = (id?: string) => PRESETS.find((p) => p.server.id === id);
const sameServer = (s: MCPServer, preset?: MCPServer) => !!preset && (s.url?.replace(/\/+$/, '') === preset.url?.replace(/\/+$/, '') || (s.auth === 'connector' && s.name.toLowerCase() === preset.name.toLowerCase()));

// ---- the printer: making a job ---------------------------------------------------------

/** Opens the printer's window; `made` is told the new job's chat id. */
export function openJobMaker(backend: Backend, made: (id: string) => void, start = 'slack') {
  document.querySelector('dialog.roof-job')?.remove();
  const dlg = h('dialog', { class: 'confirm roof-new roof-job' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  let servers: MCPServer[] = [];
  let tpl = TEMPLATES.find((t) => t.id === start) ?? TEMPLATES[0];
  let need: MCPServer | undefined; // the template's server, once on the rack
  let signed = false;
  let checking = false;
  let extra = new Set<string>(); // other servers picked
  let days = new Set<number>(tpl.days);
  let saveDir = '';

  const kinds = h('div', { class: 'rj-kinds', role: 'radiogroup', 'aria-label': '양식' });
  const name = h('input', { type: 'text', maxlength: '40', 'aria-label': '이름' }) as HTMLInputElement;
  const at = h('input', { type: 'time', 'aria-label': '시각' }) as HTMLInputElement;
  const dayRow = h('div', { class: 'rj-days' });
  const serverBox = h('div', { class: 'rj-server' });
  const others = h('div', { class: 'rn-checks' });
  const prompt = h('textarea', { rows: '8', 'aria-label': '요청 내용' }) as HTMLTextAreaElement;
  const save = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const where = h('span', { class: 'quiet rn-dir' });
  const pickDir = h('button', { type: 'button' }, '폴더 고르기') as HTMLButtonElement;
  const readOnly = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const error = h('p', { class: 'error', hidden: true });
  const now = h('button', {}, '만들고 지금 실행') as HTMLButtonElement;
  const go = h('button', { class: 'primary' }, '만들기') as HTMLButtonElement;
  const fail = (e: unknown) => {
    error.textContent = errText(e);
    error.hidden = false;
  };
  const folder = () => (where.textContent = saveDir || `문서/ArgusDesk/${name.value.trim() || tpl.name} (기본)`);

  const drawDays = () => {
    const toggle = (d: number) => () => {
      if (days.has(d)) days.delete(d);
      else days.add(d);
      drawDays();
    };
    const preset = (label: string, set: number[]) => h('button', { type: 'button', class: 'link', onclick: () => ((days = new Set(set)), drawDays()) }, label);
    dayRow.replaceChildren(
      ...DAYS.map((d, i) => h('button', { type: 'button', class: `rj-day${days.size === 0 || days.has(i) ? ' on' : ''}`, 'aria-pressed': String(days.size === 0 || days.has(i)), onclick: toggle(i) }, d)),
      preset('매일', []),
      preset('평일', WEEKDAYS),
    );
  };

  const drawServer = () => {
    const p = presetOf(tpl.server);
    if (!p) {
      serverBox.replaceChildren(h('p', { class: 'quiet small' }, '이 양식은 따로 읽을 서버가 없습니다. 아래에서 고를 수 있습니다.'));
    } else if (!need) {
      const add = h('button', { type: 'button' }, `통신 랙에 ${p.server.name} 추가`) as HTMLButtonElement;
      add.onclick = async () => {
        add.disabled = true;
        error.hidden = true;
        try {
          need = await backend.roofSaveMCPServer({ ...p.server }, {});
          servers = [...servers, need];
          signed = false;
          drawServer();
        } catch (e) {
          fail(e);
          add.disabled = false;
        }
      };
      serverBox.replaceChildren(h('p', {}, h('b', {}, p.server.name), h('span', { class: 'quiet' }, ' · 통신 랙에 아직 없습니다')), add);
    } else {
      const login = h('button', { type: 'button' }, checking ? '확인 중…' : signed ? '다시 확인' : '로그인 · 연결 확인') as HTMLButtonElement;
      login.disabled = checking;
      login.onclick = async () => {
        if (!need) return;
        login.disabled = true;
        login.textContent = '브라우저에서 로그인하세요…';
        error.hidden = true;
        try {
          need = await backend.roofLoginMCPServer(need.id);
          signed = !need.lastError;
          if (!signed) throw new Error(need.lastError);
        } catch (e) {
          fail(e);
          signed = false;
        }
        drawServer();
      };
      serverBox.replaceChildren(
        h('p', {}, h('b', {}, need.name), h('span', { class: signed ? 'quiet' : 'task-blocked' }, signed ? ` · 연결됨${need.auth === 'connector' ? ' (claude.ai 커넥터)' : ''}` : ' · 연결을 확인해야 합니다')),
        ...(signed ? [] : [login]),
      );
    }
    others.replaceChildren(
      ...servers
        .filter((x) => x.id !== need?.id)
        .map((x) => h('label', { class: 'rn-check' }, h('input', { type: 'checkbox', checked: extra.has(x.id) || undefined, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? extra.add(x.id) : extra.delete(x.id), undefined) }), ` ${x.name}`)),
    );
    if (!others.childElementCount) others.replaceChildren(h('span', { class: 'quiet small' }, '더 고를 서버가 없습니다.'));
    const blocked = !!p && (!need || !signed);
    go.disabled = now.disabled = blocked;
  };

  /** Where the template's server stands: on the rack? connected? A connection made once is kept. */
  const findServer = async () => {
    const p = presetOf(tpl.server);
    need = p ? servers.find((x) => sameServer(x, p.server)) : undefined;
    signed = !!need && !!need.testedAt && !need.lastError;
    drawServer();
    if (need && !signed) {
      checking = true;
      drawServer();
      try {
        need = await backend.roofTestMCPServer(need.id);
        signed = !need.lastError;
      } catch {
        signed = false;
      }
      checking = false;
      drawServer();
    }
  };

  const pick = (t: Template) => {
    tpl = t;
    name.value = t.name;
    at.value = t.at;
    days = new Set(t.days);
    prompt.value = t.prompt;
    readOnly.checked = true;
    kinds.replaceChildren(...TEMPLATES.map((x) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(x === t), class: `rj-kind${x === t ? ' on' : ''}`, onclick: () => pick(x) }, h('b', {}, x.name), h('span', { class: 'quiet' }, x.note))));
    drawDays();
    folder();
    void findServer();
  };

  pickDir.onclick = async () => {
    const d = await backend.chooseFolder('결과를 저장할 폴더').catch(() => '');
    if (!d) return;
    saveDir = d;
    folder();
  };
  name.addEventListener('input', folder);

  const make = async (right: boolean) => {
    go.disabled = now.disabled = true;
    error.hidden = true;
    try {
      const mcp = [...(need ? [need.id] : []), ...extra];
      const title = name.value.trim() || tpl.name;
      const id = await backend.roofChatOpen({
        title,
        dir: '',
        model: '',
        onlySkills: false,
        skills: [],
        guide: '',
        mcp,
        kind: tpl.id === 'slack' ? 'slack' : 'job',
        readOnly: readOnly.checked,
        routine: { at: at.value, prompt: prompt.value.trim(), days: [...days].sort(), save: save.checked, saveDir },
      });
      if (right) await backend.roofChatRunRoutine(id); // today's now; the schedule goes on from the next run
      close();
      toast(right ? `"${title}"을(를) 지금 실행합니다. 서류철에 결과가 쌓입니다.` : `서류철에 "${title}"을(를) 꽂았습니다. ${dayLabel([...days])} ${at.value}에 실행합니다.`);
      made(id);
    } catch (e) {
      fail(e);
      go.disabled = now.disabled = false;
    }
  };
  go.addEventListener('click', () => void make(false));
  now.addEventListener('click', () => void make(true));

  dlg.append(
    h('h3', {}, '프린터 · 반복 작업 만들기'),
    h('p', { class: 'quiet' }, '정해 둔 시각마다 Claude가 실행하고 결과를 기간과 함께 Markdown 파일로 남깁니다. 만든 작업은 프린터 옆 서류철에 한 권씩 꽂힙니다.'),
    h('label', {}, '양식'),
    kinds,
    h('label', {}, '이름'),
    name,
    h('label', {}, '언제'),
    h('div', { class: 'rn-row' }, at, dayRow),
    h('p', { class: 'quiet small' }, '앱이 켜져 있으면 그 시각 뒤 첫 기회에 하루 한 번 실행합니다. {기간}은 지난 실행 뒤부터 지금까지로 바뀝니다.'),
    h('label', {}, '읽을 서버'),
    serverBox,
    others,
    h('label', {}, '요청 내용'),
    prompt,
    h('label', {}, '결과'),
    h('div', { class: 'rn-row' }, h('label', { class: 'rn-check' }, save, ' md 파일로 저장'), pickDir, where),
    h('label', { class: 'rn-check' }, readOnly, ' 읽기 전용 · 승인을 묻지 않고 읽기만, 바꾸는 도구는 막음'),
    error,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '취소'), now, go),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  void backend.roofMCPServers().then(
    (list) => {
      servers = list;
      pick(tpl);
    },
    (e) => (fail(e), pick(tpl)),
  );
  pick(tpl);
}
