// Made-up data for the prototype. Every name, ticket and status here is
// invented; nothing comes from a real Jira.

import type { Backend } from './backend';
import { roofMock } from './roofmock';
import type { EditField, TicketFile, AppState, Away, Badge, BoardEvent, Box, Change, CreateForm, GameStats, Member, Note, PathStep, ServerFeed, Snapshot, Tally, TicketComment, Vacations, ZoneView } from './types';

// Made-up Argus notices, with times fixed when the page loads.
const T0 = Math.floor(Date.now() / 3600000) * 3600000; // the same on a reload
const mockNotices: ServerFeed['notices'] = [
  { id: 1, category: '자동 백업 이상', severity: 'crit', title: 'orders-db 자동 백업 이상', target: 'prod orders-db', url: 'https://argus.example.com/databases/1', changed: new Date(T0 - 37 * 60000).toISOString(), due: '' },
  { id: 2, category: '용량 경고', severity: 'warn', title: 'stats-db 용량 경고', target: 'prod stats-db', url: 'https://argus.example.com/databases/2', changed: new Date(T0 - 74 * 60000).toISOString(), due: '' },
  { id: 3, category: '용량 경고', severity: 'warn', title: 'member-db 용량 경고', target: 'prod member-db', url: 'https://argus.example.com/databases/3', changed: new Date(T0 - 111 * 60000).toISOString(), due: '' },
  { id: 4, category: '유지관리 예정', severity: 'info', title: 'pay-db 유지관리 예정', target: 'prod pay-db', url: 'https://argus.example.com/databases/4', changed: new Date(T0 - 148 * 60000).toISOString(), due: '' },
  { id: 5, category: '유지관리 예정', severity: 'info', title: 'search-db 유지관리 예정', target: 'prod search-db', url: 'https://argus.example.com/databases/5', changed: new Date(T0 - 185 * 60000).toISOString(), due: '' },
  { id: 6, category: '유지관리 예정', severity: 'info', title: 'coupon-db 유지관리 예정', target: 'prod coupon-db', url: 'https://argus.example.com/databases/6', changed: new Date(T0 - 222 * 60000).toISOString(), due: '' },
  { id: 7, category: '용량 경고', severity: 'warn', title: 'delivery-db 용량 경고', target: 'prod delivery-db', url: 'https://argus.example.com/databases/7', changed: new Date(T0 - 259 * 60000).toISOString(), due: '' },
  { id: 8, category: '유지관리 예정', severity: 'info', title: 'review-db 유지관리 예정', target: 'prod review-db', url: 'https://argus.example.com/databases/8', changed: new Date(T0 - 296 * 60000).toISOString(), due: '' },
  { id: 9, category: '유지관리 예정', severity: 'info', title: 'event-db 유지관리 예정', target: 'prod event-db', url: 'https://argus.example.com/databases/9', changed: new Date(T0 - 333 * 60000).toISOString(), due: '' },
  { id: 10, category: '복구 완료', severity: 'good', title: 'point-db 복구 완료', target: 'prod point-db', url: 'https://argus.example.com/databases/10', changed: new Date(T0 - 370 * 60000).toISOString(), due: '' },
  { id: 11, category: '유지관리 예정', severity: 'info', title: 'stock-db 유지관리 예정', target: 'prod stock-db', url: 'https://argus.example.com/databases/11', changed: new Date(T0 - 407 * 60000).toISOString(), due: '' },
  { id: 12, category: '유지관리 예정', severity: 'info', title: 'cart-db 유지관리 예정', target: 'prod cart-db', url: 'https://argus.example.com/databases/12', changed: new Date(T0 - 444 * 60000).toISOString(), due: '' },
];

const HOUR = 3600_000;

const zones: Omit<ZoneView, 'count' | 'staleCount'>[] = [
  { id: 'lobby', name: '접수 로비', kind: 'wait' },
  { id: 'security', name: '보안팀 승인', kind: 'siding' },
  { id: 'control', name: '내부통제 승인', kind: 'siding' },
  { id: 'review', name: '검토실', kind: 'work', staleAfter: '3h' },
  { id: 'approval', name: '승인 데스크', kind: 'work', staleAfter: '3h' },
  { id: 'work', name: '작업장', kind: 'desk', staleAfter: '5d' },
  { id: 'dock', name: '출고 도크', kind: 'done' },
  { id: 'returns', name: '반송함', kind: 'returned' },
];

const statusOf: Record<string, [string, string]> = {
  lobby: ['10001', '요청 부서 승인 대기'],
  security: ['10007', '보안팀 승인 요청'],
  control: ['10008', '내부통제 승인 요청'],
  review: ['10002', '검토 중'],
  approval: ['10003', '승인 대기'],
  work: ['10004', '작업 대기'],
  dock: ['10005', '완료'],
  returns: ['10006', '반려'],
};
// A second space: the team's own work, in an ordinary (non service desk) project.
const zones2: Omit<ZoneView, 'count' | 'staleCount'>[] = [
  { id: 'i-wait', name: '대기함', kind: 'wait' },
  { id: 'i-approval', name: '승인 데스크', kind: 'work', approval: true },
  { id: 'i-work', name: '작업장', kind: 'desk' },
  { id: 'i-done', name: '완료함', kind: 'done' },
  { id: 'i-returns', name: '취소함', kind: 'returned' },
];
Object.assign(statusOf, {
  'i-wait': ['20001', '열림'],
  'i-approval': ['20002', '승인 대기'],
  'i-work': ['20003', '업무 진행'],
  'i-done': ['20004', '업무 완료'],
  'i-returns': ['20005', '업무 취소'],
});
const order2 = ['i-wait', 'i-approval', 'i-work', 'i-done'];
const approverPicks = new Map<string, string[]>(); // approver fields changed in this session, by ticket and field
const chosenOf = (key: string, field: string, first: string[]) => approverPicks.get(`${key}|${field}`) ?? first;
const directory = new Map<string, string>([['u1', '김하늘'], ['u2', '이도윤'], ['u3', '박서준'], ['u4', '최지우'], ['u8', '오세린 내부통제'], ['u9', '한지우 인프라'], ['u10', '한서연 플랫폼'], ['u11', '정민서 커머스'], ['u12', '문가은 데이터']]);
const attached = new Map<string, TicketFile[]>(); // files added in this session, by ticket
const edits = new Map<string, string>(); // descriptions changed in this session, by ticket
const types2: [string, string][] = [
  ['[INT] 내부 업무', 'navy'],
  ['[INT] 작업 계획', 'teal'],
  ['[INT] 정책 승인', 'pink'],
];

const order = ['lobby', 'review', 'approval', 'work', 'dock'];

const types: [string, string][] = [
  ['[REQ] 스키마 변경', 'green'],
  ['[REQ] 계정 요청', 'orange'],
  ['[REQ] 데이터 추출', 'purple'],
  ['[REQ] 성능 분석', 'blue'],
  ['[REQ] 기타', 'gray'],
];
const people: [string, string][] = [
  ['u1', '김하늘'],
  ['u2', '이도윤'],
  ['u3', '박서준'],
  ['u4', '최지우'],
];
const reporters = ['정민서', '한지호', '오세린', '류태양', '문가은'];
const summaries = [
  '주문 통계 테이블에 인덱스 추가',
  '신규 배치 계정 발급',
  '지난달 정산 데이터 추출',
  '느린 조회 쿼리 원인 분석',
  '테스트 환경 스키마 동기화',
  '읽기 전용 계정 권한 추가',
  '상품 테이블 컬럼 타입 변경',
  '로그 테이블 파티션 추가',
  '임시 데이터베이스 생성',
  '쿠폰 이력 데이터 보정',
  '대시보드용 뷰 생성',
  '오래된 계정 정리',
];

let seq = 100;
let rnd = 7;
function rand(n: number) {
  rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; // fixed seed: the prototype looks the same every time
  return (rnd >>> 9) % n; // the low bits of this generator repeat too quickly
}

function path(zone: string): PathStep[] {
  const at = order.indexOf(zone);
  if (at < 0) return [{ statusId: statusOf[zone][0], name: statusOf[zone][1], state: 'current' }];
  const steps: PathStep[] = order.slice(0, at + 1).map((z, i) => ({
    statusId: statusOf[z][0],
    name: statusOf[z][1],
    state: i === at ? 'current' : 'done',
  }));
  if (at + 1 < order.length) steps.push({ statusId: statusOf[order[at + 1]][0], name: statusOf[order[at + 1]][1], state: 'next' });
  if (zone === 'approval') steps.push({ statusId: '10006', name: '반려', state: 'next' });
  return steps;
}

function place(b: Box, zone: string, now: number) {
  b.zone = zone;
  [b.statusId, b.status] = statusOf[zone];
  b.path = path(zone);
  b.updated = new Date(now).toISOString();
  b.enteredAt = new Date(now).toISOString();
  b.staleFrom = undefined;
  b.staleRatio = 0;
  b.stale = false;
  b.note = undefined;
  if (zone === 'work' && !b.assigneeId && rand(4) > 0) [b.assigneeId, b.assignee] = people[rand(people.length)];
  b.mine = b.assigneeId === 'u1';
  b.myApproval = zone === 'approval'; // in the prototype, every approval waits for me
  // in the prototype only Highest, so the beacons stay few; a finished box has nothing left to rush
  b.urgent = b.priority === 'Highest' && zone !== 'dock' && zone !== 'returns';
}

function make(zone: string, ageHours: number, now: number): Box {
  const [type, tag] = types[rand(types.length)];
  const created = now - ageHours * HOUR - rand(48) * HOUR;
  const b: Box = {
    key: `REQ-${++seq}`,
    summary: summaries[rand(summaries.length)],
    type,
    tag,
    statusId: '',
    status: '',
    priority: rand(8) === 0 ? 'Highest' : rand(6) === 0 ? 'High' : 'Medium',
    assigneeId: '',
    assignee: '',
    reporter: reporters[rand(reporters.length)],
    created: new Date(created).toISOString(),
    updated: '',
    url: `https://example.atlassian.net/browse/REQ-${seq}`,
    space: 'requests',
    zone,
    workflow: 'standard',
    mine: false,
    staleRatio: 0,
    stale: false,
  };
  place(b, zone, now - ageHours * HOUR);
  return b;
}

function age(b: Box, now: number) {
  const limit = b.zone === 'work' ? 120 : b.zone === 'review' || b.zone === 'approval' ? 3 : 0;
  if (!limit || b.note) return;
  const from = b.zone === 'work' ? Date.parse(b.staleFrom ?? b.enteredAt!) : Date.parse(b.enteredAt!);
  b.staleFrom = new Date(from).toISOString();
  b.staleRatio = Math.max(0, (now - from) / (limit * HOUR));
  b.stale = b.staleRatio >= 1;
}

function seed(now: number): Box[] {
  const boxes: Box[] = [];
  const add = (zone: string, hours: number[]) => hours.forEach((h) => boxes.push(make(zone, h, now)));
  add('lobby', [1, 3, 6, 20, 30, 52, 70]);
  add('security', [3, 9, 30, 50]);
  add('control', [5, 12]);
  add('review', [0.3, 1, 2.2, 3.5, 7, 20, 52, 400]);
  add('approval', [0.2, 0.8, 1.6, 2.6, 4.2, 14, 75]);
  add('work', [2, 5, 9, 20, 30, 44, 60, 80, 100, 130, 150, 26, 12]);
  add('dock', Array.from({ length: 30 }, (_, i) => 0.5 + i * 5.5)); // a week of finished boxes waits on the dock
  add('returns', [2, 6]);
  // The work zone ages from a date on the ticket: spread those dates out.
  boxes.filter((b) => b.zone === 'work').forEach((b, i) => {
    b.staleFrom = new Date(now - [10, 30, 50, 70, 90, 100, 110, 118, 125, 200, 480, 60, 1500][i % 13] * HOUR).toISOString();
    if (i === 4) {
      b.staleFrom = undefined;
      b.note = '일정 미정';
    }
  });
  // Reviews and approvals are mostly held by someone; a few wait for a taker.
  boxes.filter((b) => b.zone === 'review' || b.zone === 'approval').forEach((b, i) => {
    if (i % 3 === 2) return;
    [b.assigneeId, b.assignee] = people[i % people.length];
    b.mine = b.assigneeId === 'u1';
  });
  // the second space
  const inner: [string, number, number][] = [['i-wait', 30, 0], ['i-wait', 200, 1], ['i-approval', 5, 2], ['i-work', 50, 0], ['i-work', 90, 1], ['i-work', 20, 0], ['i-done', 2, 2]];
  inner.forEach(([zone, hours, t], i) => {
    const b = make(zone, hours, now);
    b.space = 'internal';
    b.key = b.key.replace('REQ', 'INT');
    b.url = b.url.replace('REQ', 'INT');
    [b.type, b.tag] = types2[t];
    b.workflow = 'internal';
    b.path = order2.slice(0, order2.indexOf(zone) + 1).map((z, n, all) => ({ statusId: statusOf[z][0], name: statusOf[z][1], state: n === all.length - 1 ? 'current' : 'done' }));
    if (zone === 'i-work') [b.assigneeId, b.assignee] = people[i % people.length];
    b.mine = b.assigneeId === 'u1';
    boxes.push(b);
  });
  return boxes;
}

/** Where the made-up teammates stand: each moves to another room every so often (u4 is away from the app). */
function wander(now: number) {
  const rooms = ['review', 'approval', 'work', 'lobby'];
  const slot = Math.floor(now / 20000);
  return people
    .filter(([id]) => id !== 'u1' && id !== 'u4')
    .map(([id], i) => ({ id, space: i === 2 && slot % 3 === 0 ? 'internal' : 'requests', zone: rooms[(slot + i * 2) % rooms.length], box: i === 0 ? 'REQ-112' : i === 1 ? 'REQ-155' : '', at: new Date(now).toISOString() }));
}

function snapshot(boxes: Box[], now: number): Snapshot {
  boxes.forEach((b) => age(b, now));
  const view = (list: typeof zones): ZoneView[] =>
    list.map((z) => ({
      ...z,
      count: boxes.filter((b) => b.zone === z.id).length,
      staleCount: boxes.filter((b) => b.zone === z.id && b.stale).length,
    }));
  const zv = view(zones);
  const members: Member[] = people.flatMap(([id, name]) => {
    const own = boxes.filter((b) => b.assigneeId === id && b.zone === 'work');
    const inner = boxes.filter((b) => b.assigneeId === id && b.zone === 'i-work');
    return [
      { id, name, space: 'requests', zone: own.length ? 'work' : 'review', count: own.length, me: id === 'u1' },
      { id, name, space: 'internal', zone: inner.length ? 'i-work' : 'i-wait', count: inner.length, me: id === 'u1' },
    ];
  });
  return {
    name: '요청 센터 (프로토타입)',
    configVersion: '2026-11-25.1',
    fetchedAt: new Date(now).toISOString(),
    spaces: [
      { id: 'requests', name: '요청 센터', project: 'REQ', zones: zv },
      { id: 'internal', name: '내부 사무동', project: 'INT', zones: view(zones2), create: true, attach: true, types: types2.map(([name, tag]) => ({ name, tag })) },
    ],
    boxes: boxes.map((b) => ({ ...b })),
    members,
    warnings: [],
  };
}

/** The notes the real backend would send for these changes. */
function notesFor(snap: Snapshot, changes: Change[]): Note[] {
  const out: Note[] = [];
  for (const c of changes) {
    const b = snap.boxes.find((x) => x.key === c.key);
    if (!b) continue;
    const zone = snap.spaces.flatMap((s) => s.zones).find((z) => z.id === b.zone)?.name ?? '';
    const body = `${b.key} ${b.summary}`;
    if (b.urgent && c.kind === 'added') out.unshift({ key: b.key, kind: 'urgent', title: `긴급 상자 · ${zone}`, body });
    else if (b.myApproval && c.kind === 'moved') out.unshift({ key: b.key, kind: 'approval', title: `내 승인 요청 · ${zone}`, body });
    else if (c.kind === 'added') out.push({ key: b.key, kind: 'new', title: `새 상자 · ${zone}`, body });
    else if (c.kind === 'moved' && b.mine) out.push({ key: b.key, kind: 'mine', title: `내 상자 이동 · ${zone}`, body });
  }
  return out;
}

export function mockBackend(): Backend {
  const roof = roofMock();
  const slowLoad = new URLSearchParams(location.search).has('slowload');
  const loadWatchers: ((f: number) => void)[] = [];
  let loaded = false;
  let now = Date.now();
  const boxes = seed(now);
  // tickets that left the centre long ago, for the quick search's Jira part: REQ-1 to REQ-99
  const archive = Array.from({ length: 99 }, (_, i) => {
    const b = make(i % 9 === 4 ? 'returns' : 'dock', 24 * (200 - i * 2), now);
    b.key = `REQ-${i + 1}`;
    b.url = `https://example.atlassian.net/browse/${b.key}`;
    if (!b.assigneeId) [b.assigneeId, b.assignee] = people[i % people.length];
    b.mine = b.assigneeId === 'u1';
    return b;
  }).reverse();
  // some work goes to production today, at an hour or just on the day
  boxes.filter((b) => b.zone === 'work' || b.zone === 'approval' || b.zone === 'dock').filter((_, i) => i % 4 === 0).forEach((b, i) => {
    const d = new Date(now);
    b.deploy = i % 3 === 2 ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : new Date(new Date(now).setHours(14 + i, 0, 0, 0)).toISOString();
  });
  // and more across the week, for the whiteboard
  boxes.filter((b) => (b.zone === 'review' || b.zone === 'work' || b.zone === 'approval') && !b.deploy).filter((_, i) => i % 3 === 0).forEach((b, i) => {
    const d = new Date(now);
    d.setDate(d.getDate() + [1, 2, 3, -1, 4, 1, 2, 5, 3][i % 9]);
    d.setHours([10, 14, 14, 16, 11, 19, 10, 15, 14][i % 9], 0, 0, 0);
    b.deploy = d.toISOString();
    if (i % 4 === 2) b.note = '일정 미정';
  });
  // the internal floor's tickets are the team's own: those I wrote can be changed from their window
  boxes.filter((b) => b.space === 'internal').forEach((b, i) => i % 2 === 0 && ((b.reporter = '김하늘'), (b.reporterId = 'u1')));
  // the databases each works on (made-up names); a few go out the same day on the same one
  const DBS = ['order_db', 'member_db', 'stock_db', 'pay_db', 'coupon_db', 'delivery_db', 'shop-cms [cluster-0A1B2C3D4E5F6G7H8J9K0L1M]'];
  boxes.filter((b) => b.space === boxes[0].space).forEach((b, i) => {
    b.targets = i % 5 === 4 ? [DBS[i % 7], DBS[(i + 3) % 7]] : [DBS[i % 7]];
  });
  const today = boxes.filter((b) => b.deploy && new Date(b.deploy).toDateString() === new Date(now).toDateString() && b.zone !== 'dock');
  if (today.length >= 2) today[1].targets = [...(today[1].targets ?? []), today[0].targets![0]];
  // linked tickets: one blocked by another desk's ticket, a pair inside the centre, one done
  {
    const open = boxes.filter((b) => b.space === boxes[0].space && b.zone !== 'dock');
    const st = (b: Box) => ({ key: b.key, summary: b.summary, status: b.status, category: 'indeterminate', type: b.type });
    if (open.length > 6) {
      open[2].links = [
        { id: 'lk1', key: 'SEC-412', summary: '개인정보 컬럼 포함 DDL 보안 검토', status: '검토 중', category: 'indeterminate', relation: 'is blocked by', blocker: true, type: '보안 검토' },
        { id: 'lk2', ...st(open[5]), relation: 'relates to', blocker: false },
      ];
      open[2].blocked = true;
      open[5].links = [{ id: 'lk2', ...st(open[2]), relation: 'relates to', blocker: false }];
      open[6].links = [{ id: 'lk3', key: 'INFRA-88', summary: '스테이지 RDS 파라미터 변경', status: '완료', category: 'done', relation: 'is blocked by', blocker: true, type: '작업' }];
    }
  }
  // a few requesters who answered and wait for the team to reply
  boxes.filter((b) => b.zone === 'review' || b.zone === 'work').filter((_, i) => i % 5 === 1).forEach((b) => (b.reply = new Date(now - 50 * 60000).toISOString()));
  let listeners: ((ev: BoardEvent) => void)[] = [];
  const settled = new Set<string>(); // schedules marked as settled
  const state: AppState = {
    version: '0.1.0',
    configName: '요청 센터',
    configVersion: '2026-11-25.1',
    configError: '',
    configLoaded: true,
    usingLastGood: false,
    site: 'example.atlassian.net',
    email: 'me@example.com',
    signedIn: true,
    me: '김하늘',
    meId: 'u1',
    authError: '',
    pollSeconds: 60,
    notify: true,
    notifyProblem: '프로토타입에서는 알림을 보내지 않습니다',
    server: 'https://argus.example.com',
    serverBusy: false,
    serverNeeds: '',
    serverProblem: '',
  };

  let stamp = 0; // makes every change from the panel a new "updated" time
  const written = new Map<string, TicketComment[]>();
  /** A comment's text drawn as Jira would: ``` fences as code, mentions as names. */
  const html = (text: string, mentioned: { id: string; name: string }[]) => {
    const body = document.createElement('div');
    text.split(/^```.*$/m).forEach((part, i) => {
      const el = document.createElement(i % 2 ? 'pre' : 'p');
      el.textContent = i % 2 ? part.replace(/^\n|\n$/g, '') : part.trim();
      if (el.textContent) body.append(el);
    });
    for (const p of mentioned) body.innerHTML = body.innerHTML.split(`@${p.name}`).join(`<a class="user-hover" href="#">@${p.name}</a>`);
    return body.outerHTML;
  };
  /** A ticket's comments: two to start with, one of them mine; then what is written here. */
  const thread = (key: string) => {
    if (!written.has(key))
      written.set(key, [
        { id: `${key}-1`, author: '박서준', authorId: 'u3', created: new Date(now - 5 * HOUR).toISOString(), edited: false, bodyHtml: '<p>영향 범위 확인 부탁드립니다.</p>', internal: false, text: '영향 범위 확인 부탁드립니다.', mentioned: [], mine: false },
        { id: `${key}-2`, author: '김하늘', authorId: 'u1', created: new Date(now - 2 * HOUR).toISOString(), edited: false, bodyHtml: '<p>인덱스 크기 추정 후 진행 예정.</p>', internal: true, text: '인덱스 크기 추정 후 진행 예정.', mentioned: [], mine: true },
      ]);
    return written.get(key)!;
  };
  const zoneOfStatus = (id: string) => Object.keys(statusOf).find((z) => statusOf[z][0] === id) ?? '';
  const find = (key: string) => {
    const b = boxes.find((x) => x.key === key);
    if (!b) throw new Error(`${key}: 티켓을 찾을 수 없습니다`);
    return b;
  };
  const pause = () => new Promise((r) => setTimeout(r, 300));
  /** Tells the screen about a change made from the panel. */
  const publish = (changes: Change[]) => {
    const snap = snapshot(boxes, now);
    listeners.forEach((cb) => cb({ snapshot: snap, changes, notes: notesFor(snap, changes) }));
  };
  const move = (b: Box, to: string) => {
    const from = b.zone;
    place(b, to, now);
    publish([{ kind: 'moved', key: b.key, fromZone: from, toZone: to }]);
  };

  // The game: made-up totals that grow as boxes are shipped.
  const gameListeners: ((s: GameStats) => void)[] = [];
  const counts = { team: 498, me: 98, teamToday: 6, meToday: 3 }; // just short of a level and a badge, to show them
  const tally = (done: number, today: number, scale: number): Tally => {
    const xp = done * 10;
    let level = 1;
    let from = 0;
    while (xp >= from + 100 * level * scale) from += 100 * level++ * scale;
    return { done, today, week: today + 9, xp, level, levelXp: from, nextXp: from + 100 * level * scale };
  };
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);
  const vacation: Vacations = {
    list: [],
    multi: true,
    offline: false,
    kinds: [
      { name: '연차', half: false },
      { name: '오전반차', half: true },
      { name: '오후반차', half: true },
      { name: '리프레시', half: false },
    ],
  };
  const away = (): Away[] => {
    const list: Away[] = [{ id: 'u4', name: '최지우', from: day(-1), to: day(2), kind: '연차', half: false, coverId: 'u2', cover: '이도윤', active: true, me: false }];
    for (const v of vacation.list) {
      const half = vacation.kinds.find((k) => k.name === v.kind)?.half ?? false;
      list.push({ id: 'u1', name: '김하늘', from: v.from, to: v.to, kind: v.kind, half, coverId: v.coverId, cover: v.cover, active: !half && v.from <= day(0) && v.to >= day(0), me: true });
    }
    return list.sort((a, b) => a.from.localeCompare(b.from));
  };
  const chosen: Record<string, number> = { u2: 1, u3: 4 };
  const game = (): GameStats => {
    const b = (id: string, name: string, desc: string, scope: 'me' | 'team', have: number, need: number): Badge => ({ id, name, desc, scope, have: Math.min(have, need), need, earned: have >= need });
    return {
      since: '2026-01-01T00:00:00+09:00',
      fatigue: { u1: counts.meToday > 4 ? 1 : 0, u2: 1, u3: 2 }, // one teammate tired, one resting, to show both
      myFatigue: Math.max(0, 70 - counts.meToday * 6),
      avatars: { ...chosen },
      away: away(),
      team: tally(counts.team, counts.teamToday, 4),
      me: tally(counts.me, counts.meToday, 1),
      badges: [
        b('first', '첫 출고', '상자 하나를 끝까지 보냈다', 'me', counts.me, 1),
        b('done-50', '출고 50', '시즌에 상자 50개 출고', 'me', counts.me, 50),
        b('done-100', '출고 100', '시즌에 상자 100개 출고', 'me', counts.me, 100),
        b('done-300', '출고 300', '시즌에 상자 300개 출고', 'me', counts.me, 300),
        b('day-5', '바쁜 하루', '하루에 5개 출고', 'me', counts.meToday, 5),
        b('day-10', '불타는 하루', '하루에 10개 출고', 'me', counts.meToday, 10),
        b('streak-5', '꾸준함', '5일(근무일) 연속 출고', 'me', 5, 5),
        b('fast-10', '번개 처리', '접수 1시간 안에 끝낸 상자 10개', 'me', 4, 10),
        b('types', '유형 수집가', '모든 요청 유형을 한 번씩 출고', 'me', 4, 5),
        b('team-500', '팀 출고 500', '시즌에 팀이 상자 500개 출고', 'team', counts.team, 500),
        b('team-1000', '팀 출고 1000', '시즌에 팀이 상자 1000개 출고', 'team', counts.team, 1000),
        b('team-day-20', '팀 대목', '팀이 하루에 20개 출고', 'team', counts.teamToday, 20),
      ],
    };
  };
  const finish = (mine: boolean) => {
    counts.team++;
    counts.teamToday++;
    if (mine) {
      counts.me++;
      counts.meToday++;
    }
    const s = game();
    gameListeners.forEach((cb) => cb(s));
  };

  // Every few seconds something happens, as it would over a working day.
  function tick() {
    now += 20 * 60_000;
    const changes: Change[] = [];
    const roll = rand(10);
    if (roll < 3) {
      const b = make(rand(3) === 0 ? 'review' : 'lobby', 0, now);
      boxes.push(b);
      changes.push({ kind: 'added', key: b.key, toZone: b.zone });
    } else if (roll < 8) {
      const sidings = ['security', 'control'];
      const movable = boxes.filter((b) => (order.indexOf(b.zone) >= 0 && b.zone !== 'dock') || sidings.includes(b.zone));
      const b = movable[rand(movable.length)];
      if (b) {
        const from = b.zone;
        // From the lobby some boxes turn off to another team's approval first.
        const to = sidings.includes(b.zone)
          ? 'review'
          : b.zone === 'lobby' && rand(3) === 0
            ? sidings[rand(2)]
            : b.zone === 'approval' && rand(6) === 0
              ? 'returns'
              : order[order.indexOf(b.zone) + 1];
        place(b, to, now);
        changes.push({ kind: 'moved', key: b.key, fromZone: from, toZone: to });
      }
    } else {
      const done = boxes.findIndex((b) => b.zone === 'dock');
      if (done >= 0) {
        const gone = boxes.splice(done, 1)[0];
        changes.push({ kind: 'removed', key: gone.key, fromZone: 'dock' });
        finish(gone.assigneeId === 'u1' || rand(2) === 0);
      }
    }
    const snap = snapshot(boxes, now);
    listeners.forEach((cb) => cb({ snapshot: snap, changes, notes: notesFor(snap, changes) }));
  }
  setInterval(tick, 3500);

  const first = new URLSearchParams(location.search).has('first');
  // "?first": the first-run pages; "?local": working without Argus (team features hidden)
  if (first) Object.assign(state, { configLoaded: false, signedIn: false, server: '' });
  if (new URLSearchParams(location.search).has('local')) Object.assign(state, { server: '', local: true, configPath: '/Users/me/Documents/dba-center.yaml', configVersion: '2026-11-25.1' });
  const nothing = async () => state;
  return {
    mock: true,
    state: async () => state,
    reloadConfig: nothing,
    logout: nothing,
    // With "?first" in the address the prototype starts at the first-run pages.
    connectServer: async (address) => {
      state.server = address;
      await new Promise((r) => setTimeout(r, 1800)); // the browser sign-in
      Object.assign(state, { configLoaded: true, signedIn: true, serverNeeds: '' });
      return state;
    },
    cancelServerLogin: async () => {},
    syncServer: nothing,
    useConfigFile: async (path) => {
      await new Promise((r) => setTimeout(r, 400));
      Object.assign(state, { server: '', local: true, configPath: path, configLoaded: true });
      return state;
    },
    signInJira: async (site, email) => {
      await new Promise((r) => setTimeout(r, 600));
      Object.assign(state, { site: site || state.site, email, signedIn: true, authError: '' });
      return state;
    },
    forgetConfigFile: async () => {
      Object.assign(state, { local: false, configPath: '', configLoaded: false, signedIn: false });
      return state;
    },
    chooseConfigFile: async () => '/Users/me/Documents/dba-center.yaml',
    chooseSaveConfig: async () => '/Users/me/Documents/argusdesk-settings.yaml',
    wizardConnect: async (site, email) => {
      await new Promise((r) => setTimeout(r, 500));
      Object.assign(state, { site: site || state.site, email, signedIn: true, authError: '' });
      return state;
    },
    wizardProjects: async () => {
      await new Promise((r) => setTimeout(r, 400));
      return [
        { key: 'REQ', name: '요청 접수', serviceDesk: true },
        { key: 'OPS', name: '운영 업무', serviceDesk: false },
        { key: 'MKT', name: '마케팅 캘린더', serviceDesk: false },
      ];
    },
    wizardFloor: async (key) => {
      await new Promise((r) => setTimeout(r, 500));
      const st = (id: string, name: string, category: string, zone: string) => ({ id, name, category, zone, types: ['작업 요청', '계정 요청'] });
      return {
        key,
        name: key === 'REQ' ? '요청 접수' : '운영 업무',
        statuses: [st('1', '승인 요청', 'new', 'approval'), st('2', '검토 중', 'indeterminate', 'review'), st('3', '대기', 'new', 'lobby'), st('4', '진행 중', 'indeterminate', 'work'), st('5', '완료', 'done', 'done'), st('6', '취소됨', 'done', 'returns')],
        types: ['작업 요청', '계정 요청', '하위 작업'],
        dates: [{ id: 'duedate', name: '기한', kind: 'date' }, { id: 'customfield_1', name: '작업완료요청일시', kind: 'datetime' }],
      };
    },
    wizardBuild: async (spec) => `# argusDesk 설정 (목업)\nname: "${spec.name}"\nspaces:\n${spec.floors.map((f) => `  - id: ${f.key.toLowerCase()}\n    project: "${f.key}"`).join('\n')}\n`,
    wizardSave: async (path) => {
      await new Promise((r) => setTimeout(r, 400));
      Object.assign(state, { server: '', local: true, configPath: path, configLoaded: true });
      return state;
    },
    forgetServer: async () => {
      Object.assign(state, { server: '', serverNeeds: '', configLoaded: !first, signedIn: !first });
      return state;
    },
    onServer: () => {},
    // made-up notices from a team server, to show where they appear (fixed times: read ones stay read)
    serverFeed: async (): Promise<ServerFeed | null> =>
      state.server
        ? {
            notices: mockNotices,
            total: mockNotices.length,
            system: 'warn',
            systemUrl: 'https://argus.example.com/system-status',
            allUrl: 'https://argus.example.com/notifications',
          }
        : null, // without Argus there are no notices
    onFeed: () => {},
    onTray: () => {},
    // presence: teammates wander between rooms now and then; one has the app closed
    // no real weather in the prototype: the season's made-up one is shown
    weather: async () => ({ kind: '', temp: 0, place: '', at: '' }),
    onWeather: () => {},
    setPresence: () => {},
    teamPresence: async () => ({ on: true, members: wander(Date.now()) }),
    onPresence: (cb) => {
      setInterval(() => cb({ on: true, members: wander(Date.now()) }), 5000);
    },
    setNotify: async (on) => {
      state.notify = on;
      return state;
    },
    onLoad: (cb) => void loadWatchers.push(cb),
    // ?slowload: the first reading takes a few seconds and says how far it is, as Jira's does
    snapshot: async () => {
      if (slowLoad && !loaded) {
        for (let i = 1; i <= 48; i++) {
          await new Promise((r) => setTimeout(r, 40 + Math.random() * 90));
          loadWatchers.forEach((cb) => cb(i / 48));
        }
        loaded = true;
      }
      return snapshot(boxes, now);
    },
    refresh: async () => tick(),
    ticketDetail: async (key) => {
      await new Promise((r) => setTimeout(r, 350));
      const b = boxes.find((x) => x.key === key);
      return {
        key,
        // The script, handler and image below are here to show they are removed.
        descriptionHtml: `<p>안녕하세요. <b>${b?.summary ?? ''}</b> 요청드립니다.</p>
<h3>대상</h3><ul><li>환경: 운영</li><li>데이터베이스: <code>sample_db</code></li></ul>
<pre>ALTER TABLE sample_order ADD INDEX idx_created_at (created_at);</pre>
<table><tr><th>항목</th><th>값</th></tr><tr><td>예상 행 수</td><td>1,200만</td></tr><tr><td>희망 시간</td><td>업무 시간 외</td></tr></table>
<p onclick="alert(1)">참고 문서: <a href="https://example.com/doc">설계 문서</a> <img src="x" alt="구성도"></p><script>alert(1)</script>`,
        comments: thread(key).map((c) => ({ ...c })),
        remote: b?.links?.length ? [{ title: '인프라팀 변경 요청 #88', url: 'https://infra.example.com/requests/88', relation: '관련', app: '인프라 데스크', resolved: false }] : [],
        attachments: b?.space === 'internal' ? (attached.get(key)?.length ?? 0) : 1,
        files: b?.space === 'internal' ? (attached.get(key) ?? []) : [{ id: 'f0', name: '요청서.pdf', size: 184320, mime: 'application/pdf', author: b?.reporter ?? '', created: new Date(now - 3 * HOUR).toISOString(), url: '' }],
        forms: b?.space === 'internal' ? [] : [
          {
            name: '스키마 변경 요청서',
            submitted: true,
            answers: [
              { label: '작업 구분', value: 'DDL 배포 요청' },
              { label: '대상 데이터베이스', value: 'sample_db, sample_db_stage' },
              { label: '작업 완료 요청일시', value: '2026-12-03 11:00' },
              { label: '개인정보 컬럼 포함 여부', value: '미포함' },
              { label: '요청 사유', value: '주문 통계 조회가 느려 created_at 조건에 인덱스가 필요합니다.\n배포 전날까지 스테이지에 먼저 반영 부탁드립니다.' },
              { label: '실행할 SQL', value: 'ALTER TABLE sample_order\n  ADD INDEX idx_created_at (created_at);\n\nALTER TABLE sample_order_item\n  ADD COLUMN memo VARCHAR(200) NULL;' },
              { label: '비고', value: '' },
            ],
          },
        ],
        formsError: '',
        // internal tickets have no service desk form: the create-screen fields the settings list come back instead
        fields: b?.space === 'internal'
          ? b.type === types2[1][0]
            ? [
                { label: '작업 구분', value: '정기 점검' },
                { label: '작업 대상', value: 'sample-cluster-01' },
                { label: '작업 예상 시작 일시', value: '2026-12-08 22:00' },
                { label: '작업 내용', value: '- 목표 데이터 : 대상 1,200건\n- 목표 시간 : 22시부터 23시 사이' },
              ]
            : [
                { label: '내부 작업 구분', value: '운영' },
                { label: '기한', value: '2026-12-10' },
                {
                  label: '내부 작업 내용',
                  value: '백업 보관 주기를 점검하고 정리합니다.\n- 대상: sample-cluster-01\n- 보관: 7일 → 14일\nSET GLOBAL binlog_expire_logs_seconds = 1209600;',
                  html: '<p>백업 보관 주기를 점검하고 <b>정리</b>합니다.</p>\n\n<ul>\n\t<li>대상: sample-cluster-01</li>\n\t<li>보관: 7일 → 14일</li>\n</ul>\n\n<pre><code>SET GLOBAL binlog_expire_logs_seconds = 1209600;</code></pre>',
                },
              ]
          : undefined,
      };
    },
    ticketActions: async (key) => {
      await pause();
      const b = find(key);
      const at = order.indexOf(b.zone);
      const transitions = [];
      const at2 = order2.indexOf(b.zone);
      if (at2 >= 0 && at2 + 1 < order2.length) {
        const [id, name] = statusOf[order2[at2 + 1]];
        transitions.push({ id: `to-${id}`, name: b.zone === 'i-approval' ? '내부업무 승인' : name, toId: id, toName: name, toKind: 'work', needs: [] });
        if (b.zone === 'i-approval') transitions.push({ id: 'to-20005', name: '승인 취소', toId: '20005', toName: '업무 취소', toKind: 'returned', needs: [] });
      }
      if (at >= 0 && at + 1 < order.length && b.zone !== 'approval') {
        const [id, name] = statusOf[order[at + 1]];
        transitions.push({ id: `to-${id}`, name: `${name}(으)로`, toId: id, toName: name, toKind: '', needs: [] });
      }
      if (b.zone === 'review') transitions.push({ id: 'to-10006', name: '반려', toId: '10006', toName: '반려', toKind: 'returned', needs: ['반려 사유'] });
      if (b.zone === 'lobby') transitions.push({ id: 'to-10006', name: '요청 취소', toId: '10006', toName: '반려', toKind: 'returned', needs: [] });
      if (b.zone !== 'lobby' && b.zone !== 'dock' && b.zone !== 'returns' && b.space === 'requests' && !transitions.some((t) => t.toKind === 'returned')) {
        transitions.push({ id: 'to-10006', name: '작업 요청 취소', toId: '10006', toName: '반려', toKind: 'returned', needs: [] });
      }
      const approvals =
        b.zone === 'approval'
          ? [{ id: 'a1', name: 'DBA 승인', canAnswer: true, approvers: [{ id: 'u1', name: '김하늘', decision: 'pending' }, { id: 'u3', name: '박서준', decision: 'pending' }] }]
          : [];
      // the schedule, as the settings name it: a date-time, and (for some types) whether it is settled
      const local = (v?: string) => (v && v.length > 10 ? new Date(v).toLocaleString('sv-SE').slice(0, 16).replace(' ', 'T') : v ?? '');
      const fields: EditField[] = [{ id: 'customfield_1', name: 'DT_작업완료요청일시', kind: 'datetime', options: [], value: local(b.deploy), chosen: [], editable: true, role: 'deploy', yes: '', no: '' }];
      if (b.type.includes('스키마')) fields.push({ id: 'customfield_2', name: 'DT_EDD_운영배포일정확정여부', kind: 'option', options: [{ id: '34927', name: '배포 일정 확정' }, { id: '34928', name: '배포 일정 미정' }], value: '', chosen: [settled.has(key) ? '34927' : '34928'], editable: true, role: 'confirm', yes: '34927', no: '34928' });
      // who approves it: the desk has two lists of people, the internal floor one person
      const named = (ids: string[]) => ids.map((id) => ({ id, name: directory.get(id) ?? id }));
      const mark = (id: string, name: string, kind: 'user' | 'users', ids: string[]): EditField => ({ id, name, kind, options: [], value: '', chosen: ids, people: named(ids), editable: true, role: '', yes: '', no: '' });
      const approvers =
        b.space === 'internal'
          ? [mark('cf-lead', '[INT]업무 승인자', 'user', chosenOf(key, 'cf-lead', ['u9']))]
          : [mark('cf-dept', 'REQ_요청부서승인자', 'users', chosenOf(key, 'cf-dept', ['u11'])), mark('cf-team', 'REQ_인프라엔지니어링_승인자', 'users', chosenOf(key, 'cf-team', ['u1', 'u3']))];
      return { key, transitions: transitions.map((t) => ({ ...t, toZone: zoneOfStatus(t.toId) })), approvals, serviceDesk: b.space === 'requests', approvalsError: '', fields, approvers };
    },
    setTicketField: async (key, id, _kind, value, chosen) => {
      await pause();
      const b = find(key);
      if (id === 'customfield_1') b.deploy = value ? new Date(value).toISOString() : undefined;
      if (id === 'customfield_2') chosen.includes('34927') ? settled.add(key) : settled.delete(key);
      if (id.startsWith('cf-')) approverPicks.set(`${key}|${id}`, [...chosen]);
      b.updated = new Date(now + ++stamp).toISOString();
      publish([{ kind: 'updated', key }]);
    },
    moveTicket: async (key, id) => {
      await pause();
      move(find(key), zoneOfStatus(id.replace('to-', '')));
    },
    assignTicket: async (key, account) => {
      await pause();
      const b = find(key);
      const id = account === 'me' ? 'u1' : account;
      [b.assigneeId, b.assignee] = people.find((p) => p[0] === id) ?? ['', ''];
      b.mine = b.assigneeId === 'u1';
      b.updated = new Date(now + ++stamp).toISOString();
      publish([{ kind: 'updated', key }]);
    },
    answerApproval: async (key, _id, approve) => {
      await pause();
      move(find(key), approve ? 'work' : 'returns');
    },
    // the team: those with tickets, and one back from a holiday with none yet
    teamPeople: async () => [...people.filter(([id]) => id !== 'u1').map(([id, name]) => ({ id, name })), { id: 'u5', name: '한지우' }].sort((a, b) => a.name.localeCompare(b.name, 'ko')),
    // the desk's agents: the team and a few from other teams who work the same desk
    findAssignable: async (_key, query) => {
      await pause();
      const agents = [...people.map(([id, name]) => ({ id, name })), { id: 'u5', name: '한지우' }, { id: 'u10', name: '한서연 플랫폼' }, { id: 'u13', name: '윤도현 인프라' }];
      return agents.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));
    },
    // Jira's text search, roughly: every word somewhere in the key, title, people or type, newest change first
    findTickets: async (query) => {
      await new Promise((r) => setTimeout(r, 600));
      const q = query.trim().toLowerCase();
      if (q === 'error') throw new Error('Jira가 응답하지 않습니다');
      const words = q.split(/\s+/).filter(Boolean);
      const key = /^\d+$/.test(q) ? `-${q}` : '';
      return [...boxes, ...archive]
        .filter((b) => (key && b.key.endsWith(key)) || words.every((w) => `${b.key} ${b.summary} ${b.reporter} ${b.assignee} ${b.type}`.toLowerCase().includes(w)))
        .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))
        .slice(0, 30)
        .map((b) => ({ ...b }));
    },
    linkKinds: async () => {
      await pause();
      return [
        { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        { id: '10001', name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
        { id: '10002', name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
        { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
      ];
    },
    pickTickets: async (key, query) => {
      await pause();
      const q = query.trim().toLowerCase();
      const outside = [{ key: 'SEC-501', summary: '신규 테이블 보안 검토' }, { key: 'INFRA-97', summary: 'RDS 파라미터 그룹 정리' }];
      return [...[...boxes, ...archive].map((b) => ({ key: b.key, summary: b.summary })), ...outside]
        .filter((p) => p.key !== key && `${p.key} ${p.summary}`.toLowerCase().includes(q))
        .slice(0, 12);
    },
    linkTicket: async (key, typeId, outward, other) => {
      await pause();
      const kinds: Record<string, [string, string]> = { '10000': ['blocks', 'is blocked by'], '10001': ['clones', 'is cloned by'], '10002': ['duplicates', 'is duplicated by'], '10003': ['relates to', 'relates to'] };
      const all = [...boxes, ...archive];
      const me = all.find((b) => b.key === key);
      const it = all.find((b) => b.key === other);
      if (!me) throw new Error('티켓을 찾지 못했습니다');
      if (me.links?.some((l) => l.key === other)) throw new Error('이미 연결된 티켓입니다');
      const [out, inn] = kinds[typeId] ?? ['relates to', 'relates to'];
      const id = `lk${Date.now()}`;
      const relation = outward ? out : inn;
      me.links = [...(me.links ?? []), { id, key: other, summary: it?.summary ?? '다른 팀 요청', status: it?.status ?? '진행 중', category: it?.zone === 'dock' ? 'done' : 'indeterminate', relation, blocker: relation === 'is blocked by', type: it?.type ?? '작업' }];
      me.blocked = me.links.some((l) => l.blocker && l.category !== 'done');
      if (it) it.links = [...(it.links ?? []), { id, key, summary: me.summary, status: me.status, category: 'indeterminate', relation: outward ? inn : out, blocker: outward && out === 'blocks', type: me.type }];
      return me.links.map((l) => ({ ...l }));
    },
    unlinkTicket: async (key, linkId) => {
      await pause();
      const all = [...boxes, ...archive];
      all.forEach((b) => b.links && (b.links = b.links.filter((l) => l.id !== linkId)));
      const me = all.find((b) => b.key === key);
      if (me) me.blocked = (me.links ?? []).some((l) => l.blocker && l.category !== 'done');
      return (me?.links ?? []).map((l) => ({ ...l }));
    },
    findPeople: async (query) => {
      await pause();
      const all = [...people.map(([id, name]) => ({ id, name })), { id: 'u8', name: '오세린 내부통제' }, { id: 'u9', name: '한지우 인프라' }, { id: 'u10', name: '한서연 플랫폼' }, { id: 'u11', name: '정민서 커머스' }, { id: 'u12', name: '문가은 데이터' }];
      return all.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));
    },
    // the roof garden's multi-agent projects: a made-up event stream
    roofOpen: async () => ({ ready: true, dbPath: '~/.argusdesk/roof/roof.db', claudeBin: 'claude', running: true, agents: 5, canStart: true }),
    roofClose: async () => {},
    roofHistory: () => roof.history(),
    onRoofItem: (cb) => roof.on(cb),
    roofPending: () => roof.pending(),
    roofTemplates: () => roof.templates(),
    roofSettings: () => roof.settings(),
    roofSaveSettings: (st) => roof.saveSettings(st),
    roofClaudeVersion: async () => '2.1.334 (Claude Code)',
    roofChatOpen: (spec) => roof.chatOpen(spec),
    roofChatSetRoutine: (id, r) => roof.chatRoutine(id, r),
    roofChatRunRoutine: (id) => roof.chatRun(id),
    roofChatOpenSaved: async () => {},
    roofChatSend: (id, text) => roof.chatSend(id, text),
    roofChatStop: (id) => roof.chatStop(id),
    roofChatEnd: (id) => roof.chatEnd(id),
    roofMCPServers: () => roof.mcpList(),
    roofSaveMCPServer: (srv) => roof.mcpSave(srv),
    roofDeleteMCPServer: (id) => roof.mcpDelete(id),
    roofTestMCPServer: (id) => roof.mcpTest(id),
    roofLoginMCPServer: (id) => roof.mcpLogin(id),
    roofSkills: () => roof.skills(),
    roofSkillsDir: async () => '~/.claude/skills',
    roofSkill: (name) => roof.skill(name),
    roofSaveSkill: (name, content) => roof.saveSkill(name, content),
    roofNewSkill: (name, description) => roof.newSkill(name, description),
    roofImportSkill: (_path, replace) => roof.importSkill(replace),
    roofRemoveSkill: (name) => roof.removeSkill(name),
    roofSkillVersions: (name) => roof.skillVersions(name),
    roofSkillVersion: (name, id) => roof.skillVersion(name, id),
    roofRevealSkill: async () => {},
    chooseSkillSource: async () => '/Users/me/Downloads/query-checklist.skill',
    roofSaveTemplate: (t) => roof.saveTemplate(t),
    roofDeleteTemplate: (id) => roof.deleteTemplate(id),
    roofToolGroups: () => roof.toolGroups(),
    roofStartProject: (p) => (p.ticket ? roof.startTicket(p.template, p.ticket, p.title, p.goal, p.guide) : roof.start(p.template, p.goal, p.guide)),
    roofGuides: () => roof.guides(),
    roofSaveGuide: (g) => roof.saveGuide(g),
    roofDeleteGuide: (id) => roof.deleteGuide(id),
    roofMarkHandoff: (run, ticket) => roof.markHandoff(run, ticket),
    roofStop: (run) => roof.stop(run),
    roofDecide: (gate, approve, note, always) => roof.decide(gate, approve, note, always),
    roofAnswer: (ask, text) => roof.answer(ask, text),
    roofSend: (run, to, text) => roof.send(run, to, text),
    chooseFolder: async () => '/Users/me/work/order-api',
    diagnostics: async () => 'ArgusDesk (프로토타입) · 가짜 데이터\n\n최근 기록\n11:00:01  시작\n11:00:02  Argus에서 Jira 토큰 받음\n11:00:03  Jira 로그인 성공\n11:00:04  Jira 읽기 성공: 상자 42개\n',
    saveAttachment: async (id) => {
      await pause();
      return `~/Downloads/${[...attached.values()].flat().find((f) => f.id === id)?.name ?? '요청서.pdf'}`;
    },
    revealFile: async () => {},
    attachFile: async (key, name, base64) => {
      await pause();
      const size = Math.floor((base64.length * 3) / 4);
      if (size > 10 * 1024 * 1024) throw new Error(`${name}: Jira가 받는 크기보다 큰 파일입니다`);
      const list = attached.get(key) ?? [];
      list.push({ id: `f${++stamp}`, name, size, mime: /\.(png|jpe?g|gif|webp)$/i.test(name) ? 'image/png' : 'application/octet-stream', author: people[0][1], created: new Date().toISOString(), url: 'https://example.atlassian.net/rest/api/3/attachment/content/1' });
      attached.set(key, list);
    },
    createForm: async (space, type) => {
      await pause();
      const lead = [{ id: 'u9', name: '한지우' }];
      const parts = [{ id: 'c1', name: '운영' }, { id: 'c2', name: '업그레이드' }, { id: 'c3', name: '작업계획 보고서' }];
      const head: CreateForm['fields'] = [{ id: 'summary', name: '요약', required: true, hasDefault: false, kind: 'text' }];
      const tail: CreateForm['fields'] = [
        { id: 'cf-lead', name: '업무 승인자', required: true, hasDefault: true, kind: 'user', people: lead },
        { id: 'components', name: '컴포넌트', required: false, hasDefault: false, kind: 'options', options: parts },
      ];
      // the three kinds show three forms: a plain one, a report with a template and a link, and one that has to be written in Jira
      const own: CreateForm['fields'] =
        type === types2[1][0]
          ? [
              { id: 'cf-kind', name: '작업 구분', required: true, hasDefault: false, kind: 'option', options: [{ id: '1', name: '정기 점검' }, { id: '2', name: '복구 훈련' }] },
              { id: 'cf-from', name: '작업 예상 시작 일시', required: true, hasDefault: false, kind: 'datetime' },
              { id: 'cf-target', name: '작업 대상', required: true, hasDefault: false, kind: 'text' },
              { id: 'cf-body', name: '작업 내용', required: true, hasDefault: true, kind: 'long', default: '- **계획에는 아래 항목을 적습니다.**\n  - 목표 데이터 : 대상 {COUNT}건\n  - 목표 시간 : {hh}시부터 {hh}시 사이\n---' },
              { id: 'cf-watch', name: '내부통제 참조자', required: true, hasDefault: true, kind: 'users', people: [{ id: 'u8', name: '오세린' }] },
              { id: 'issuelinks', name: '연결된 이슈', required: true, hasDefault: false, kind: 'links', default: 'l1', options: [{ id: 'l1', name: 'relates to' }, { id: 'l2', name: 'blocks' }] },
            ]
          : [
              { id: 'cf-kind', name: '내부 작업 구분', required: true, hasDefault: false, kind: 'option', options: [{ id: '1', name: '운영' }, { id: '2', name: '개선' }] },
              { id: 'duedate', name: '기한', required: true, hasDefault: false, kind: 'date' },
              { id: 'cf-body', name: '내부 작업 내용', required: true, hasDefault: false, kind: 'long' },
              { id: 'priority', name: '우선 순위', required: false, hasDefault: true, kind: 'option', default: '3', options: [{ id: '2', name: 'High' }, { id: '3', name: 'Medium' }, { id: '4', name: 'Low' }] },
              { id: 'cf-start', name: '시작 날짜', required: false, hasDefault: false, kind: 'date' },
            ];
      const fields = [...head, ...own.filter((f) => f.required), ...tail.filter((f) => f.required), ...own.filter((f) => !f.required), ...tail.filter((f) => !f.required)];
      const blocked = type === types2[2][0] ? ['연관 자산'] : [];
      // the plan type shows a settings list that left out a Jira-required field and named one Jira does not have
      if (type === types2[1][0]) for (const f of fields) if (f.id === 'cf-watch') f.forced = true;
      const missing = type === types2[1][0] ? ['검토 결과'] : [];
      return { space, type, fields: blocked.length ? [] : fields, missing, auto: [], blocked, jiraUrl: 'https://example.atlassian.net/secure/CreateIssue.jspa' };
    },
    ticketEditForm: async (key) => {
      await pause();
      const b = find(key);
      if (b.reporterId !== 'u1') throw new Error('내가 만든 티켓만 앱에서 고칠 수 있습니다');
      return {
        key,
        fields: [
          { id: 'summary', name: '요약', required: true, hasDefault: false, kind: 'text', default: b.summary },
          { id: 'description', name: '설명', required: false, hasDefault: false, kind: 'long', default: edits.get(key) ?? '- 대상: 예시 DB\n- 일정: 이번 주 안' },
          { id: 'cf-kind', name: '내부 작업 구분', required: false, hasDefault: false, kind: 'option', default: '1', options: [{ id: '1', name: '운영' }, { id: '2', name: '개선' }] },
          { id: 'cf-start', name: '시작 날짜', required: false, hasDefault: false, kind: 'date', default: '' },
        ],
        kept: ['내부 작업 내용'],
      };
    },
    updateTicket: async (key, values) => {
      await pause();
      const b = find(key);
      if (typeof values.summary === 'string') b.summary = values.summary;
      if (typeof values.description === 'string') edits.set(key, values.description);
      b.updated = new Date(now + ++stamp).toISOString();
      publish([{ kind: 'updated', key }]);
    },
    createTicket: async (_space, type, values, assignee) => {
      await pause();
      const b = make('i-wait', 0, Date.now());
      b.space = 'internal';
      b.key = b.key.replace('REQ', 'INT');
      b.url = b.url.replace('REQ', 'INT');
      b.summary = String(values.summary ?? '');
      [b.type, b.tag] = types2.find(([name]) => name === type) ?? types2[0];
      b.workflow = 'internal';
      b.reporter = '김하늘';
      b.reporterId = 'u1';
      const who = assignee === 'me' ? people[0] : people.find(([id]) => id === assignee);
      if (who) [b.assigneeId, b.assignee] = who;
      b.mine = b.assigneeId === 'u1';
      b.path = [{ statusId: statusOf['i-wait'][0], name: statusOf['i-wait'][1], state: 'current' }];
      boxes.push(b);
      setTimeout(tick, 400);
      return b.key;
    },
    addComment: async (key, text, mode, mentioned) => {
      await pause();
      await pause();
      const b = find(key);
      thread(key).push({ id: `c${++stamp}`, author: '김하늘', authorId: 'u1', created: new Date(now).toISOString(), edited: false, bodyHtml: html(text, mentioned), internal: mode === 'internal', text, mentioned, mine: true });
      console.info('comment', JSON.stringify(text));
      b.updated = new Date(now + ++stamp).toISOString();
      if (mode !== 'internal') b.reply = undefined; // answered
      publish([{ kind: 'updated', key }]);
    },
    editComment: async (key, id, text, mentioned) => {
      await pause();
      const c = thread(key).find((x) => x.id === id);
      if (!c || !c.mine) throw new Error('내가 쓴 댓글만 수정할 수 있습니다');
      Object.assign(c, { text, mentioned, bodyHtml: html(text, mentioned), edited: true });
      const b = find(key);
      b.updated = new Date(now + ++stamp).toISOString();
      publish([{ kind: 'updated', key }]);
    },
    deleteComment: async (key, id) => {
      await pause();
      written.set(key, thread(key).filter((x) => x.id !== id));
      const b = find(key);
      b.updated = new Date(now + ++stamp).toISOString();
      publish([{ kind: 'updated', key }]);
    },
    openUrl: (url) => console.info('open', url),
    onBoard: (cb) => void listeners.push(cb),
    onError: () => {},
    gameStats: async () => game(),
    setAvatar: async (look) => {
      await pause();
      chosen.u1 = look;
      const s = game();
      gameListeners.forEach((cb) => cb(s));
    },
    // the week's record: what is in the dock now, and a made-up history for weeks before
    weekFacts: async (from, to) => {
      await new Promise((r) => setTimeout(r, 500));
      const inWeek = (iso: string) => iso.slice(0, 10) >= from && iso.slice(0, 10) < to;
      const docked = boxes.filter((b) => b.zone === 'dock' && inWeek(b.updated)).map((b) => ({ key: b.key, space: b.space, type: b.type, created: b.created, at: b.updated }));
      const types = [...new Set(boxes.map((b) => b.type))];
      const made = docked.length
        ? docked
        : Array.from({ length: 17 }, (_, i) => {
            const at = new Date(`${from}T09:00:00`);
            at.setHours(at.getHours() + i * 9);
            return { key: `REQ-${60 + i}`, space: boxes[0].space, type: types[i % types.length], created: new Date(at.getTime() - (6 + (i % 5) * 19) * 3_600_000).toISOString(), at: at.toISOString() };
          });
      return { from, to, arrived: boxes.filter((b) => inWeek(b.created)).length || 21, finished: made };
    },
    myVacations: async () => ({ ...vacation, list: [...vacation.list] }),
    saveVacation: async (id, from, to, kind, coverId) => {
      await pause();
      if (!from || !to) throw new Error('시작일과 종료일을 모두 입력해 주세요');
      const clash = vacation.list.find((v) => v.id !== id && from <= v.to && v.from <= to);
      if (clash) throw new Error(`이미 등록된 휴가(${clash.from === clash.to ? clash.from : `${clash.from} ~ ${clash.to}`})와 날짜가 겹칩니다`);
      const v = { id: id || `v${Date.now()}`, from, to, kind, coverId, cover: people.find(([pid]) => pid === coverId)?.[1] ?? '' };
      vacation.list = [...vacation.list.filter((x) => x.id !== id), v].sort((a, b) => a.from.localeCompare(b.from));
      const s = game();
      gameListeners.forEach((cb) => cb(s));
      return { ...vacation, list: [...vacation.list] };
    },
    deleteVacation: async (id) => {
      await pause();
      vacation.list = vacation.list.filter((x) => x.id !== id);
      const s = game();
      gameListeners.forEach((cb) => cb(s));
      return { ...vacation, list: [...vacation.list] };
    },
    onGame: (cb) => void gameListeners.push(cb),
    checkUpdate: async () => ({
      current: '0.1.0',
      available: false,
      supported: false,
      release: { version: '0.1.0', tag: 'v0.1.0', name: '', notes: '', notesHtml: '', url: '', published: '', assetName: '', assetUrl: '', assetSize: 0 },
    }),
    lastUpdateCheck: async () => Date.now(),
    releaseNotes: async () => {
      throw new Error('프로토타입에는 릴리스가 없습니다');
    },
    notesToShow: async () => '',
    installUpdate: async () => {},
    restartApp: async () => {},
    onUpdateProgress: () => {},
  };
}
