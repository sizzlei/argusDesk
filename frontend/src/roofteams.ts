// The roof garden's teams: the templates a project starts from, their roles,
// each role's mission, model and tool permissions. Moved over from
// ArgusClaude's Role Studio.

import type { Backend } from './backend';
import type { MCPServer, RoofRole, SkillInfo, RoofTemplate, ToolGroup, ToolMode } from './roofmodel';
import { confirmAction, errText, fill, h } from './ui';
import { skillPicker } from './roofskills';

const MODELS: [string, string][] = [
  ['', '시작할 때 고른 모델'],
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
];
const MODE: Record<ToolMode, string> = { allow: '허용', gate: '승인 필요', deny: '금지' };
const ID_RE = /^[a-z][a-z0-9_-]{1,23}$/;
const MAX_ROLES = 6;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** Opens the window. `changed` is told when templates were saved or removed. */
export async function openTeams(backend: Backend, changed: () => void = () => {}) {
  const dlg = h('dialog', { class: 'confirm roof-teams' }) as HTMLDialogElement;
  document.body.append(dlg);
  let templates: RoofTemplate[] = [];
  let groups: ToolGroup[] = [];
  let servers: MCPServer[] = [];
  let skillList: SkillInfo[] = [];
  let draft: RoofTemplate | null = null;
  let fresh = false; // a copy not saved yet
  let roleId = '';
  let note = '';
  let busy = false;
  const saved = () => templates.find((t) => t.id === draft?.id);
  const dirty = () => fresh || (!!draft && JSON.stringify(draft) !== JSON.stringify(saved()));
  const close = async () => {
    if (dirty() && !(await confirmAction('팀 관리 닫기', '저장하지 않은 변경이 있습니다. 버리고 닫을까요?', '버리기', true))) return;
    dlg.close();
    dlg.remove();
  };
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), void close()));

  const choose = async (id: string) => {
    if (dirty() && !(await confirmAction('다른 팀 보기', '저장하지 않은 변경이 있습니다. 버리고 이동할까요?', '버리기', true))) return;
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    draft = clone(t);
    fresh = false;
    roleId = t.lead;
    note = '';
    draw();
  };
  const copy = () => {
    if (!draft) return;
    const t = clone(draft);
    const base = t.id.replace(/-copy\d*$/, '');
    let id = `${base}-copy`;
    for (let n = 2; templates.some((x) => x.id === id); n++) id = `${base}-copy${n}`;
    Object.assign(t, { id: id.slice(0, 24), name: `${t.name} 사본`.slice(0, 40), builtin: false, modified: false, version: 0 });
    draft = t;
    fresh = true;
    note = '사본을 만들었습니다. 저장하면 목록에 추가됩니다.';
    draw();
  };
  const addRole = () => {
    if (!draft || draft.roles.length >= MAX_ROLES) return;
    let n = draft.roles.length + 1;
    while (draft.roles.some((r) => r.id === `role${n}`)) n++;
    const tools: Record<string, ToolMode> = {};
    for (const g of groups) tools[g.key] = g.key === 'read' ? 'allow' : 'deny';
    draft.roles.push({ id: `role${n}`, name: '새 역할', abbr: '새역', color: '', mission: '', model: '', tools });
    roleId = `role${n}`;
    draw();
  };
  const removeRole = async (r: RoofRole) => {
    if (!draft) return;
    if (r.id === draft.lead) return void (note = '리드 역할은 지울 수 없습니다. 먼저 다른 역할을 리드로 정하세요.', draw());
    if (!(await confirmAction('역할 지우기', `${r.name} 역할을 지울까요?`, '지우기', true))) return;
    draft.roles = draft.roles.filter((x) => x !== r);
    roleId = draft.lead;
    draw();
  };
  const problem = (): string => {
    if (!draft) return '';
    if (!draft.name.trim()) return '팀 이름을 적어 주세요.';
    if (!ID_RE.test(draft.id)) return '팀 ID는 영문 소문자로 시작하는 2~24자(소문자·숫자·-·_)입니다.';
    const ids = new Set<string>();
    for (const r of draft.roles) {
      if (!ID_RE.test(r.id)) return `${r.name}: 역할 ID는 영문 소문자로 시작하는 2~24자입니다.`;
      if (ids.has(r.id)) return `역할 ID ${r.id}이(가) 두 번 있습니다.`;
      ids.add(r.id);
      if (!r.name.trim()) return '역할 이름을 적어 주세요.';
    }
    if (!draft.roles.some((r) => r.id === draft!.lead)) return '리드 역할을 골라 주세요.';
    return '';
  };
  const save = async () => {
    if (!draft || busy) return;
    const p = problem();
    if (p) return void ((note = p), draw());
    busy = true;
    draw();
    try {
      const out = await backend.roofSaveTemplate(draft);
      templates = await backend.roofTemplates();
      draft = clone(templates.find((t) => t.id === out.id) ?? out);
      fresh = false;
      note = `저장했습니다 · v${out.version ?? ''}`;
      changed();
    } catch (e) {
      note = errText(e);
    } finally {
      busy = false;
      draw();
    }
  };
  const remove = async () => {
    const t = saved();
    if (!t) return;
    const ok = t.builtin
      ? await confirmAction('기본 팀 되돌리기', `${t.name}을(를) 처음 상태로 되돌립니다.`, '되돌리기', true)
      : await confirmAction('팀 지우기', `${t.name} 팀을 지웁니다. 이 팀으로 진행 중인 프로젝트는 그대로 갑니다.`, '지우기', true);
    if (!ok) return;
    try {
      await backend.roofDeleteTemplate(t.id);
      templates = await backend.roofTemplates();
      draft = clone(templates.find((x) => x.id === t.id) ?? templates[0]);
      fresh = false;
      roleId = draft?.lead ?? '';
      note = t.builtin ? '처음 상태로 되돌렸습니다.' : '지웠습니다.';
      changed();
    } catch (e) {
      note = errText(e);
    }
    draw();
  };

  function draw() {
    if (!draft) return fill(dlg, h('h3', {}, '팀 관리'), h('p', { class: 'quiet' }, note || '불러오는 중…'), h('div', { class: 'buttons' }, h('button', { onclick: () => void close() }, '닫기')));
    const t = draft;
    const role = t.roles.find((r) => r.id === roleId) ?? t.roles[0];
    const field = (label: string, input: HTMLElement) => h('label', { class: 'rt-field' }, h('span', {}, label), input);
    const text = (value: string, set: (v: string) => void, attrs: Record<string, unknown> = {}) => {
      const el = h('input', { type: 'text', value, ...attrs }) as HTMLInputElement;
      el.value = value;
      el.addEventListener('input', () => set(el.value));
      el.addEventListener('change', () => draw()); // names shown elsewhere in the window follow on leaving the field
      return el;
    };
    const left = h(
      'aside',
      { class: 'rt-left' },
      h('p', { class: 'rt-cap' }, '팀'),
      ...templates.map((x) =>
        h(
          'button',
          { class: `rt-item${x.id === t.id && !fresh ? ' on' : ''}`, onclick: () => void choose(x.id) },
          h('b', {}, x.name),
          h('span', { class: 'quiet' }, `${x.builtin ? (x.modified ? '기본 · 수정됨' : '기본') : '내 팀'} · ${x.roles.length}명`),
        ),
      ),
      fresh ? h('div', { class: 'rt-item on' }, h('b', {}, t.name), h('span', { class: 'quiet' }, '저장 전')) : null,
      h('button', { class: 'rt-add', onclick: copy }, '＋ 이 팀 복제'),
      h('p', { class: 'rt-cap' }, '역할'),
      ...t.roles.map((r) => h('button', { class: `rt-item${r === role ? ' on' : ''}`, onclick: () => ((roleId = r.id), draw()) }, h('b', {}, `${r.name}${r.id === t.lead ? ' · 리드' : ''}`), h('span', { class: 'quiet' }, r.abbr))),
      h('button', { class: 'rt-add', disabled: t.roles.length >= MAX_ROLES || undefined, onclick: addRole }, '＋ 새 역할'),
      h('p', { class: 'quiet small' }, '리드는 목표를 받아 Task로 나누고 결과를 합칩니다.'),
    );
    const lead = h('select', {}, ...t.roles.map((r) => h('option', { value: r.id }, r.name))) as HTMLSelectElement;
    lead.value = t.lead;
    lead.addEventListener('change', () => ((t.lead = lead.value), draw()));
    const model = h('select', {}, ...MODELS.map(([v, n]) => h('option', { value: v }, n))) as HTMLSelectElement;
    if (role) model.value = role.model;
    model.addEventListener('change', () => role && (role.model = model.value));
    const mission = h('textarea', { rows: '4', placeholder: '이 역할이 책임지는 일. 시스템 프롬프트와 팀원 소개에 들어갑니다.' }) as HTMLTextAreaElement;
    mission.value = role?.mission ?? '';
    mission.addEventListener('input', () => role && (role.mission = mission.value));
    const perms = role
      ? h(
          'table',
          { class: 'rt-perm' },
          h('thead', {}, h('tr', {}, h('th', {}, '도구'), ...(['allow', 'gate', 'deny'] as ToolMode[]).map((m) => h('th', {}, MODE[m])))),
          h(
            'tbody',
            {},
            ...groups.map((g) =>
              h(
                'tr',
                {},
                h('td', {}, h('b', {}, g.label), h('span', { class: 'quiet' }, ` · ${g.note}`)),
                ...(['allow', 'gate', 'deny'] as ToolMode[]).map((m) => {
                  const off = m === 'allow' && g.noAllow;
                  const radio = h('input', { type: 'radio', name: `rt-${g.key}`, 'aria-label': `${g.label} ${MODE[m]}`, disabled: off || undefined, title: off ? '위험한 도구라 허용으로 둘 수 없습니다' : undefined }) as HTMLInputElement;
                  radio.checked = (role.tools[g.key] ?? 'deny') === m;
                  radio.addEventListener('change', () => (role.tools[g.key] = m));
                  return h('td', {}, radio);
                }),
              ),
            ),
            // the MCP servers of the antenna: not connected unless chosen here
            ...servers.map((srv) =>
              h(
                'tr',
                {},
                h('td', {}, h('b', {}, srv.name), h('span', { class: 'quiet' }, ` · MCP ${srv.id}`)),
                ...(['allow', 'gate', 'deny'] as ToolMode[]).map((m) => {
                  const radio = h('input', { type: 'radio', name: `rt-mcp-${srv.id}`, 'aria-label': `${srv.name} ${MODE[m]}` }) as HTMLInputElement;
                  radio.checked = (role.mcp?.[srv.id] ?? 'deny') === m;
                  radio.addEventListener('change', () => {
                    role.mcp = { ...(role.mcp ?? {}) };
                    if (m === 'deny') delete role.mcp[srv.id];
                    else role.mcp[srv.id] = m;
                  });
                  return h('td', {}, radio);
                }),
              ),
            ),
          ),
        )
      : null;
    const kept = saved();
    const main = h(
      'section',
      { class: 'rt-main' },
      h('h4', {}, '팀'),
      h(
        'div',
        { class: 'rt-grid' },
        field('이름', text(t.name, (v) => (t.name = v), { maxlength: '40' })),
        field('리드', lead),
        field('ID', text(t.id, (v) => (t.id = v.trim()), { disabled: !fresh && !!kept || undefined, class: 'mono' })),
      ),
      field('설명 · 어떤 프로젝트에 쓰나요', text(t.description, (v) => (t.description = v))),
      role ? h('h4', {}, `역할 · ${role.name}`) : null,
      role
        ? h(
            'div',
            { class: 'rt-grid' },
            field('이름', text(role.name, (v) => (role.name = v), { maxlength: '20' })),
            field('약칭 (벌 이름표)', text(role.abbr, (v) => (role.abbr = v), { maxlength: '4' })),
            field('ID · 메시지 주소', text(role.id, (v) => {
              if (t.lead === role.id) t.lead = v.trim();
              role.id = v.trim();
              roleId = role.id;
            }, { class: 'mono' })),
          )
        : null,
      role ? field('미션', mission) : null,
      role ? field('모델', model) : null,
      role ? h('h4', {}, '도구 권한') : null,
      perms,
      role ? h('p', { class: 'quiet small' }, `파일 도구는 허용이어도 작업 폴더 밖은 항상 거부됩니다. "승인 필요"는 로봇 강아지가 내 승인을 기다립니다.${servers.length ? ' MCP 서버는 허용이어도 위험도 높은 도구는 승인을 받습니다.' : ' MCP 서버는 안테나에서 등록하면 여기에 나옵니다.'}`) : null,
      role ? h('h4', {}, '스킬') : null,
      role
        ? skillPicker(skillList, !!role.onlySkills, role.skills ?? [], (only, picked) => {
            role.onlySkills = only || undefined;
            role.skills = only && picked.length ? picked : undefined;
            dlg.oninput?.(new Event('input'));
          }, `rt-skills-${role.id}`)
        : null,
      role ? h('p', { class: 'quiet small' }, '고른 스킬은 프로젝트를 시작할 때 복사해 넘깁니다. 진행 중에 씨앗 보관함에서 고쳐도 다음 프로젝트부터 바뀝니다. 작업 폴더 안의 .claude/skills는 어느 쪽이든 씁니다.') : null,
      role && t.roles.length > 1 ? h('button', { class: 'rt-remove', onclick: () => void removeRole(role) }, `${role.name} 역할 지우기`) : null,
    );
    fill(
      dlg,
      h('h3', {}, '팀 관리'),
      h('p', { class: 'quiet' }, '프로젝트 종류마다 팀을 만들고, 역할마다 미션 · 모델 · 도구 권한을 정합니다.'),
      h('div', { class: 'rt-body' }, left, main),
      note ? h('p', { class: note.startsWith('저장했') || note.startsWith('처음') || note.startsWith('지웠') || note.startsWith('사본') ? 'quiet' : 'error' }, note) : null,
      h(
        'div',
        { class: 'buttons' },
        kept && !fresh ? h('button', { class: 'rt-left-btn', disabled: (kept.builtin && !kept.modified) || undefined, onclick: () => void remove() }, kept.builtin ? '처음 상태로' : '이 팀 지우기') : null,
        h('button', { onclick: () => void close() }, '닫기'),
        h('button', { class: 'primary', disabled: busy || !dirty() || undefined, onclick: () => void save() }, busy ? '저장하는 중' : '저장'),
      ),
    );
    // the save button follows edits made without a redraw
    dlg.oninput = () => {
      const b = dlg.querySelector<HTMLButtonElement>('.buttons .primary');
      if (b) b.disabled = busy || !dirty();
    };
    dlg.onchange = dlg.oninput;
  }

  draw();
  dlg.showModal();
  try {
    [templates, groups, servers] = await Promise.all([backend.roofTemplates(), backend.roofToolGroups(), backend.roofMCPServers().catch(() => [])]);
    skillList = await backend.roofSkills().catch(() => []);
    if (templates[0]) {
      draft = clone(templates[0]);
      roleId = draft.lead;
    } else note = '팀 템플릿이 없습니다.';
  } catch (e) {
    note = `팀을 읽지 못했습니다: ${errText(e)}`;
  }
  draw();
}
