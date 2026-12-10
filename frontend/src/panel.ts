// Ticket windows: what a box holds, in a window floating over the room.

import type { Backend } from './backend';
import { sanitize } from './sanitize';
import type { Box, EditField, LinkKind, Snapshot, TicketActions, TicketComment, TicketDetail } from './types';
import { filesOf, sendFiles, sizeText } from './attach';
import { mentions, type Who } from './mention';
import { clashText, related, sameDayClashes } from './targets';
import { emojiButton } from './emoji';
import { openTicketEdit } from './ticketedit';
import { withBar } from './textbar';
import { codeBlock, confirmAction, copyButton, dateTime, errText, fill, h, limitText, span, toast } from './ui';

// Details are read from Jira when a ticket is opened and kept only in memory,
// until the ticket changes. What can be done with it is asked the same way.
const details = new Map<string, { updated: string; detail?: TicketDetail; error?: string }>();
const actions = new Map<string, { updated: string; actions?: TicketActions; error?: string }>();
// A comment being written survives a window's redraws, and its closing.
// With it, the people picked with "@" while writing.
type Snippet = { lang: string; code: string };
/** The team as registered on Argus, asked for now and then (assigning); list null until it comes. */
let team: { at: number; list: { id: string; name: string }[] | null } | null = null;
const FIND = '__find__';

/**
 * A small window to find who a ticket can be given to: the people Jira lets
 * be assigned in its project (the desk's agents), by name. Resolves with the
 * one picked, or null.
 */
function findPerson(backend: Backend, key: string, skip: string): Promise<{ id: string; name: string } | null> {
  return pickPerson('담당자 찾기', `${key}의 프로젝트에서 배정할 수 있는 사람(서비스데스크 담당자)만 나옵니다.`, (q) => backend.findAssignable(key, q), [skip], '배정할 수 있는 사람 중에 찾은 사람이 없습니다.');
}

/**
 * The small window that finds one person by name. `search` is asked with what
 * is typed ("" at first); `skip` are left out of what it finds.
 */
function pickPerson(
  title: string,
  about: string,
  search: (q: string) => Promise<{ id: string; name: string }[]>,
  skip: string[],
  none: string,
): Promise<{ id: string; name: string } | null> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'confirm find-person' }) as HTMLDialogElement;
    const input = h('input', { type: 'search', placeholder: '이름 일부', 'aria-label': '찾을 이름' });
    const list = h('ul', { class: 'people' });
    const note = h('p', { class: 'quiet' });
    let done = false;
    const end = (m: { id: string; name: string } | null) => {
      if (done) return;
      done = true;
      dlg.close();
      dlg.remove();
      resolve(m);
    };
    let timer = 0;
    let asked = '';
    const look = async (q: string) => {
      asked = q;
      note.textContent = '찾는 중…';
      try {
        const found = (await search(q)).filter((p) => !skip.includes(p.id));
        if (asked !== q) return; // a later search is on its way
        note.textContent = found.length ? (q ? '' : '이름을 입력해 좁힐 수 있습니다.') : q ? none : '이름을 입력해 찾습니다.';
        list.replaceChildren(...found.map((p) => h('li', {}, h('button', { type: 'button', onclick: () => end(p) }, p.name))));
      } catch (e) {
        note.textContent = errText(e);
      }
    };
    input.addEventListener('input', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void look(input.value.trim()), 250);
    });
    dlg.append(
      h('h3', {}, title),
      h('p', { class: 'quiet' }, about),
      input,
      note,
      list,
      h('div', { class: 'buttons' }, h('button', { onclick: () => end(null) }, '닫기')),
    );
    dlg.addEventListener('cancel', (e) => (e.preventDefault(), end(null)));
    document.body.append(dlg);
    dlg.showModal();
    input.focus();
    void look('');
  });
}

const drafts = new Map<string, { text: string; isPublic: boolean; who: Who[]; codes?: Snippet[] }>();
/** Languages a code block can be marked with; Jira colours these. */
const LANGS: [string, string][] = [['sql', 'SQL'], ['', '일반 텍스트'], ['json', 'JSON'], ['yaml', 'YAML'], ['bash', 'Shell'], ['python', 'Python'], ['go', 'Go'], ['javascript', 'JavaScript'], ['java', 'Java'], ['xml', 'XML']];

/** One open ticket window. Several can be open at once. */
interface Win {
  key: string;
  box: Box;
  el: HTMLElement;
  body: HTMLElement; // the scrolling part
  actionsEl: HTMLElement | null;
  detailEl: HTMLElement | null; // what to read: forms, description, files
  talkEl: HTMLElement | null; // the comments, next to what can be done
  cancelEl: HTMLElement | null; // top of the window: where a request is cancelled
  claimEl: HTMLElement | null; // top of the window: taking a box nobody holds
  min: boolean; // minimised: shrunk to its title bar, still where it was put
  max: { left: string; top: string; w: string; h: string } | null; // filling the room: where it was before
  size: { w: string; h: string }; // its size before it was minimised
  text: HTMLTextAreaElement | null; // the comment box's text area
  commentBox: HTMLElement | null; // built with the actions, shown with the comments
  busy: boolean; // a change is on its way to Jira
  commenting: boolean; // that change is a comment
  attach: boolean; // files can be added to this ticket
  sending: number; // files on their way to Jira
  // Redrawing replaces the comment box, which would break typing (Korean input
  // composes a syllable over several keys). While the box has the cursor, a
  // redraw waits here until the cursor leaves.
  pending: (() => void) | null;
  linkForm: HTMLElement | null; // the open "link a ticket" form, kept across redraws
}

const wins = new Map<string, Win>();

// Teammates looking at a ticket right now (from the team server's presence), by key.
let viewers = new Map<string, string[]>();

/** Takes who is looking at which ticket, and says so in the open windows. */
export function setViewers(next: Map<string, string[]>) {
  viewers = next;
  wins.forEach((w) => paintViewers(w));
}

/** The "○○ 님도 보는 중" pill of a window: shown while teammates have the same ticket open. */
function paintViewers(w: Win) {
  const el = w.el.querySelector<HTMLElement>('.pill.viewers');
  if (!el) return;
  const names = viewers.get(w.key) ?? [];
  el.hidden = !names.length;
  el.textContent = names.length === 1 ? `${names[0]} 님도 보는 중` : names.length ? `${names[0]} 님 외 ${names.length - 1}명도 보는 중` : '';
  el.title = names.length ? `지금 이 티켓을 함께 보고 있습니다: ${names.join(', ')}. 댓글이나 이동이 겹치지 않게 확인해 주세요.` : '';
}
let top = 20; // z-index of the window in front
const MAX_WINDOWS = 6;

// Something is being written in the window: the comment, one of its code
// blocks, or a comment being changed.
const typing = (w: Win) => {
  const at = document.activeElement;
  return (at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && !!at.closest('.link-form'))) && w.el.contains(at);
};
function flush(w: Win) {
  // Later, so a click on a button next to the box lands before the redraw.
  setTimeout(() => {
    if (typing(w)) return;
    const run = w.pending;
    w.pending = null;
    run?.();
  }, 200);
}
function row(name: string, value: string | Node | undefined) {
  if (!value) return null;
  return h('div', { class: 'row' }, h('dt', {}, name), h('dd', {}, value));
}

function ageLine(b: Box, snap: Snapshot): Node | undefined {
  const zone = snap.spaces.find((s) => s.id === b.space)?.zones.find((z) => z.id === b.zone);
  if (b.note) return h('span', { class: 'chip quiet' }, b.note);
  if (!zone?.staleAfter || !b.staleFrom) return undefined;
  const elapsed = Date.parse(snap.fetchedAt) - Date.parse(b.staleFrom);
  const limit = limitText(zone.staleAfter);
  if (elapsed <= 0) return h('span', {}, `기준 시각 ${dateTime(b.staleFrom)} (아직 지나지 않음)`);
  return h(
    'span',
    { class: b.stale ? 'old' : '' },
    b.stale ? `묵은 상자: ${span(elapsed)} 경과 (기준 ${limit})` : `${span(elapsed)} 경과 (기준 ${limit})`,
  );
}

/** Untrusted HTML from Jira, made safe; its links open through the app. */
function rich(html: string, backend: Backend) {
  const box = h('div', { class: 'rich' });
  box.append(sanitize(html));
  // Code blocks get a frame and a copy button.
  box.querySelectorAll<HTMLElement>('pre').forEach((pre) => {
    // The button must read the real block, not a placeholder swapped out later.
    const spot = document.createComment('');
    pre.replaceWith(spot);
    spot.replaceWith(codeBlock(pre));
  });
  box.querySelectorAll<HTMLElement>('a[data-href]').forEach((a) => {
    a.setAttribute('role', 'link');
    a.tabIndex = 0;
    const open = () => backend.openUrl(a.dataset.href!);
    a.addEventListener('click', open);
    a.addEventListener('keydown', (e) => e.key === 'Enter' && open());
  });
  return box;
}

/**
 * Sends one change to Jira. The window is locked while it is on its way; what
 * was known about the ticket is forgotten so it is read again afterwards.
 */
async function act(w: Win, done: string, run: () => Promise<void>, redraw: () => void) {
  const b = w.box;
  if (w.busy) return;
  w.busy = true;
  redraw();
  try {
    await run();
    actions.delete(b.key);
    details.delete(b.key);
    toast(done);
  } catch (e) {
    toast(errText(e), 'error');
  } finally {
    w.busy = false;
    redraw();
  }
}

const DECISION: Record<string, string> = { pending: '대기', approved: '승인', declined: '반려' };

// With the week's strength used up, no more boxes can be taken (the backend refuses too).
let spent = false;
const SPENT = '이번 주 피로도를 다 써서 상자를 더 가져올 수 없습니다. 월요일에 다시 채워집니다.';

let answered: (key: string, approve: boolean) => void = () => {};

/** Asks to be told when an approval has been answered from a window. */
export function onAnswered(cb: (key: string, approve: boolean) => void) {
  answered = cb;
}

/** Tells the windows how much strength is left for the week. */
export function setStrength(left: number | undefined) {
  spent = left === 0;
}

/** 을 or 를, by whether the word ends in a final consonant. */
function eul(word: string) {
  const c = word.trim().charCodeAt(word.trim().length - 1);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '을' : '를';
}

// A schedule being changed survives redraws until it is saved.
const fieldDrafts = new Map<string, string>();
// tickets whose "settled" box was just ticked: the date is chosen, then both are saved
const confirming = new Set<string>();

/**
 * Who approves the ticket: the person fields the settings name
 * (approver_fields). A field of several people takes one more or one less; a
 * field of one person is swapped. Each change goes to Jira at once.
 */
function approvers(w: Win, a: TicketActions | undefined, redraw: () => void, backend: Backend, team: { id: string; name: string }[]): HTMLElement[] {
  const fields = a?.approvers ?? [];
  if (!fields.length && !a?.approversError) return [];
  const b = w.box;
  // Jira names carry the project's prefix (DT_…, [DBA]…): the row shows the rest, the full name on hover
  const label = (f: EditField) => f.name.replace(/^\[[^\]]*\]\s*/, '').replace(/^[A-Z]+_/, '').replace(/_/g, ' ') || f.name;
  const find = (f: EditField, then: (p: { id: string; name: string }) => void) => {
    // the team first, anyone else by name
    const search = async (q: string) => {
      const near = team.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()));
      if (!q) return near;
      const far = await backend.findPeople(q);
      return [...near, ...far.filter((p) => !near.some((n) => n.id === p.id))];
    };
    void pickPerson(`${label(f)} ${f.kind === 'users' ? '추가' : '바꾸기'}`, '팀원이 먼저 나오고, 이름을 입력하면 Jira 전체에서 찾습니다.', search, f.chosen, '찾은 사람이 없습니다.').then((p) => p && then(p));
  };
  const rows = fields.map((f) => {
    const people = f.people ?? [];
    const save = (ids: string[], done: string) => act(w, done, () => backend.setTicketField(b.key, f.id, f.kind, '', ids), redraw);
    const changeable = f.editable && (f.kind === 'user' || f.kind === 'users');
    const chips = people.map((p) =>
      h(
        'span',
        { class: 'chip person' },
        p.name,
        changeable && f.kind === 'users'
          ? h('button', {
              type: 'button',
              class: 'chip-x',
              'aria-label': `${p.name} 빼기`,
              disabled: w.busy || undefined,
              onclick: async () => {
                if (await confirmAction(`${label(f)}에서 빼기`, `${b.key}의 ${label(f)}에서 ${p.name}을(를) 뺍니다. Jira에 바로 저장됩니다.`, '빼기', true))
                  void save(f.chosen.filter((id) => id !== p.id), `${label(f)}에서 ${p.name}을(를) 뺐습니다.`);
              },
            }, '×')
          : null,
      ),
    );
    const add = changeable
      ? h(
          'button',
          {
            type: 'button',
            disabled: w.busy || undefined,
            onclick: () =>
              find(f, (p) =>
                f.kind === 'users'
                  ? void save([...f.chosen, p.id], `${label(f)}에 ${p.name}을(를) 넣었습니다.`)
                  : void save([p.id], `${label(f)}을(를) ${p.name}(으)로 바꿨습니다.`),
              ),
          },
          f.kind === 'users' ? '+ 추가' : people.length ? '바꾸기' : '+ 지정',
        )
      : null;
    return h(
      'div',
      { class: 'act approver' },
      h('span', { class: 'act-name', title: f.name }, label(f)),
      h('div', { class: 'act-row' }, ...chips, people.length ? null : h('span', { class: 'quiet' }, '없음'), add, changeable ? null : h('span', { class: 'quiet' }, 'Jira에서만 바꿀 수 있습니다')),
    );
  });
  return [
    h('div', { class: 'act-sep' }, '승인자'),
    ...rows,
    ...(a?.approversError ? [h('p', { class: 'quiet' }, `승인자 필드를 읽지 못했습니다: ${a.approversError}`)] : []),
  ];
}

/**
 * The ticket's schedule, changed here as a developer asks. Where the type has
 * a "settled" box, the deployment date is chosen only once it is ticked, and
 * the two are saved together; unticking it is saved at once. Other dates wait
 * for "저장".
 */
function schedule(w: Win, a: TicketActions | undefined, redraw: () => void, backend: Backend): HTMLElement[] {
  const fields = a?.fields ?? [];
  if (!fields.length && !a?.fieldsError) return [];
  const b = w.box;
  const confirm = fields.find((f) => f.role === 'confirm' && f.editable && (f.kind === 'checkbox' || f.kind === 'option') && f.yes);
  const deploy = fields.find((f) => f.role === 'deploy');
  // settled only when the option that says yes is the one chosen ("배포 일정 미정" is chosen too, and says no)
  const confirmed = !!confirm && confirm.chosen.includes(confirm.yes);
  const yes = () => [confirm!.yes];
  const no = () => (confirm!.kind === 'option' && confirm!.no ? [confirm!.no] : []);
  const pending = !!confirm && !confirmed && confirming.has(b.key);
  const gated = !!confirm && !!deploy; // the date waits for the box

  // Jira's field names can be long codes (DT_EDD_…): the row says what the field is for, the name shows on hover
  const nameOf = (f: EditField) => ({ deploy: '운영 배포 일시', confirm: '배포 일정 확정' } as Record<string, string>)[f.role] ?? f.name;
  const shown = (f: EditField) => (f.value ? f.value.replace('T', ' ') : '없음');
  const readOnly = (f: EditField, note: string) =>
    h('div', { class: 'act sched' }, h('span', { class: 'act-name', title: f.name }, nameOf(f)), h('span', { class: 'quiet' }, `${shown(f)} · ${note}`));

  // A date row: an input and a button. `then` runs after the date is saved (ticking the box).
  const dateRow = (f: EditField, label: string, then?: () => Promise<void>) => {
    const key = `${b.key}|${f.id}`;
    const input = h('input', { type: f.kind === 'date' ? 'date' : 'datetime-local', disabled: w.busy, 'aria-label': f.name }) as HTMLInputElement;
    input.value = fieldDrafts.get(key) ?? f.value;
    const ok = h('button', { type: 'button', class: 'primary', disabled: true }, label);
    const changed = () => {
      fieldDrafts.set(key, input.value);
      // confirming needs a date; a plain save needs a change
      ok.disabled = w.busy || (then ? !input.value : input.value === f.value);
    };
    input.addEventListener('input', changed);
    input.addEventListener('change', changed);
    changed();
    if (input.value === f.value) fieldDrafts.delete(key);
    ok.addEventListener('click', async () => {
      const value = input.value;
      const when = value ? value.replace('T', ' ') : '';
      // Saving the schedule tells the requester a date: asked once more, so a stray click does not.
      const ask = then
        ? await confirmAction('배포 일정 확정', `${b.key}의 운영 배포 일정을 ${when}(으)로 확정합니다. Jira에 바로 저장되고 요청자에게도 확정된 일정으로 보입니다.`, '확정', false, true)
        : confirmed && f === deploy
        ? await confirmAction('확정된 배포 일정 변경', `${b.key}의 확정된 운영 배포 일정을 ${shown(f)}에서 ${when || '없음'}(으)로 바꿉니다.`, '변경', false, true)
        : true;
      if (!ask) return;
      const done = then ? `운영 배포 일정을 ${value.replace('T', ' ')}(으)로 확정했습니다.` : value ? `${nameOf(f)}${eul(nameOf(f))} ${value.replace('T', ' ')}(으)로 바꿨습니다.` : `${nameOf(f)}${eul(nameOf(f))} 비웠습니다.`;
      void act(
        w,
        done,
        async () => {
          if (value !== f.value) await backend.setTicketField(b.key, f.id, f.kind, value, []);
          await then?.();
          fieldDrafts.delete(key);
          confirming.delete(b.key);
        },
        redraw,
      );
    });
    return h('div', { class: 'act sched' }, h('span', { class: 'act-name', title: f.name }, nameOf(f)), h('div', { class: 'act-row' }, input, ok));
  };

  const rows: HTMLElement[] = [];
  if (confirm) {
    const box = h('input', { type: 'checkbox', disabled: w.busy }) as HTMLInputElement;
    box.checked = confirmed || pending;
    box.addEventListener('change', () => {
      if (box.checked) {
        // ticked: now the date can be chosen; nothing is saved yet
        if (deploy) {
          confirming.add(b.key);
          redraw();
          return;
        }
        // no date to choose: ticking saves at once, so it is asked first
        void confirmAction('배포 일정 확정', `${b.key}의 배포 일정을 확정으로 바꿉니다. Jira에 바로 저장됩니다.`, '확정', false, true).then((go) => {
          if (!go) return void (box.checked = false);
          void act(w, '배포 일정을 확정했습니다.', () => backend.setTicketField(b.key, confirm.id, confirm.kind, '', yes()), redraw);
        });
      } else if (pending) {
        confirming.delete(b.key); // changed my mind before saving
        redraw();
      } else {
        // un-ticking a settled schedule: asked first, the box stays ticked until it is
        box.checked = true;
        void confirmAction(
          '배포 일정 확정 해제',
          `${b.key}의 운영 배포 일정을 미정으로 돌립니다.${deploy?.value ? ` 확정돼 있던 일시(${shown(deploy)})는 그대로 남습니다.` : ''}`,
          '미정으로',
          true,
          true,
        ).then((go) => {
          if (go) void act(w, '운영 배포 일정을 미정으로 돌렸습니다.', () => backend.setTicketField(b.key, confirm.id, confirm.kind, '', no()), redraw);
        });
      }
    });
    rows.push(
      h(
        'div',
        { class: 'act sched' },
        h('span', { class: 'act-name', title: confirm.name }, nameOf(confirm)),
        h('label', { class: 'tick' }, box, confirmed ? '확정됨' : pending ? '확정하는 중: 날짜를 고르세요' : '미확정'),
      ),
    );
  }
  for (const f of fields) {
    if (f === confirm) continue;
    if (!f.editable || f.kind === 'other' || f.kind === 'checkbox' || f.kind === 'option') {
      rows.push(readOnly(f, 'Jira에서만 바꿀 수 있습니다'));
    } else if (gated && f === deploy && !confirmed && !pending) {
      rows.push(readOnly(f, '확정하면 고를 수 있습니다'));
    } else if (gated && f === deploy && pending) {
      rows.push(dateRow(f, '확정 저장', () => backend.setTicketField(b.key, confirm!.id, confirm!.kind, '', yes())));
    } else {
      rows.push(dateRow(f, '저장'));
    }
  }
  return [
    h('div', { class: 'act-sep' }, '일정'),
    ...rows,
    ...(a?.fieldsError ? [h('p', { class: 'quiet' }, `일정 필드를 읽지 못했습니다: ${a.fieldsError}`)] : []),
  ];
}

/** The "처리" part of the panel: assignee, approvals, moves and a comment box. */
function renderActions(w: Win, snap: Snapshot, backend: Backend) {
  const host = w.actionsEl;
  if (!host) return;
  const b = w.box;
  const busy = w.busy;
  const redraw = () => {
    if (wins.get(w.key) === w) renderActions(w, snap, backend);
  };
  if (typing(w) && !busy && host.childElementCount) {
    w.pending = redraw;
    return;
  }
  const entry = actions.get(b.key);
  if (!entry || entry.updated !== b.updated) {
    actions.set(b.key, { updated: b.updated, actions: entry?.actions }); // keep showing the old ones meanwhile
    backend.ticketActions(b.key).then(
      (a) => actions.set(b.key, { updated: b.updated, actions: a }),
      (e) => actions.set(b.key, { updated: b.updated, error: errText(e) }),
    ).finally(redraw);
  }
  const a = actions.get(b.key)?.actions;
  const error = actions.get(b.key)?.error;
  const off = busy || undefined;

  // assignee: the team as registered on Argus (whoever signed in to Jira
  // through it), tickets or not; anyone else is found by name. Until that
  // list is in, those with a ticket in the centre stand in.
  if (!team || Date.now() - team.at > 10 * 60_000) {
    team = { at: Date.now(), list: team?.list ?? null };
    backend.teamPeople().then(
      (list) => ((team = { at: Date.now(), list }), redraw()),
      () => {},
    );
  }
  const known = new Map<string, string>();
  if (team.list) for (const p of team.list) known.set(p.id, p.name);
  else for (const m of snap.members) if (!m.me) known.set(m.id, m.name);
  const everyone = [...known].map(([id, name]) => ({ id, name })).sort((x, y) => x.name.localeCompare(y.name, 'ko'));
  known.delete(b.assigneeId);
  const others = [...known].map(([id, name]) => ({ id, name })).sort((x, y) => x.name.localeCompare(y.name, 'ko'));
  const pick = h('select', { 'aria-label': '다른 담당자에게 배정', disabled: off }, h('option', { value: '' }, '다른 사람에게…'));
  others.forEach((m) => pick.append(h('option', { value: m.id }, m.name)));
  pick.append(h('option', { value: FIND }, '다른 사람 찾기…'));
  const give = async (m: { id: string; name: string }) => {
    if (await confirmAction('담당자 변경', `${b.key}을(를) ${m.name} 님에게 배정합니다.`, '배정'))
      void act(w, `${m.name} 님에게 배정했습니다.`, () => backend.assignTicket(b.key, m.id), redraw);
  };
  pick.addEventListener('change', async () => {
    const value = pick.value;
    pick.value = '';
    if (value === FIND) {
      const m = await findPerson(backend, b.key, b.assigneeId);
      if (m) void give(m);
      return;
    }
    const m = others.find((x) => x.id === value);
    if (m) void give(m);
  });
  const assign = h(
    'div',
    { class: 'act-row' },
    b.mine
      ? null
      : h(
          'button',
          {
            class: 'primary',
            disabled: off || spent || undefined,
            title: spent ? SPENT : undefined,
            onclick: async () => {
              const from = b.assignee ? `현재 담당자는 ${b.assignee} 님입니다. ` : '';
              if (b.assignee && !(await confirmAction('담당자 변경', `${from}${b.key}을(를) 나에게 배정합니다.`, '나에게 배정'))) return;
              void act(w, '나에게 배정했습니다.', () => backend.assignTicket(b.key, 'me'), redraw);
            },
          },
          '나에게 배정',
        ),
    others.length ? pick : null,
    b.assigneeId
      ? h(
          'button',
          {
            disabled: off,
            onclick: async () => {
              if (await confirmAction('배정 해제', `${b.key}의 담당자(${b.assignee})를 비웁니다.`, '배정 해제'))
                void act(w, '배정을 해제했습니다.', () => backend.assignTicket(b.key, ''), redraw);
            },
          },
          '배정 해제',
        )
      : null,
  );

  // approvals
  const approvals = (a?.approvals ?? []).map((ap) =>
    h(
      'div',
      { class: 'approval' },
      h('p', {}, h('b', {}, ap.name || '승인'), ' 대기 중'),
      ap.approvers.length
        ? h('ul', {}, ...ap.approvers.map((p) => h('li', { class: p.decision }, `${p.name} · ${DECISION[p.decision] ?? p.decision}`)))
        : null,
      ap.canAnswer
        ? h(
            'div',
            { class: 'act-row' },
            h(
              'button',
              {
                class: 'primary',
                disabled: off,
                onclick: async () => {
                  if (await confirmAction('승인', `${b.key} "${b.summary}"을(를) 승인합니다. Jira에 바로 반영되며 되돌릴 수 없습니다.`, '승인'))
                    void act(w, '승인했습니다.', () => backend.answerApproval(b.key, ap.id, true).then(() => answered(b.key, true)), redraw);
                },
              },
              '승인',
            ),
            h(
              'button',
              {
                class: 'danger',
                disabled: off,
                onclick: async () => {
                  if (await confirmAction('반려', `${b.key} "${b.summary}"을(를) 반려합니다. Jira에 바로 반영되며 되돌릴 수 없습니다.`, '반려', true))
                    void act(w, '반려했습니다.', () => backend.answerApproval(b.key, ap.id, false).then(() => answered(b.key, false)), redraw);
                },
              },
              '반려',
            ),
          )
        : h('p', { class: 'quiet' }, '내가 답할 수 있는 승인이 아닙니다.'),
    ),
  );

  // An approval made by moving the box on (a workflow step, where there is no
  // service desk approval): the moves are shown as approve / reject. Jira lists
  // only the moves this user may make, so an empty list means it is not my call.
  const zone = snap.spaces.find((s) => s.id === b.space)?.zones.find((z) => z.id === b.zone);
  const byMove = !!zone?.approval && approvals.length === 0 && !!a;
  const decide = byMove ? (a?.transitions ?? []).filter((t) => !t.needs.length) : [];
  const stepApproval = byMove
    ? h(
        'div',
        { class: 'approval' },
        h('p', {}, h('b', {}, b.status), ' · 승인 대기 중'),
        decide.length
          ? h(
              'div',
              { class: 'act-row' },
              ...decide.map((t) => {
                const reject = t.toKind === 'returned';
                return h(
                  'button',
                  {
                    class: reject ? 'danger' : 'primary',
                    disabled: off,
                    onclick: async () => {
                      const what = reject ? '반려(취소)' : '승인';
                      if (await confirmAction(what, `${b.key} "${b.summary}"을(를) "${t.toName}"(으)로 옮깁니다. Jira에 바로 반영됩니다.`, t.name, reject))
                        void act(w, `"${t.toName}"(으)로 옮겼습니다.`, () => backend.moveTicket(b.key, t.id), redraw);
                    },
                  },
                  t.name,
                );
              }),
            )
          : h('p', { class: 'quiet' }, '내가 승인할 수 있는 단계가 아닙니다. 승인자가 처리하면 상자가 움직입니다.'),
      )
    : null;

  // Cancelling a request is kept away from the other moves, at the top of the
  // window, so that it is not pressed by mistake.
  const cancels = (a?.transitions ?? []).filter((t) => t.toKind === 'returned' && !decide.includes(t));
  if (w.cancelEl) {
    fill(
      w.cancelEl,
      ...cancels.map((t) =>
        t.needs.length
          ? h('button', { class: 'copy', disabled: true, title: `필수 입력(${t.needs.join(', ')})이 있어 Jira에서 진행해야 합니다.` }, `${t.name} · Jira에서`)
          : h(
              'button',
              {
                class: 'copy danger',
                disabled: off,
                onclick: async () => {
                  if (await confirmAction(t.name, `${b.key} "${b.summary}"을(를) "${t.toName}"(으)로 옮깁니다. 요청이 취소되며 Jira에 바로 반영됩니다.`, t.name, true))
                    void act(w, `"${t.toName}"(으)로 옮겼습니다.`, () => backend.moveTicket(b.key, t.id), redraw);
                },
              },
              t.name,
            ),
      ),
    );
  }

  // A box nobody holds says so at the top, with the one button that takes it.
  if (w.claimEl) {
    w.claimEl.hidden = !!b.assigneeId;
    fill(
      w.claimEl,
      h('span', {}, '담당자가 없는 상자입니다.'),
      h('button', { class: 'primary', disabled: off || spent || undefined, title: spent ? SPENT : undefined, onclick: () => void act(w, '나에게 배정했습니다.', () => backend.assignTicket(b.key, 'me'), redraw) }, '내가 담당'),
    );
  }

  // moves
  const moves = (a?.transitions ?? []).filter((t) => !decide.includes(t) && !cancels.includes(t)).map((t) =>
    t.needs.length
      ? h(
          'button',
          { disabled: true, title: `필수 입력(${t.needs.join(', ')})이 있어 Jira에서 진행해야 합니다.` },
          `${t.name} · Jira에서`,
        )
      : h(
          'button',
          {
            disabled: off,
            onclick: async () => {
              if (await confirmAction('상태 이동', `${b.key}을(를) "${b.status}"에서 "${t.toName}"(으)로 옮깁니다.`, t.name))
                void act(w, `"${t.toName}"(으)로 옮겼습니다.`, () => backend.moveTicket(b.key, t.id), redraw);
            },
          },
          t.toName && t.toName !== t.name ? `${t.name} → ${t.toName}` : t.name,
        ),
  );

  // comment: a service desk request takes internal notes and public answers,
  // a ticket of an ordinary project takes plain comments
  const desk = a?.serviceDesk ?? true;
  // A comment goes to the requester unless it is switched to an internal note.
  const draft = drafts.get(b.key) ?? { text: '', isPublic: true, who: [] };
  const codes: Snippet[] = (draft.codes ?? []).map((c) => ({ ...c }));
  const old = w.text;
  const focused = old && document.activeElement === old ? [old.selectionStart, old.selectionEnd] : null;
  // which code block had the cursor, so a redraw puts it back
  const oldEdits = w.commentBox ? [...w.commentBox.querySelectorAll<HTMLTextAreaElement>('textarea.code-edit')] : [];
  const editAt = oldEdits.findIndex((e) => e === document.activeElement);
  const editSel = editAt >= 0 ? [oldEdits[editAt].selectionStart, oldEdits[editAt].selectionEnd] : null;
  const text = h('textarea', { class: 'comment-text', rows: '2', placeholder: '댓글 쓰기 · @으로 멘션 · ``` 입력 후 Enter로 코드 블록', 'aria-label': `${b.key} 댓글`, disabled: off });
  w.text = text;
  text.value = draft.text;
  const send = h('button', { class: 'primary' });
  const audience = h('select', { 'aria-label': '댓글 공개 범위', disabled: off },
    h('option', { value: 'public' }, '요청자에게 답변 (공개)'),
    h('option', { value: 'internal' }, '내부 메모 (팀만 봄)'),
  );
  audience.value = draft.isPublic ? 'public' : 'internal';
  // What is sent: the text, then each code block as a ``` fence (the server turns those into Jira code).
  const composed = () =>
    [text.value.trimEnd(), ...codes.filter((c) => c.code.trim()).map((c) => '```' + c.lang + '\n' + c.code.replace(/\s+$/, '') + '\n```')]
      .filter(Boolean)
      .join('\n\n');
  const mode = () => (!desk ? 'plain' : audience.value === 'public' ? 'public' : 'internal');
  const keep = () => {
    drafts.set(b.key, { text: text.value, isPublic: audience.value === 'public', who: draft.who, codes: codes.map((c) => ({ ...c })) });
    send.disabled = w.busy || !a || !composed().trim(); // not before Jira said what kind of ticket this is
    // While it is on its way the button says so: nothing else is shown for a comment that went well.
    if (w.commenting) send.replaceChildren(h('i', { class: 'spin', 'aria-hidden': 'true' }), '등록하는 중');
    else send.textContent = { plain: '댓글 등록', public: '요청자에게 답변', internal: '내부 메모 남기기' }[mode()];
  };
  keep();
  text.addEventListener('input', keep);
  text.addEventListener('blur', () => flush(w));
  audience.addEventListener('change', keep);
  send.addEventListener('click', async () => {
    const body = composed().trim();
    const how = mode();
    if (!body || w.busy) return;
    // No question before and no notice after: the button says where it goes,
    // and the comment shows in the list once Jira has it.
    w.busy = w.commenting = true;
    redraw();
    try {
      await backend.addComment(b.key, body, how, draft.who.filter((p) => body.includes(`@${p.name}`)));
      drafts.delete(b.key);
      actions.delete(b.key);
      details.delete(b.key);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      w.busy = w.commenting = false;
      redraw();
    }
  });

  fill(
    host,
    h('h3', {}, '처리', busy ? h('span', { class: 'chip' }, 'Jira에 반영 중') : null),
    h('div', { class: 'act' }, h('span', { class: 'act-name' }, '담당자'), assign),
    ...approvers(w, a, redraw, backend, everyone),
    ...schedule(w, a, redraw, backend),
    ...approvals,
    stepApproval,
    a?.approvalsError ? h('p', { class: 'quiet' }, `승인 정보를 읽지 못했습니다: ${a.approvalsError}`) : null,
    error ? h('p', { class: 'error' }, `가능한 처리를 불러오지 못했습니다: ${error}`) : null,
    !a && !error
      ? h('p', { class: 'quiet' }, '가능한 처리를 불러오는 중입니다.')
      : a
        ? h('div', { class: 'act' }, h('span', { class: 'act-name' }, '이동'), moves.length ? h('div', { class: 'act-row' }, ...moves) : h('span', { class: 'quiet' }, byMove && decide.length ? '위의 승인 단계에서 처리합니다.' : '지금 옮길 수 있는 상태가 없습니다.'))
        : null,
  );
  // Writing a comment happens where the comments are read: at the top of that list.
  // Code is written in its own block under the text, like an attachment: numbered
  // lines, a language, its own remove button. What was selected moves into it.
  const blocks = h('div', { class: 'code-edits' });
  const addCode = (code = '', lang = 'sql') => {
    codes.push({ lang, code });
    paintCodes(codes.length - 1);
    keep();
  };
  const paintCodes = (focusAt = -1) => {
    blocks.replaceChildren(...codes.map((c, i) => codeEditor(c, !!off, keep, () => {
      codes.splice(i, 1);
      paintCodes();
      keep();
      text.focus();
    })));
    if (focusAt >= 0) blocks.querySelectorAll<HTMLTextAreaElement>('textarea.code-edit')[focusAt]?.focus();
  };
  paintCodes();
  const code = h('button', { type: 'button', class: 'code-btn', title: '코드 블록 추가 (선택한 글은 블록으로 옮깁니다)', disabled: off }, '</> 코드 블록');
  code.addEventListener('mousedown', (e) => e.preventDefault()); // the text area keeps its selection
  code.addEventListener('click', () => {
    const [from, to] = [text.selectionStart, text.selectionEnd];
    const picked = document.activeElement === text ? text.value.slice(from, to) : '';
    if (picked) text.value = text.value.slice(0, from) + text.value.slice(to);
    addCode(picked);
  });
  // ``` and Enter on a line of its own opens a block too, for those used to fences.
  text.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const at = text.selectionStart;
    const start = text.value.lastIndexOf('\n', at - 1) + 1;
    const m = /^\s*```\s*([\w+#-]*)\s*$/.exec(text.value.slice(start, at));
    if (!m || text.selectionEnd !== at) return;
    e.preventDefault();
    text.value = (text.value.slice(0, start) + text.value.slice(at)).replace(/\n$/, '');
    const lang = m[1] ? m[1].toLowerCase() : 'sql';
    addCode('', lang);
  });
  w.commentBox = h('div', { class: 'comment-box' }, withBar(text), blocks, h('div', { class: 'act-row' }, code, emojiButton(() => text, !!off), desk ? audience : null, send));
  blocks.addEventListener('focusout', () => flush(w));
  mentions(text, w.commentBox, draft.who, (q) => backend.findPeople(q), keep);
  w.el.querySelector('.comment-slot')?.replaceChildren(w.commentBox);
  if (focused) {
    text.focus();
    text.setSelectionRange(focused[0], focused[1]);
  } else if (editSel) {
    const e = blocks.querySelectorAll<HTMLTextAreaElement>('textarea.code-edit')[editAt];
    e?.focus();
    e?.setSelectionRange(editSel[0], editSel[1]);
  }
}

/** One code block being written: line numbers, the code, its language and a remove button. */
function codeEditor(c: Snippet, off: boolean, changed: () => void, remove: () => void) {
  const nums = h('div', { class: 'code-lines', 'aria-hidden': 'true' });
  const area = h('textarea', { class: 'code-edit', spellcheck: 'false', 'aria-label': '코드', placeholder: '코드를 붙여넣거나 입력하세요', disabled: off });
  area.value = c.code;
  // Long lines wrap: each number is as tall as its line, measured in a copy
  // of the text area's width that nobody sees.
  const measure = h('div', { class: 'code-measure', 'aria-hidden': 'true' });
  const lines = () => {
    const text = area.value.split('\n');
    if (nums.childElementCount !== text.length) nums.replaceChildren(...text.map((_, i) => h('span', {}, String(i + 1))));
    const cs = getComputedStyle(area);
    const inner = area.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (inner > 0) {
      measure.style.width = `${inner}px`;
      measure.replaceChildren(...text.map((l) => h('div', {}, l || ' ')));
      document.body.append(measure);
      const rows = [...measure.children].map((d) => (d as HTMLElement).offsetHeight);
      measure.remove();
      [...nums.children].forEach((n, i) => ((n as HTMLElement).style.height = `${rows[i] ?? 20}px`));
    }
    area.style.height = '0';
    area.style.height = `${Math.min(area.scrollHeight, 260)}px`;
    nums.scrollTop = area.scrollTop;
  };
  // the window is resized: the lines wrap anew
  let wide = 0;
  new ResizeObserver(() => {
    if (area.clientWidth === wide) return; // its own height changing is not a reason
    wide = area.clientWidth;
    lines();
  }).observe(area);
  area.addEventListener('input', () => {
    c.code = area.value;
    lines();
    changed();
  });
  area.addEventListener('scroll', () => (nums.scrollTop = area.scrollTop));
  // Tab indents inside the code instead of leaving it.
  area.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.isComposing) return;
    e.preventDefault();
    const [a, b] = [area.selectionStart, area.selectionEnd];
    area.value = area.value.slice(0, a) + '  ' + area.value.slice(b);
    area.setSelectionRange(a + 2, a + 2);
    area.dispatchEvent(new Event('input'));
  });
  const lang = h('select', { 'aria-label': '코드 언어', disabled: off }, ...LANGS.map(([v, name]) => h('option', { value: v }, name)));
  if (!LANGS.some(([v]) => v === c.lang)) lang.append(h('option', { value: c.lang }, c.lang));
  lang.value = c.lang;
  lang.addEventListener('change', () => {
    c.lang = lang.value;
    changed();
  });
  const drop = h('button', { type: 'button', class: 'code-drop', 'aria-label': '코드 블록 빼기', title: '코드 블록 빼기', disabled: off }, '×');
  drop.addEventListener('click', remove);
  const box = h('div', { class: 'code-edit-box' }, h('div', { class: 'code-edit-head' }, h('span', { class: 'code-edit-name' }, '</> 코드'), lang, drop), h('div', { class: 'code-edit-body' }, nums, area));
  requestAnimationFrame(lines);
  return box;
}

/** Does a form answer read as SQL or a script rather than prose? */
function looksLikeCode(v: string) {
  const sql = /^\s*(select|insert|update|delete|alter|create|drop|grant|revoke|truncate|rename|call|explain|with|set|use|begin|commit|show|db\.)\b/im;
  return sql.test(v) || /;\s*$/m.test(v) || (/^(\s{2,}|\t)\S/m.test(v) && /[(){};=]/.test(v));
}

/**
 * One answer of a form or field: short ones on a line, long ones full width.
 * A rich text field comes drawn by Jira (html) and is shown as written; a
 * plain answer that looks like code goes in a code block.
 */
function answer(label: string, value: string, html?: string, backend?: Backend) {
  const wide = value.includes('\n') || value.length > 40;
  const name = h('dt', {}, label || '(이름 없는 항목)');
  if (!wide) return h('div', { class: 'answer' }, name, h('dd', {}, value));
  if (html && backend) {
    name.append(copyButton(() => value));
    return h('div', { class: 'answer wide' }, name, h('dd', { class: 'plain' }, rich(html, backend)));
  }
  if (looksLikeCode(value)) {
    const pre = h('pre', {}, value);
    return h('div', { class: 'answer wide' }, name, h('dd', { class: 'plain' }, codeBlock(pre)));
  }
  name.append(copyButton(() => value));
  return h('div', { class: 'answer wide' }, name, h('dd', {}, value));
}

/** Sends files to the window's ticket and reads the ticket again. */
async function upload(w: Win, list: File[], backend: Backend) {
  if (!w.attach || !list.length) return;
  w.sending += list.length;
  renderDetail(w, backend);
  const sent = await sendFiles(backend, w.key, list);
  w.sending -= list.length;
  if (sent) {
    details.delete(w.key);
    toast(`${w.key}에 파일 ${sent}개를 붙였습니다.`);
  }
  if (wins.get(w.key) !== w) return;
  if (typing(w)) w.pending = () => renderDetail(w, backend);
  else renderDetail(w, backend);
}

/** Saves an attached file in the Downloads folder and offers to show it there. */
async function download(f: { id: string; name: string }, backend: Backend, button: HTMLButtonElement) {
  button.disabled = true;
  try {
    const path = await backend.saveAttachment(f.id);
    const name = path.split(/[\\/]/).pop() ?? f.name;
    toast(`다운로드 폴더에 저장했습니다: ${name}`, 'info', [{ label: '폴더에서 보기', run: () => void backend.revealFile(path).catch((e) => toast(errText(e), 'error')) }]);
  } catch (e) {
    toast(errText(e), 'error');
  } finally {
    button.disabled = false;
  }
}

/**
 * The files of a ticket: every ticket lists them and lets them be saved; on a
 * floor that takes files, more can be added.
 */
function files(w: Win, d: TicketDetail, backend: Backend) {
  const list = d.files ?? [];
  if (!w.attach && !list.length) return [];
  const pick = h('input', { type: 'file', multiple: true, hidden: true });
  pick.addEventListener('change', () => void upload(w, [...(pick.files ?? [])], backend));
  return [
    h('h3', {}, list.length ? `첨부 ${list.length}개` : '첨부'),
    list.length
      ? h(
          'ul',
          { class: 'files' },
          ...list.map((f) => {
            const save = h('button', { type: 'button', class: 'file', title: '다운로드 폴더에 저장' }, h('i', { class: /^image\//.test(f.mime) ? 'ico img' : 'ico', 'aria-hidden': 'true' }), h('span', { class: 'name' }, f.name), h('span', { class: 'get', 'aria-hidden': 'true' }, '↓'));
            save.addEventListener('click', () => void download(f, backend, save));
            return h('li', {}, save, h('span', { class: 'quiet' }, `${sizeText(f.size)} · ${f.author} · ${dateTime(f.created)}`));
          }),
        )
      : null,
    w.attach
      ? h(
          'p',
          { class: 'attach-bar' },
          pick,
          h('button', { type: 'button', disabled: w.sending > 0, onclick: () => pick.click() }, w.sending > 0 ? `${w.sending}개 올리는 중…` : '파일 추가'),
          h('span', { class: 'quiet' }, '이 창에 끌어다 놓거나 붙여넣어도 됩니다.'),
        )
      : null,
  ];
}

function renderDetail(w: Win, backend: Backend) {
  const host = w.detailEl;
  if (!host) return;
  const b = w.box;
  const entry = details.get(b.key);
  if (!entry || entry.updated !== b.updated) {
    details.set(b.key, { updated: b.updated });
    fill(host, h('p', { class: 'quiet' }, '내용을 불러오는 중입니다.'));
    if (w.talkEl) fill(w.talkEl, h('h3', {}, '댓글'), h('p', { class: 'quiet' }, '댓글을 불러오는 중입니다.'));
    backend.ticketDetail(b.key).then(
      (detail) => details.set(b.key, { updated: b.updated, detail }),
      (e) => details.set(b.key, { updated: b.updated, error: errText(e) }),
    ).finally(() => {
      // Draw only if the window is still open.
      if (wins.get(w.key) !== w) return;
      // Redrawing moves the comment box: wait while someone is typing in it.
      if (typing(w)) w.pending = () => renderDetail(w, backend);
      else renderDetail(w, backend);
    });
    return;
  }
  if (entry.error) {
    fill(host, h('p', { class: 'error' }, `내용을 불러오지 못했습니다: ${entry.error}`));
    if (w.talkEl) fill(w.talkEl, h('h3', {}, '댓글'));
    return;
  }
  const d = entry.detail;
  if (!d) {
    fill(host, h('p', { class: 'quiet' }, '내용을 불러오는 중입니다.'));
    return;
  }
  // Requests made from a form keep their content in the form, so forms come
  // first. Unanswered questions are left out.
  const forms = d.forms.map((f) => {
    const answered = f.answers.filter((a) => a.value.trim());
    return h(
      'section',
      { class: 'form' },
      h('h3', {}, f.name || '양식', f.submitted ? null : h('span', { class: 'chip' }, '작성 중')),
      answered.length
        ? h(
            'dl',
            {},
            ...answered.map((a) => answer(a.label, a.value)),
          )
        : h('p', { class: 'quiet' }, '작성된 항목이 없습니다.'),
    );
  });
  const hasDescription = d.descriptionHtml.trim() !== '';
  // what was filled in when it was made: the fields of its create screen (no service desk form)
  const made = d.fields?.length
    ? h('section', { class: 'form' }, h('h3', {}, '요청 항목'), h('dl', {}, ...d.fields.map((a) => answer(a.label, a.value, a.html, backend))))
    : null;
  fill(
    host,
    made,
    d.fieldsError ? h('p', { class: 'error' }, `요청 항목을 불러오지 못했습니다: ${d.fieldsError}`) : null,
    ...forms,
    d.formsError ? h('p', { class: 'error' }, `양식을 불러오지 못했습니다: ${d.formsError}`) : null,
    // A ticket with forms and no description does not need an empty heading.
    hasDescription || forms.length === 0 ? h('h3', {}, '설명') : null,
    hasDescription ? rich(d.descriptionHtml, backend) : forms.length === 0 ? h('p', { class: 'quiet' }, '설명이 없습니다.') : null,
    ...files(w, d, backend),
  );
  paintRemote(w, d, backend);
  if (!w.talkEl) return;
  fill(
    w.talkEl,
    h('h3', {}, d.comments.length ? `댓글 ${d.comments.length}개` : '댓글'),
    d.comments.length
      ? h(
          'ol',
          { class: 'comments' },
          // the newest first, just under the box to answer in
          ...[...d.comments].reverse().map((c) =>
            h(
              'li',
              { class: c.internal ? 'internal' : '' },
              h(
                'p',
                { class: 'meta' },
                h('b', {}, c.author),
                ` · ${dateTime(c.created)}`,
                c.edited ? h('span', { class: 'quiet', title: '작성 후 수정된 댓글입니다' }, ' · 수정됨') : null,
                c.internal ? h('span', { class: 'chip' }, '내부 메모') : null,
                c.mine ? commentTools(w, c, backend) : null,
              ),
              edits.get(w.key)?.id === c.id ? commentEditor(w, c, backend) : rich(c.bodyHtml, backend),
            ),
          ),
        )
      : h('p', { class: 'quiet' }, '댓글이 없습니다.'),
  );
}

// ---- changing and taking back my own comments ----

/** A comment being changed, by ticket: kept apart so a redraw does not lose it. */
const edits = new Map<string, { id: string; text: string; codes: Snippet[]; mentioned: { id: string; name: string }[] }>();

/**
 * Splits a comment's text into its prose and the code blocks at its end
 * (``` fences), as the comment box holds them. null when there is prose after
 * a code block (a block in the middle): that one is changed as plain text.
 */
export function splitCode(text: string): { prose: string; codes: Snippet[] } | null {
  const prose: string[] = [];
  const codes: Snippet[] = [];
  let open: Snippet | null = null;
  let lines: string[] = [];
  for (const line of text.split('\n')) {
    const fence = /^\s*```\s*([\w+#-]*)\s*$/.exec(line);
    if (open) {
      if (fence && !fence[1]) {
        open.code = lines.join('\n');
        codes.push(open);
        open = null;
      } else lines.push(line);
    } else if (fence) {
      open = { lang: fence[1].toLowerCase(), code: '' };
      lines = [];
    } else if (codes.length) {
      if (line.trim()) return null; // prose after a block
    } else prose.push(line);
  }
  if (open) return null; // a block never closed
  return { prose: prose.join('\n').trimEnd(), codes };
}

/** "수정" and "삭제" beside my own comment. */
function commentTools(w: Win, c: TicketComment, backend: Backend) {
  const busy = w.busy || undefined;
  const change = h(
    'button',
    {
      type: 'button',
      class: 'c-tool',
      disabled: busy || !c.text || undefined,
      title: c.text ? '댓글 수정' : '그림·표·링크·제목이 있는 댓글은 Jira에서 수정합니다',
      onclick: () => {
        const split = splitCode(c.text);
        edits.set(w.key, { id: c.id, text: split ? split.prose : c.text, codes: split ? split.codes.map((x) => ({ ...x })) : [], mentioned: c.mentioned });
        renderDetail(w, backend);
        w.talkEl?.querySelector<HTMLTextAreaElement>('.c-edit textarea.c-edit-text')?.focus();
      },
    },
    '수정',
  );
  const drop = h(
    'button',
    {
      type: 'button',
      class: 'c-tool danger',
      disabled: busy,
      onclick: async () => {
        if (!(await confirmAction('댓글을 삭제할까요?', `${dateTime(c.created)}에 쓴 댓글을 Jira에서 지웁니다. 되돌릴 수 없습니다.`, '삭제', true))) return;
        edits.delete(w.key);
        void act(w, '댓글을 삭제했습니다.', () => backend.deleteComment(w.key, c.id), () => renderDetail(w, backend));
      },
    },
    '삭제',
  );
  return h('span', { class: 'c-tools' }, change, drop);
}

/** The comment being changed: its text and code blocks as in the comment box, and save or cancel. */
function commentEditor(w: Win, c: TicketComment, backend: Backend) {
  const e = edits.get(w.key)!;
  const text = h('textarea', { class: 'c-edit-text', rows: '3', 'aria-label': '댓글 수정' });
  text.value = e.text;
  text.addEventListener('input', () => (e.text = text.value));
  const blocks = h('div', { class: 'code-edits' });
  const paint = () =>
    blocks.replaceChildren(
      ...e.codes.map((x, i) =>
        codeEditor(x, false, () => {}, () => {
          e.codes.splice(i, 1);
          paint();
        }),
      ),
    );
  paint();
  const code = h('button', { type: 'button', class: 'code-btn' }, '</> 코드 블록');
  code.addEventListener('click', () => {
    e.codes.push({ lang: 'sql', code: '' });
    paint();
    blocks.querySelectorAll<HTMLTextAreaElement>('textarea.code-edit')[e.codes.length - 1]?.focus();
  });
  const composed = () =>
    [e.text.trimEnd(), ...e.codes.filter((x) => x.code.trim()).map((x) => '```' + x.lang + '\n' + x.code.replace(/\s+$/, '') + '\n```')].filter(Boolean).join('\n\n');
  const cancel = h('button', { type: 'button' }, '취소');
  cancel.addEventListener('click', () => {
    edits.delete(w.key);
    renderDetail(w, backend);
  });
  const save = h('button', { type: 'button', class: 'primary' }, '저장');
  save.addEventListener('click', () => {
    const body = composed().trim();
    if (!body) return toast('댓글 내용을 입력해 주세요. 지우려면 삭제를 누르세요.', 'error');
    edits.delete(w.key);
    void act(w, '댓글을 수정했습니다.', () => backend.editComment(w.key, c.id, body, e.mentioned.filter((p) => body.includes(`@${p.name}`))), () => renderDetail(w, backend));
  });
  text.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation(); // the edit goes, not the window
      cancel.click();
    }
  });
  const box = h('div', { class: 'c-edit comment-box' }, withBar(text), blocks, h('div', { class: 'act-row' }, code, emojiButton(() => text), cancel, save));
  blocks.addEventListener('focusout', () => flush(w));
  text.addEventListener('blur', () => flush(w));
  return box;
}

/** Draws a window's content for its ticket as it is in this snapshot. */
function draw(w: Win, snap: Snapshot, backend: Backend) {
  if (typing(w) && !w.busy) {
    w.pending = () => draw(w, snap, backend);
    return;
  }
  w.pending = null;
  const b = w.box;
  w.attach = !!snap.spaces.find((s) => s.id === b.space)?.attach;
  // A window is redrawn on every refresh: keep the reader's place.
  const scroll = w.body.scrollTop;
  const zone = snap.spaces.find((s) => s.id === b.space)?.zones.find((z) => z.id === b.zone);
  w.detailEl = h('div', { class: 'tw-detail' });
  w.talkEl = h('div', { class: 'tw-talk' });
  w.actionsEl = h('section', { class: 'tw-actions' });
  w.cancelEl = h('span', { class: 'tw-cancel' });
  w.claimEl = null; // the assign button sits with the actions; the pill line says "미배정"
  // Minimised, the title bar shows the type as a colour only, then the number and the summary.
  w.el.querySelector('.tw-title')!.replaceChildren(
    h('span', { class: `tag tag-${b.tag || 'gray'}`, title: b.type }, h('span', { class: 'tag-name' }, b.type)),
    h('b', {}, b.key),
    h('span', { class: 'tw-sum', title: b.summary }, b.summary),
  );
  const lead = h(
    'div',
    { class: 'tw-top' },
    h(
      'p',
      { class: 'key' },
      b.key,
      copyButton(() => b.key),
      copyButton(() => b.url, '링크 복사'),
      h('button', { class: 'copy', type: 'button', onclick: () => backend.openUrl(b.url) }, 'Jira에서 열기'),
      mineMade(b, snap) ? h('button', { class: 'copy', type: 'button', title: '제목, 내용과 이 유형의 항목을 고칩니다', onclick: () => void editTicket(b, snap, backend) }, '수정') : null,
      w.cancelEl,
    ),
    h('h2', {}, b.summary),
    pills(b, zone?.name, sameDayClashes(snap, b)),
  );
  const read = h(
    'div',
    { class: 'tw-col tw-read' },
    h(
      'dl',
      {},
      row('담당자', b.assignee || '미배정'),
      row('요청자', b.reporter),
      row('우선순위', b.priority),
      row('접수', dateTime(b.created)),
      row('구역 도착', dateTime(b.enteredAt)),
      row('경과', ageLine(b, snap)),
      row('대상 DB', b.targets?.length ? h('span', { class: 'dbs' }, ...b.targets.map((t) => h('code', {}, t))) : undefined),
    ),
    b.path?.length
      ? h(
          'div',
          { class: 'route' },
          h('h3', {}, '경로'),
          h(
            'ol',
            {},
            ...b.path.map((s) =>
              h('li', { class: s.state }, h('span', { class: 'stamp', 'aria-hidden': 'true' }, s.state === 'done' ? '✓' : ''), s.name),
            ),
          ),
        )
      : null,
    linksList(w, snap, backend),
    relatedList(b, snap),
    w.detailEl,
  );
  const todo = h('div', { class: 'tw-col tw-do' }, w.actionsEl, w.talkEl);
  // Two columns when the window is wide: what to read on the left, what to do on
  // the right. Narrow, the two stack. The box to answer in stays at the bottom.
  const scrolls = [...w.body.querySelectorAll<HTMLElement>('.tw-col')].map((c) => c.scrollTop);
  fill(w.body, lead, h('div', { class: 'tw-cols' }, read, todo));
  renderActions(w, snap, backend);
  renderDetail(w, backend);
  paintViewers(w);
  w.body.scrollTop = scroll;
  [read, todo].forEach((c, i) => (c.scrollTop = scrolls[i] ?? 0));
}

/** A ticket I made: it can be changed from its window. */
const mineMade = (b: Box, snap: Snapshot) => {
  const me = snap.members.find((m) => m.me)?.id;
  return !!me && b.reporterId === me;
};

function editTicket(b: Box, snap: Snapshot, backend: Backend) {
  const me = snap.members.find((m) => m.me);
  const people = snap.members.filter((m) => !m.me && m.space === b.space).filter((m, i, all) => all.findIndex((x) => x.id === m.id) === i).map((m) => ({ id: m.id, name: m.name }));
  const tickets = snap.boxes.filter((x) => x.space === b.space && x.key !== b.key).map((x) => ({ key: x.key, summary: x.summary }));
  void openTicketEdit(backend, b, { me: me?.name ?? '나', people, tickets, find: (q) => backend.findPeople(q) });
}

/** The line under the title: where the box is and what is due, always in sight. */
function pills(b: Box, zone: string | undefined, clashes: ReturnType<typeof sameDayClashes> = []) {
  const at = b.deploy ? dateTime(b.deploy) : '';
  const route = b.path?.length ? b.path : null;
  return h(
    'div',
    { class: 'tw-pills' },
    h('span', { class: 'pill status', title: zone ? `구역: ${zone}` : undefined }, b.status),
    h('span', { class: 'pill viewers', hidden: true }),
    zone ? h('span', { class: 'pill' }, zone) : null,
    b.assigneeId ? null : h('span', { class: 'pill loose', title: '담당자가 없는 상자입니다. 처리에서 나에게 배정할 수 있습니다' }, '미배정'),
    b.stale ? h('span', { class: 'pill stale', title: '오래 머문 상자입니다' }, '묵음') : null,
    b.urgent ? h('span', { class: 'pill urgent' }, '긴급') : null,
    b.reply ? h('span', { class: 'pill reply', title: dateTime(b.reply) }, '요청자 답변') : null,
    at ? h('span', { class: 'pill deploy', title: '운영 배포 일시' }, `배포 ${at}`) : null,
    clashes.length ? h('span', { class: 'pill samedb', title: `같은 날 같은 DB에 배포: ${clashText(clashes)}` }, `같은 날 같은 DB ${clashes.length}건`) : null,
    b.blocked
      ? h('span', { class: 'pill blocked', title: `먼저 끝나야 하는 티켓: ${(b.links ?? []).filter((l) => l.blocker && l.category !== 'done').map((l) => `${l.key} (${l.status})`).join(', ')}` }, '차단됨')
      : b.links?.length
        ? h('span', { class: 'pill', title: (b.links ?? []).map((l) => `${l.key} ${l.summary}`).join('\n') }, `연결 ${b.links.length}`)
        : null,
    route
      ? h(
          'span',
          { class: 'mini-route', 'aria-label': `경로 ${route.map((s) => s.name).join(' → ')}` },
          ...route.map((s) => h('i', { class: s.state, title: s.name })),
        )
      : null,
  );
}


export interface TicketHooks {
  /** A window came to the front: its box is the one marked in the room. */
  onFocus(key: string): void;
  onClose(key: string): void;
  /** Opens another ticket (one named in this one), on its floor. */
  onOpen?(key: string): void;
}

let opener: ((key: string) => void) | undefined;

/** Hands a ticket to the roof garden's cargo lift; null while the roof is off. */
let lifter: ((b: Box) => void) | null = null;
export function setLift(fn: ((b: Box) => void) | null) {
  lifter = fn;
  document.querySelectorAll<HTMLButtonElement>('.tw .tw-lift').forEach((x) => (x.hidden = !fn));
}

/** How Jira's link words read here; anything else is shown as Jira words it. */
const RELATION: Record<string, string> = {
  'is blocked by': '막힘 (선행 필요)',
  blocks: '막고 있음',
  'relates to': '관련',
  clones: '복제함',
  'is cloned by': '복제됨',
  duplicates: '중복',
  'is duplicated by': '중복됨',
  causes: '원인',
  'is caused by': '원인 티켓',
};
const CATEGORY: Record<string, string> = { new: '할 일', indeterminate: '진행 중', done: '완료' };

/**
 * The tickets this one is linked to, by how they stand to it: those in the
 * centre open their window, those elsewhere (another project or service
 * desk) open in Jira. Links outside the site are filled in with the detail.
 */
function linksList(w: Win, snap: Snapshot, backend: Backend) {
  const b = w.box;
  const links = b.links ?? [];
  const inCentre = new Set(snap.boxes.map((x) => x.key));
  const groups = new Map<string, NonNullable<Box['links']>>();
  // blockers first, then by how Jira words the link
  for (const l of [...links].sort((x, y) => Number(y.blocker) - Number(x.blocker))) groups.set(l.relation, [...(groups.get(l.relation) ?? []), l]);
  const browse = (key: string) => b.url.replace(/[^/]+$/, encodeURIComponent(key));
  const redraw = () => draw(w, snap, backend);
  const add = h(
    'button',
    { type: 'button', class: 'link-add', 'aria-expanded': String(!!w.linkForm), disabled: w.busy || undefined, onclick: () => {
      if (w.linkForm) w.linkForm = null;
      else w.linkForm = linkForm(w, backend, redraw);
      redraw();
      w.linkForm?.querySelector<HTMLInputElement>('input')?.focus();
    } },
    w.linkForm ? '닫기' : '+ 연결',
  );
  return h(
    'div',
    { class: 'links' },
    h('h3', {}, '연결된 티켓', h('span', { class: 'n' }, String(links.length)), add),
    w.linkForm,
    ...[...groups].map(([relation, list]) =>
      h(
        'div',
        { class: 'link-group' },
        h('p', { class: 'rel' }, RELATION[relation.toLowerCase()] ?? relation),
        h(
          'ul',
          {},
          ...list.map((l) => {
            const here = inCentre.has(l.key);
            const open = l.blocker && l.category !== 'done';
            return h(
              'li',
              {},
              h(
                'button',
                {
                  type: 'button',
                  class: `${open ? 'blocking' : ''}${l.category === 'done' ? ' done' : ''}`,
                  title: here ? `${l.key} 창 열기` : `${l.key} Jira에서 열기`,
                  onclick: () => (here ? opener?.(l.key) : backend.openUrl(browse(l.key))),
                },
                h('b', {}, l.key),
                here ? null : h('span', { class: 'ext' }, '외부'),
                h('span', { class: 'sum' }, l.summary),
                h('span', { class: `cat cat-${l.category}`, title: CATEGORY[l.category] ?? '' }, l.status),
              ),
              l.id
                ? h(
                    'button',
                    {
                      type: 'button',
                      class: 'unlink',
                      title: `${l.key} 연결 끊기`,
                      'aria-label': `${l.key} 연결 끊기`,
                      disabled: w.busy || undefined,
                      onclick: async () => {
                        if (!(await confirmAction('연결을 끊을까요?', `${b.key} ↔ ${l.key} (${RELATION[l.relation.toLowerCase()] ?? l.relation}) 연결을 Jira에서 지웁니다. 티켓은 그대로 남습니다.`, '끊기', true))) return;
                        void act(w, `${l.key} 연결을 끊었습니다.`, async () => {
                          const now = await backend.unlinkTicket(b.key, l.id!);
                          if (now) w.box = { ...w.box, links: now };
                        }, redraw);
                      },
                    },
                    '×',
                  )
                : null,
            );
          }),
        ),
      ),
    ),
    links.length ? null : w.linkForm ? null : h('p', { class: 'quiet none' }, '연결된 티켓이 없습니다.'),
    h('div', { class: 'remote' }),
  );
}

/** The kinds of link the site has, read once. */
let linkKinds: Promise<LinkKind[]> | null = null;

/**
 * The form that links this ticket to another: how it stands to it (both
 * wordings of each kind) and which ticket, picked from Jira as it is typed.
 */
function linkForm(w: Win, backend: Backend, redraw: () => void) {
  const kind = h('select', { 'aria-label': '관계' }, h('option', { value: '' }, '관계 불러오는 중…'));
  const input = h('input', { type: 'text', placeholder: '티켓 키나 제목 (예: REQ-12)', 'aria-label': '연결할 티켓', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const list = h('ul', { class: 'link-picks', role: 'listbox' });
  const go = h('button', { type: 'button', class: 'primary', disabled: true }, '연결');
  let picked = '';
  let wait: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  const ready = () => ((go as HTMLButtonElement).disabled = !kind.value || !picked);
  const choose = (key: string, summary: string) => {
    picked = key;
    input.value = summary ? `${key} ${summary}` : key;
    list.replaceChildren();
    ready();
  };
  input.addEventListener('input', () => {
    picked = /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(input.value.trim()) ? input.value.trim().toUpperCase() : '';
    ready();
    clearTimeout(wait);
    const q = input.value.trim();
    if (!q) return void list.replaceChildren();
    const n = ++asked;
    wait = setTimeout(() => {
      backend.pickTickets(w.key, q).then(
        (found) => {
          if (n !== asked) return;
          list.replaceChildren(
            ...found.map((p) => h('li', {}, h('button', { type: 'button', onmousedown: (e: Event) => e.preventDefault(), onclick: () => choose(p.key, p.summary) }, h('b', {}, p.key), h('span', {}, p.summary)))),
            ...(found.length ? [] : [h('li', { class: 'quiet' }, '맞는 티켓이 없습니다.')]),
          );
        },
        (e) => n === asked && list.replaceChildren(h('li', { class: 'error' }, errText(e))),
      );
    }, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !(go as HTMLButtonElement).disabled) {
      e.preventDefault();
      (go as HTMLButtonElement).click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      w.linkForm = null;
      redraw();
    }
  });
  input.addEventListener('blur', () => flush(w));
  kind.addEventListener('change', ready);
  go.addEventListener('click', () => {
    const [id, side] = kind.value.split('|');
    const target = picked;
    void act(w, `${target} 연결을 만들었습니다.`, async () => {
      const now = await backend.linkTicket(w.key, id, side === 'out', target);
      if (now) w.box = { ...w.box, links: now };
      w.linkForm = null;
    }, redraw);
  });
  linkKinds ??= backend.linkKinds().catch((e) => {
    linkKinds = null;
    throw e;
  });
  linkKinds.then(
    (kinds) => {
      const opts: HTMLElement[] = [];
      // the everyday one first, then each kind from both ends (once when both read the same)
      for (const k of [...kinds].sort((a, b) => Number(b.name === 'Relates') - Number(a.name === 'Relates'))) {
        // as this ticket stands to the other: "막힘 (선행 필요) · is blocked by"
        const label = (x: string) => (RELATION[x.toLowerCase()] ? `${RELATION[x.toLowerCase()]} · ${x}` : x);
        opts.push(h('option', { value: `${k.id}|out` }, label(k.outward)));
        if (k.inward.toLowerCase() !== k.outward.toLowerCase()) opts.push(h('option', { value: `${k.id}|in` }, label(k.inward)));
      }
      kind.replaceChildren(...opts);
      ready();
    },
    (e) => kind.replaceChildren(h('option', { value: '' }, `관계를 불러오지 못했습니다: ${errText(e)}`)),
  );
  return h('div', { class: 'link-form' }, h('div', { class: 'link-row' }, kind, go), input, list);
}

/** Links outside the Jira site, read with the ticket's detail, under the linked tickets. */
function paintRemote(w: Win, d: TicketDetail, backend: Backend) {
  const host = w.el.querySelector<HTMLElement>('.links .remote');
  const box = w.el.querySelector<HTMLElement>('.links');
  if (!host || !box) return;
  const list = d.remote ?? [];
  if (!list.length) return void host.replaceChildren();
  box.hidden = false;
  host.replaceChildren(
    h('p', { class: 'rel' }, '외부 링크'),
    h(
      'ul',
      {},
      ...list.map((r) =>
        h(
          'li',
          {},
          h(
            'button',
            { type: 'button', class: r.resolved ? 'done' : '', title: r.url, onclick: () => backend.openUrl(r.url) },
            h('span', { class: 'sum' }, r.title),
            r.app || r.relation ? h('span', { class: 'cat' }, [r.relation, r.app].filter(Boolean).join(' · ')) : null,
            r.resolved === true ? h('span', { class: 'cat cat-done' }, '완료') : null,
          ),
        ),
      ),
    ),
  );
}

/** The other open requests on this ticket's databases, each a way to its window. */
function relatedList(b: Box, snap: Snapshot) {
  const clash = new Set(sameDayClashes(snap, b).map((l) => l.box.key));
  // the ones going out the same day first, then the oldest
  const list = related(snap, b).sort((x, y) => Number(clash.has(y.box.key)) - Number(clash.has(x.box.key)));
  if (!list.length) return null;
  return h(
    'div',
    { class: 'related' },
    h('h3', {}, '같은 DB의 열린 요청', h('span', { class: 'n' }, String(list.length))),
    h(
      'ul',
      {},
      ...list.slice(0, 8).map((l) =>
        h(
          'li',
          {},
          h(
            'button',
            { type: 'button', class: clash.has(l.box.key) ? 'clash' : '', title: `${l.box.key} 열기`, onclick: () => opener?.(l.box.key) },
            h('b', {}, l.box.key),
            h('span', { class: 'sum' }, l.box.summary),
            h(
              'span',
              { class: 'meta', title: l.dbs.join('\n') },
              h('span', { class: 'db' }, l.dbs.join(', ')),
              h('span', { class: 'rest' }, l.box.status, l.box.deploy ? ` · 배포 ${dateTime(l.box.deploy)}` : '', clash.has(l.box.key) ? h('em', {}, ' · 같은 날 배포') : null),
            ),
          ),
        ),
      ),
    ),
    list.length > 8 ? h('p', { class: 'quiet' }, `외 ${list.length - 8}건`) : null,
  );
}

/** The highest a window may go: just under the top bar, which it never covers. */
function topLimit() {
  const bar = document.getElementById('hud')?.getBoundingClientRect();
  const host = document.getElementById('windows')?.getBoundingClientRect();
  return bar && host && bar.height ? Math.round(bar.bottom - host.top + 10) : 74;
}

/** How wide the icon rail on that side is (0 when there is none). */
function railWidth(side: 'left' | 'right') {
  return document.getElementById(`rail-${side}`)?.getBoundingClientRect().width ?? 0;
}

const MIN_W = 380;
const MIN_H = 240;
const SIZE_KEY = 'argusdesk.ticketSize';

/** The size a window was last resized to: new windows open at it. */
function keptSize(): { w: number; h: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null') as { w?: unknown; h?: unknown } | null;
    return v && typeof v.w === 'number' && typeof v.h === 'number' ? { w: v.w, h: v.h } : null;
  } catch {
    return null;
  }
}

function keepSize(w: number, h: number) {
  try {
    localStorage.setItem(SIZE_KEY, JSON.stringify({ w: Math.round(w), h: Math.round(h) }));
  } catch {
    // kept for this run's windows only
  }
}

function markMax(w: Win) {
  w.el.classList.toggle('maxed', !!w.max);
  const grow = w.el.querySelector<HTMLElement>('.grow')!;
  grow.textContent = w.max ? '❐' : '□';
  grow.title = w.max ? '원래 크기로 (제목 두 번 클릭)' : '크게 보기 (제목 두 번 클릭)';
  grow.setAttribute('aria-label', `${w.key} 창 ${w.max ? '원래 크기로' : '크게 보기'}`);
}

/** Fills the room between the rails with a window, or puts it back where it was. */
function setMax(w: Win, on: boolean) {
  const host = w.el.parentElement;
  if (!host || on === !!w.max) return;
  if (w.min) setMin(w, false);
  const st = w.el.style;
  if (on) {
    w.max = { left: st.left, top: st.top, w: st.width, h: st.height };
    const left = railWidth('left') + 24;
    st.left = `${left}px`;
    st.top = `${topLimit()}px`;
    st.width = `${host.clientWidth - left - railWidth('right') - 24}px`;
    st.height = `${host.clientHeight - topLimit() - 12}px`;
  } else if (w.max) {
    ({ left: st.left, top: st.top, w: st.width, h: st.height } = w.max);
    w.max = null;
  }
  markMax(w);
}

/** Shrinks a window to its title bar, or opens it out again at the size it had. */
function setMin(w: Win, min: boolean) {
  if (w.min === min) return;
  if (min && w.max) setMax(w, false);
  w.min = min;
  if (min) {
    w.size = { w: w.el.style.width, h: w.el.style.height };
    w.el.style.width = '';
    w.el.style.height = '';
  } else {
    w.el.style.width = w.size.w;
    w.el.style.height = w.size.h;
  }
  w.el.classList.toggle('mini', min);
  const fold = w.el.querySelector<HTMLElement>('.fold')!;
  fold.textContent = min ? '▢' : '–';
  fold.title = min ? '펼치기' : '최소화';
  fold.setAttribute('aria-label', `${w.key} 창 ${min ? '펼치기' : '최소화'}`);
}

function front(w: Win, hooks: TicketHooks) {
  w.el.style.zIndex = String(++top);
  // A window dragged out of sight comes back when it is asked for.
  const host = w.el.parentElement;
  if (host && (w.el.offsetLeft > host.clientWidth - 120 || w.el.offsetTop > host.clientHeight - 60 || w.el.offsetLeft + w.el.offsetWidth < 120)) {
    w.el.style.left = `${Math.max(railWidth('left') + 24, host.clientWidth - w.el.offsetWidth - railWidth('right') - 24)}px`;
    w.el.style.top = `${topLimit()}px`;
  }
  wins.forEach((o) => o.el.classList.toggle('front', o === w));
  hooks.onFocus(w.key);
}

function close(w: Win, hooks: TicketHooks) {
  w.el.remove();
  wins.delete(w.key);
  // What was read for the window goes with it: opened again, the ticket is read again.
  details.delete(w.key);
  actions.delete(w.key);
  hooks.onClose(w.key);
}

/**
 * Opens a ticket in its own window, or brings its window to the front if it
 * is open already. Windows float over the room, can be dragged by their title
 * and resized, and several can stay open side by side.
 */
export function openTicket(b: Box, snap: Snapshot, backend: Backend, hooks: TicketHooks) {
  opener = hooks.onOpen;
  const host = document.getElementById('windows')!;
  let w = wins.get(b.key);
  if (w) {
    w.box = b;
    w.el.classList.toggle('gone', !snap.boxes.some((x) => x.key === b.key));
    setMin(w, false);
    front(w, hooks);
    draw(w, snap, backend);
    return;
  }
  // Room for one more: the window opened longest ago goes.
  if (wins.size >= MAX_WINDOWS) close(wins.values().next().value!, hooks);

  const title = h('div', { class: 'tw-title' });
  const shut = h('button', { class: 'close', 'aria-label': `${b.key} 창 닫기` }, '×');
  const fold = h('button', { class: 'close fold', 'aria-label': `${b.key} 창 최소화`, title: '최소화' }, '–');
  const grow = h('button', { class: 'close grow', 'aria-label': `${b.key} 창 크게 보기`, title: '크게 보기 (제목 두 번 클릭)' }, '□');
  const lift = h('button', { class: 'close tw-lift', 'aria-label': `${b.key}을 AI 사무실에 맡기기`, title: 'AI 사무실에 1:1 대화나 프로젝트(여러 에이전트)로 맡깁니다', hidden: !lifter || undefined }, 'AI 사무실에 맡기기');
  lift.addEventListener('click', () => lifter?.(win.box));
  const head = h('header', { class: 'tw-head' }, title, h('span', { class: 'tw-buttons' }, lift, fold, grow, shut));
  const body = h('div', { class: 'tw-body' });
  const foot = h('footer', { class: 'tw-foot' }, h('div', { class: 'comment-slot' }));
  const edges = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => h('div', { class: `tw-edge ${d}`, 'data-edge': d, 'aria-hidden': 'true' }));
  const el = h('section', { class: 'tw', role: 'dialog', 'aria-label': `${b.key} ${b.summary}` }, head, body, foot, ...edges);
  const win: Win = { key: b.key, box: b, el, body, actionsEl: null, detailEl: null, talkEl: null, cancelEl: null, claimEl: null, min: false, max: null, size: { w: '', h: '' }, text: null, commentBox: null, busy: false, commenting: false, attach: false, sending: 0, pending: null, linkForm: null };
  if (!snap.boxes.some((x) => x.key === b.key)) el.classList.add('gone'); // found in Jira, not on the floor
  w = win;
  wins.set(b.key, win);

  // Each new window opens a step down and to the left of the last, from the right edge.
  const n = wins.size - 1;
  // Wide enough for two columns when the screen allows, left of the right rail.
  const right = railWidth('right') + 24;
  const room = host.clientWidth - right - railWidth('left') - 36;
  const kept = keptSize();
  const width = Math.max(380, Math.min(kept?.w ?? 860, room));
  el.style.width = `${width}px`;
  if (kept) el.style.height = `${Math.max(240, Math.min(kept.h, host.clientHeight - topLimit() - n * 30 - 12))}px`;
  el.style.left = `${Math.max(railWidth('left') + 24, host.clientWidth - width - right - n * 32)}px`;
  el.style.top = `${topLimit() + n * 30}px`;

  shut.addEventListener('click', () => close(win, hooks));
  // Minimised, a window is just its title bar: small, and still movable.
  fold.addEventListener('click', () => setMin(win, !win.min));
  // Bigger: the window fills the room between the rails; again, back where it was.
  grow.addEventListener('click', () => setMax(win, !win.max));
  head.addEventListener('dblclick', (e) => {
    if (!(e.target as HTMLElement).closest('button')) setMax(win, !win.max);
  });
  // Any edge or corner resizes the window; the size is kept for the next ones.
  edges.forEach((edge) =>
    edge.addEventListener('pointerdown', (e) => {
      if (win.min) return;
      e.preventDefault();
      e.stopPropagation();
      const d = edge.dataset.edge!;
      const start = { x: e.clientX, y: e.clientY, l: el.offsetLeft, t: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
      edge.setPointerCapture(e.pointerId);
      el.classList.add('sizing');
      if (win.max) {
        win.max = null;
        markMax(win);
      }
      const move = (m: PointerEvent) => {
        const dx = m.clientX - start.x;
        const dy = m.clientY - start.y;
        let { l, t, w, h: ht } = start;
        if (d.includes('e')) w = Math.min(host.clientWidth - l - 4, start.w + dx);
        if (d.includes('s')) ht = Math.min(host.clientHeight - t - 4, start.h + dy);
        if (d.includes('w')) {
          w = Math.max(MIN_W, Math.min(start.w - dx, start.l + start.w - 4));
          l = start.l + start.w - w;
        }
        if (d.includes('n')) {
          ht = Math.max(MIN_H, Math.min(start.h - dy, start.t + start.h - topLimit()));
          t = start.t + start.h - ht;
        }
        el.style.left = `${l}px`;
        el.style.top = `${t}px`;
        el.style.width = `${Math.max(MIN_W, w)}px`;
        el.style.height = `${Math.max(MIN_H, ht)}px`;
      };
      const stop = () => {
        edge.removeEventListener('pointermove', move);
        edge.removeEventListener('pointerup', stop);
        edge.removeEventListener('pointercancel', stop);
        el.classList.remove('sizing');
        keepSize(el.offsetWidth, el.offsetHeight);
      };
      edge.addEventListener('pointermove', move);
      edge.addEventListener('pointerup', stop);
      edge.addEventListener('pointercancel', stop);
    }),
  );
  el.addEventListener(
    'pointerdown',
    (e) => {
      if (!(e.target as HTMLElement).closest('.tw-buttons')) front(win, hooks);
    },
    true,
  );
  // Files dropped on the window, or pasted while it has the focus, go to its ticket.
  el.addEventListener('dragover', (e) => {
    if (!win.attach || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    el.classList.add('dropping');
  });
  el.addEventListener('dragleave', (e) => !el.contains(e.relatedTarget as Node | null) && el.classList.remove('dropping'));
  el.addEventListener('drop', (e) => {
    el.classList.remove('dropping');
    const list = filesOf(e.dataTransfer);
    if (!win.attach || !list.length) return;
    e.preventDefault();
    void upload(win, list, backend);
  });
  el.addEventListener('paste', (e) => {
    const list = filesOf(e.clipboardData);
    if (!win.attach || !list.length) return; // text goes where it was going
    e.preventDefault();
    void upload(win, list, backend);
  });
  // drag by the title bar, kept inside the window of the app
  head.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button') || win.max) return;
    const sx = e.clientX - el.offsetLeft;
    const sy = e.clientY - el.offsetTop;
    head.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      el.style.left = `${Math.min(host.clientWidth - 80, Math.max(80 - el.offsetWidth, m.clientX - sx))}px`;
      el.style.top = `${Math.min(host.clientHeight - 40, Math.max(topLimit(), m.clientY - sy))}px`;
    };
    const stop = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', stop);
      head.removeEventListener('pointercancel', stop);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', stop);
    head.addEventListener('pointercancel', stop);
  });

  host.append(el);
  front(win, hooks);
  draw(win, snap, backend);
}

/** Brings every open window up to date with a new snapshot. */
export function syncTickets(snap: Snapshot, backend: Backend) {
  wins.forEach((w) => {
    const now = snap.boxes.find((b) => b.key === w.key);
    // A ticket that left the centre keeps its window, as it was last seen.
    w.el.classList.toggle('gone', !now);
    if (now) w.box = now;
    draw(w, snap, backend);
  });
}

/**
 * Closes one window: the one that holds the focus, else the one in front.
 * Returns false when none is open.
 */
export function closeFront(hooks: TicketHooks) {
  const all = [...wins.values()];
  const w = all.find((x) => x.el.contains(document.activeElement)) ?? all.sort((a, b) => Number(b.el.style.zIndex) - Number(a.el.style.zIndex))[0];
  if (!w) return false;
  close(w, hooks);
  // the next one in front is marked in the room
  const next = [...wins.values()].sort((a, b) => Number(b.el.style.zIndex) - Number(a.el.style.zIndex))[0];
  if (next) front(next, hooks);
  return true;
}

export function closeTickets(hooks?: TicketHooks) {
  const keys = [...wins.keys()];
  keys.forEach((k) => (details.delete(k), actions.delete(k)));
  wins.forEach((w) => w.el.remove());
  wins.clear();
  if (hooks) keys.forEach((k) => hooks.onClose(k));
}

/** How many ticket windows are open (minimised ones included). */
export const openTickets = () => wins.size;
