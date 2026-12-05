// The AI office's printer: every morning Claude reads yesterday's Slack and
// prints a summary. It is a 1:1 chat (kind 'slack') with the Slack server of
// the comms rack and a daily message (app.Routine). Before it exists, the
// printer opens this setup: put Slack on the rack, sign in, pick the time.

import type { Backend } from './backend';
import type { MCPServer } from './roofmodel';
import { PRESETS } from './roofmcp';
import { errText, h, toast } from './ui';

export const SLACK_KIND = 'slack';
const SLACK_URL = 'https://mcp.slack.com/mcp';

/** What is sent each morning. {기간} becomes the time since the last summary (the first time, from the start of the day before). */
export const SLACK_PROMPT = `{기간} 동안 Slack에서 있었던 일을 요약해 줘.
- 내가 속한 채널의 주요 논의와 결정 사항
- 나를 멘션했거나 나에게 온 DM 가운데 답이 필요한 것
- 내가 해야 할 일 (누가 무엇을 요청했는지, 기한)
- 장애·배포·변경처럼 운영에 영향이 있는 소식
채널별로 묶고, 각 항목에 원문 링크를 달아 줘. 메시지는 읽기만 하고 보내거나 반응을 달지 마.
마지막에 "오늘 먼저 볼 것" 3가지를 꼽아 줘.`;

/** The morning summary chat: made here, or any daily chat with the Slack server. */
export const isSlackChat = (c: { kind: string; mcp: string[]; routine?: unknown }) => c.kind === SLACK_KIND || (!!c.routine && c.mcp.some((m) => /slack/i.test(m)));

const SEEN = 'argusdesk.slackSeen';
/** The day of the last summary I opened (so the table shows a fresh paper until then). */
export const slackSeen = () => {
  try {
    return localStorage.getItem(SEEN) ?? '';
  } catch {
    return '';
  }
};
export const markSlackSeen = (day: string) => {
  try {
    if (day) localStorage.setItem(SEEN, day);
  } catch {
    /* private mode: the paper just stays fresh */
  }
};

const isSlack = (s: MCPServer) => s.url?.replace(/\/+$/, '') === SLACK_URL || (s.auth === 'connector' && /slack/i.test(s.name));

/** Opens the setup; `made` is told the new chat's id. */
export function openSlackSetup(backend: Backend, made: (id: string) => void) {
  document.querySelector('dialog.roof-slack')?.remove();
  const dlg = h('dialog', { class: 'confirm roof-new roof-slack' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  let srv: MCPServer | undefined;
  let signed = false;
  let checking = true;
  const steps = h('ol', { class: 'rs-steps' });
  const at = h('input', { type: 'time', value: '09:00', 'aria-label': '매일 요약할 시각' }) as HTMLInputElement;
  let saveDir = ''; // '' = Documents/ArgusDesk/슬랙 요약
  const where = h('span', { class: 'quiet rn-dir' }, '문서/ArgusDesk/슬랙 요약 (기본)');
  const pickDir = h('button', { type: 'button' }, '폴더 고르기') as HTMLButtonElement;
  pickDir.onclick = async () => {
    const d = await backend.chooseFolder('슬랙 요약을 저장할 폴더').catch(() => '');
    if (!d) return;
    saveDir = d;
    where.textContent = d;
  };
  const prompt = h('textarea', { rows: '8', 'aria-label': '매일 보낼 내용' }, SLACK_PROMPT) as HTMLTextAreaElement;
  const error = h('p', { class: 'error', hidden: true });
  const go = h('button', { class: 'primary' }, '만들기') as HTMLButtonElement;
  const now = h('button', {}, '만들고 지금 요약') as HTMLButtonElement;
  const fail = (e: unknown) => {
    error.textContent = errText(e);
    error.hidden = false;
  };

  const step = (done: boolean, title: string, note: string, action: HTMLElement | null) =>
    h('li', { class: done ? 'done' : '' }, h('b', {}, done ? `${title} · 완료` : title), h('span', { class: 'quiet' }, note), done ? null : action);

  const draw = () => {
    const add = h('button', { type: 'button' }, '통신 랙에 Slack 추가') as HTMLButtonElement;
    add.onclick = async () => {
      add.disabled = true;
      error.hidden = true;
      try {
        const p = PRESETS.find((x) => x.server.url === SLACK_URL);
        if (!p) throw new Error('Slack 프리셋이 없습니다');
        srv = await backend.roofSaveMCPServer({ ...p.server }, {});
        draw();
      } catch (e) {
        fail(e);
        add.disabled = false;
      }
    };
    const login = h('button', { type: 'button' }, checking ? '확인 중…' : srv?.auth === 'connector' ? '다시 확인' : '로그인 · 연결 확인') as HTMLButtonElement;
    login.disabled = checking;
    login.onclick = async () => {
      if (!srv) return;
      login.disabled = true;
      login.textContent = '브라우저에서 로그인하세요…';
      error.hidden = true;
      try {
        srv = await backend.roofLoginMCPServer(srv.id);
        signed = !srv.lastError;
        if (!signed) throw new Error(srv.lastError);
      } catch (e) {
        fail(e);
      }
      draw();
    };
    steps.replaceChildren(
      step(!!srv, '1 · Slack을 통신 랙에 연결', '공식 Slack MCP 서버(mcp.slack.com)를 등록합니다.', add),
      step(signed, '2 · Slack 로그인', !srv ? '먼저 1단계를 마치세요.' : srv.auth === 'connector' ? 'claude.ai에 연결된 Slack 커넥터를 씁니다. claude.ai 설정 > 커넥터에서 Slack이 연결되어 있어야 합니다.' : 'claude.ai에서 Slack을 이미 연결했다면 그 연결을 찾아 씁니다. 아니면 브라우저에서 로그인합니다.', srv ? login : null),
      h('li', {}, h('b', {}, '3 · 시각과 요약할 내용'), h('div', { class: 'rn-row' }, at, h('span', { class: 'quiet' }, '앱이 켜져 있으면 이 시각 뒤 첫 기회에 하루 한 번 요약합니다.')), h('div', { class: 'rn-row rs-save' }, h('span', {}, '저장'), pickDir, where), h('p', { class: 'quiet small' }, '요약마다 기간을 머리에 적은 Markdown 파일(날짜 시각 슬랙 요약.md)로 남깁니다. 지난 요약 뒤부터 지금까지를 요약하고, 처음엔 전날 0시부터입니다.'), h('details', {}, h('summary', {}, '요약 요청 내용 고치기'), prompt)),
    );
    go.disabled = now.disabled = !srv || !signed;
  };

  const make = async (right: boolean) => {
    if (!srv) return;
    go.disabled = now.disabled = true;
    error.hidden = true;
    try {
      const id = await backend.roofChatOpen({ title: '슬랙 요약', dir: '', model: '', onlySkills: false, skills: [], guide: '', mcp: [srv.id], kind: SLACK_KIND, readOnly: true, routine: { at: at.value, prompt: prompt.value.trim(), save: true, saveDir } });
      if (right) await backend.roofChatRunRoutine(id); // today's now; the schedule starts tomorrow
      close();
      const [hh, mm] = at.value.split(':').map(Number);
      const t = new Date();
      toast(right ? '지금 요약하고 있습니다. 내일부터는 매일 ' + at.value + '에 받아 옵니다.' : t.getHours() * 60 + t.getMinutes() >= hh * 60 + mm ? 'AI 사무실 프린터에 슬랙 요약을 연결했습니다. 오늘 몫을 곧 받아 옵니다.' : `AI 사무실 프린터에 슬랙 요약을 연결했습니다. 매일 ${at.value}에 받아 옵니다.`);
      made(id);
    } catch (e) {
      fail(e);
      go.disabled = now.disabled = false;
    }
  };
  go.addEventListener('click', () => void make(false));
  now.addEventListener('click', () => void make(true));

  dlg.append(
    h('h3', {}, '아침 슬랙 요약'),
    h('p', { class: 'quiet' }, '매일 아침 Claude가 지난 요약 뒤의 Slack을 읽고 AI 사무실 프린터로 요약을 뽑아 둡니다. 읽기 전용이라 승인을 묻지 않습니다: 검색·채널·스레드 읽기만 하고, 메시지 보내기·반응처럼 바꾸는 도구는 묻지 않고 막습니다.'),
    steps,
    error,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '취소'), now, go),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  draw();

  // is Slack on the antenna already? A connection made once is kept: the
  // last check stands, and only a missing or failed one is checked again.
  void (async () => {
    try {
      srv = (await backend.roofMCPServers()).find(isSlack);
      if (srv) {
        signed = !!srv.testedAt && !srv.lastError;
        if (!signed) {
          draw();
          try {
            srv = await backend.roofTestMCPServer(srv.id);
            signed = !srv.lastError;
          } catch {
            signed = false; // not signed in (or the CLI could not tell)
          }
        }
      }
    } catch (e) {
      fail(e);
    }
    checking = false;
    draw();
  })();
}
