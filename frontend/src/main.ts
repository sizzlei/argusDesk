import { lookOf } from './avatars';
import { connect } from './backend';
import { news } from './game';
import { filtersOpen, renderFilters, toggleFilters } from './filters';
import { finderOpen, initFinder, openFinder, toggleFinder } from './finder';
import { initKeys, keyLabel, openKeySettings } from './keys';
import { renderHud } from './hud';
import { addNotes, noticeCount, noticesOpen, renderNotices, seenTicket, setServerFeed, toggleNotices } from './notices';
import { setViewers, closeFront, closeTickets, onAnswered, openTicket, openTickets, setStrength, syncTickets } from './panel';
import { AGE, OFFICE, ROOF, Scene, TAGS } from './scene';
import { roofActions } from './scene/roof';
import { buildRuns, hivesOf, merge, type Item, type PendingReq } from './roofmodel';
import { openNewProject } from './roofnew';
import { liftOfChat, liftOfRun, openHandoff, ticketContext } from './roofticket';
import { openReplay } from './roofreplay';
import { openGuides } from './roofguides';
import { setLift } from './panel';
import { openTeams } from './roofteams';
import { chatsOf, isChat, openChat, openNewChat, refreshChat, type ChatView } from './roofchat';
import { isJob, markJobSeen, openJobMaker } from './roofjobs';
import { openRoofSettings } from './roofsettings';
import { openMCP } from './roofmcp';
import { openSkills } from './roofskills';
import { type ProfileAction, profileOpen, renderProfile, toggleProfile } from './profile';
import { renderSetup } from './setup';
import type { Presence, WeatherNow, AppState, Box, Change, GameStats, Snapshot } from './types';
import { checkForUpdates, initUpdates } from './update';
import { showBriefing, watchPresence } from './briefing';
import { arrived, seasonYear } from './growth';
import { renderWeek } from './week';
import { openReport } from './report';
import { questTally, questsOpen, renderQuests, toggleQuests, updateQuests } from './quests';
import { icon, initRailTips } from './rail';
import { readDust } from './dust';
import { loadProgress, loading } from './loading';
import { sameDayClashes } from './targets';
import { type SettingsGroup, renderSettings, settingsOpen, toggleSettings } from './settings';
import { deployPopupDue, deploysToday } from './deploy';
import { WEATHER_NAME, setWeatherOn, weatherAt, weatherOn } from './weather';
import { days, openAvatarPicker, openVacation } from './vacation';
import { startTour, tourRunning, tourSeen } from './tour';
import { chooseAction, confirmAction, errText, h, openDiagnostics, setNativeCopy, toast } from './ui';
import { openWaybill } from './waybill';
import { type Filter, applyFilter, loadFilter, saveFilter, unassigned } from './view';

// Something broke that nothing caught: say so once, instead of a screen that
// silently stops answering. The same message is not repeated.
const told = new Set<string>();
function tell(what: unknown) {
  const text = what instanceof Error ? what.message : String(what ?? '');
  if (!text || told.has(text) || /ResizeObserver loop/.test(text)) return;
  told.add(text);
  console.error(what);
  toast(`화면에서 오류가 났습니다: ${text.slice(0, 200)}`, 'error');
}
window.addEventListener('error', (e) => tell(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => tell(e.reason));

async function boot() {
  const backend = await connect();
  if (backend.copy) setNativeCopy(backend.copy);
  let state: AppState = await backend.state();
  let snap: Snapshot | null = null;
  let space = 0;
  let lastError = '';
  let selected: Box | null = null;
  let game: GameStats | null = null;
  let gameOpen = false;
  // the week's deployments board, opened from the work room's whiteboard
  const week = { open: false, offset: 0, mine: false };
  let spot = ''; // the teammate whose boxes are lit
  let awaited = ''; // a ticket I just made: its window opens when the box arrives
  // The filter narrows what the room and the counters show.
  let filter = loadFilter();
  let hidden = new Set<string>();
  /** The snapshot as the room and the counters show it. */
  const view = (): Snapshot | null => {
    if (!snap) return null;
    const v = applyFilter(snap, filter);
    hidden = v.hidden;
    return v.snap;
  };
  const setFilter = (next: Filter) => {
    filter = next;
    saveFilter(next);
    draw([]);
    hud();
    legend();
  };
  /**
   * Draws the room from the current snapshot and filter. While the window is
   * hidden (closed to the tray, all day long) nothing is drawn: the changes
   * wait, and the room is drawn once when it is shown again, with them.
   */
  let waiting: Change[] | null = null;
  const draw = (changes: Change[]) => {
    if (document.hidden) {
      waiting = [...(waiting ?? []), ...changes].slice(-60);
      return;
    }
    waiting = null;
    const v = view();
    if (v) scene.update(v, changes.filter((c) => !hidden.has(c.key)), hidden);
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (waiting || scene.dirty)) draw(waiting ?? []);
  });

  const tooltip = document.getElementById('tooltip')!;
  // The name of a box is for the room only: over a window, a panel or a rail it goes away
  // (the room does not hear the pointer leave a box when something lies over it).
  document.addEventListener('pointerover', (e) => {
    if (!(e.target instanceof HTMLCanvasElement)) tooltip.hidden = true;
  });
  // Ticket windows float over the room. The window in front marks its box.
  const tickets = {
    onFocus: (key: string) => scene.mark(key),
    onClose: (key: string) => {
      if (selected?.key === key) {
        scene.mark('');
        selected = null; // nothing in front any more: my place says so
      }
    },
    onOpen: (key: string) => {
      const box = snap?.boxes.find((b) => b.key === key);
      if (box) visit(box);
    },
  };
  /**
   * Opens the waybill: for the floor shown when tickets are written there,
   * otherwise for the first floor where they are.
   */
  const write = () => {
    if (!snap || !state || document.querySelector('dialog[open]')) return;
    const sp = snap.spaces[space]?.create ? snap.spaces[space] : snap.spaces.find((x) => x.create);
    if (!sp) return;
    const seen = new Set<string>();
    const people = snap.members.filter((m) => !m.me && !seen.has(m.id) && seen.add(m.id)).map((m) => ({ id: m.id, name: m.name.trim().split(/\s+/)[0] }));
    const tickets = snap.boxes.filter((b) => b.space === sp.id).map((b) => ({ key: b.key, summary: b.summary }));
    openWaybill(backend, sp, state.me.trim().split(/\s+/)[0] ?? '', people, tickets, game?.myFatigue === 0, (key, tag) => {
      awaited = key;
      scene.pack(tag);
    });
  };
  const scene = new Scene(document.getElementById('scene')!, {
    onWrite: () => write(),
    onWeek: () => toggleWeek(true),
    onDrop: (box, zone, to) => void dropBox(box, zone, to),
    onSelect: (box) => {
      selected = box;
      if (box && snap) {
        openTicket(box, snap, backend, tickets);
        seenTicket(box.key);
        hud();
      }
      requestAnimationFrame(() => tellPresence());
    },
    onZoom: (scale) => {
      document.getElementById('zoom-pct')!.textContent = `${Math.round(scale * 100)}%`;
    },
    onHover: (box, x, y) => {
      tooltip.hidden = !box;
      if (!box) return;
      tooltip.textContent = `${box.key} · ${box.summary} · ${box.assignee || '미배정'}`;
      // beside the pointer, on the other side where the window ends
      const w = tooltip.offsetWidth;
      const h = tooltip.offsetHeight;
      const left = x + 14 + w > window.innerWidth - 8 ? x - 14 - w : x + 14;
      const top = y + 14 + h > window.innerHeight - 8 ? y - 14 - h : y + 14;
      tooltip.style.left = `${Math.max(8, left)}px`;
      tooltip.style.top = `${Math.max(8, top)}px`;
    },
  });
  scene.setMe(state.meId, state.me);
  await scene.init();
  if (backend.mock) (window as unknown as { scene: Scene }).scene = scene; // the prototype: effects can be tried from the console
  // The weather outside: the real one of the team's city when it could be read
  // in the last two hours, else one made up by the season. `?weather=` forces one.
  let real: WeatherNow = { kind: '', temp: 0, place: '', at: '' };
  const fresh = () => !!real.kind && Date.now() - Date.parse(real.at) < 2 * 3600_000 && !new URLSearchParams(location.search).get('weather');
  const outside = () => (fresh() ? (real.kind as Exclude<WeatherNow['kind'], ''>) : weatherAt());
  const sky = () => scene.setWeather(weatherOn() ? outside() : 'clear');
  sky();
  window.setInterval(sky, 10 * 60_000);
  const takeWeather = (w: WeatherNow) => {
    real = w;
    sky();
  };
  backend.onWeather(takeWeather);
  backend.onLoad(loadProgress);
  void backend.weather().then(takeWeather, () => {});
  onAnswered((key, approve) => scene.stamp(key, approve));
  // The room dims in the evening; whoever would rather not has it switched off, on this computer.
  const HOURS = 'argusdesk.hours';
  try {
    scene.hours = localStorage.getItem(HOURS) !== 'off';
  } catch {
    // not readable: the room follows the hour
  }
  const setHours = (on: boolean) => {
    scene.hours = on;
    try {
      localStorage.setItem(HOURS, on ? 'on' : 'off');
    } catch {
      // it stays for this run only
    }
    draw([]);
    hud();
  };
  // The roof garden: my Claude Code sessions, for whoever turns it on (the prototype has it on).
  const ROOF_KEY = 'argusdesk.roof';
  let roofOn = backend.mock;
  try {
    const kept = localStorage.getItem(ROOF_KEY);
    if (kept) roofOn = kept === 'on';
  } catch {
    // not readable: as it starts
  }
  // what the roof shows: my 1:1 chats, and the multi-agent projects
  let roofItems = new Map<number, Item>();
  let roofPend: PendingReq[] = [];
  let roofBudget = 0;
  let roofReady = false;
  let roofProblem = '';
  let roofOpening = false;
  let roofTimer = 0;
  let roofChats: ChatView[] = [];
  const roofDraw = () => {
    window.clearTimeout(roofTimer);
    roofTimer = window.setTimeout(() => {
      const all = [...roofItems.values()];
      const { live, queued, done } = hivesOf(buildRuns(all.filter((it) => !isChat(it.runId))), roofBudget);
      // only what the core still waits on can be answered (a request that timed out, or one from before a restart, cannot)
      const open = new Set(roofPend.map((p) => p.id));
      for (const v of live) {
        if (v.gate && !open.has(v.gate.id)) v.gate = undefined;
        if (v.ask && !open.has(v.ask.id)) v.ask = undefined;
      }
      roofChats = chatsOf(all, roofPend);
      refreshChat(roofChats);
      // today's tokens, for the solar panels
      const day = new Date().toDateString();
      const today = [...live.map((h) => h.run), ...done].filter((v) => new Date(v.lastAt).toDateString() === day).reduce((n, v) => n + v.tokens, 0) + roofChats.filter((c) => new Date(c.lastAt).toDateString() === day).reduce((n, c) => n + c.tokens, 0);
      const lifted = [...[...live.map((h) => h.run), ...queued, ...done].filter((v) => v.ticket).map(liftOfRun), ...roofChats.filter((c) => c.ticket).map(liftOfChat)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      scene.setRoof({ chats: roofChats, hives: live, queued, done, ready: roofReady, problem: roofProblem, today, lifted, now: Date.now() });
      setLift(roofOn && roofReady ? liftTicket : null);
      hud();
    }, 120);
  };
  const roofPending = async () => {
    roofPend = await backend.roofPending().catch(() => roofPend);
    roofDraw();
  };
  /** Opens the multi-agent part (the first time the roof is on) and reads what happened. */
  const roofOpen = async () => {
    if (!roofOn || roofReady || roofOpening) return;
    roofOpening = true;
    try {
      const st = await backend.roofOpen();
      roofReady = st.ready;
      roofProblem = st.error ?? '';
      if (roofReady) {
        roofItems = merge(roofItems, await backend.roofHistory(5000));
        roofBudget = (await backend.roofSettings()).projectBudget;
        await roofPending();
      }
    } catch (e) {
      roofProblem = errText(e);
    } finally {
      roofOpening = false;
      roofDraw();
    }
  };
  backend.onRoofItem((it) => {
    if (!roofOn) return;
    roofItems = merge(roofItems, [it]);
    const chat = isChat(it.runId);
    if (it.type === 'gate.requested' || it.type === 'user.asked') {
      addNotes([{ key: '', kind: 'approval', title: chat ? 'Claude 대화 승인 요청' : it.type === 'gate.requested' ? 'Claude 프로젝트 승인 요청' : 'Claude 프로젝트 질문', body: 'AI 사무실 알림판에서 확인해 주세요' }], it.at);
    }
    // a ticket project ended: its draft note waits on the lift
    if (it.type === 'run.ended' && it.meta?.reason === 'done') {
      const v = buildRuns([...roofItems.values()].filter((x) => x.runId === it.runId))[0];
      if (v?.ticket && v.result) addNotes([{ key: '', kind: 'summary', title: `AI 사무실 결과 · ${v.ticket}`, body: 'AI 사무실 우편실에서 결과 메모를 확인하고 올려 주세요' }], it.at);
    }
    if (it.type.startsWith('gate.') || it.type.startsWith('user.') || it.type === 'run.ended' || it.type === 'chat.turn') void roofPending();
    else roofDraw();
  });
  // opened once the roof is on; "n분 전" signs and the like are drawn again each minute
  window.setInterval(() => roofOn && !document.hidden && roofReady && roofDraw(), 60_000);
  window.setTimeout(() => void roofOpen(), 1500);
  const roofDone = (what: string) => () => {
    toast(what);
    void roofPending();
  };
  roofActions.create = () => void openNewProject(backend, (id) => toast(`프로젝트를 시작했습니다 (${id.slice(0, 8)})`));
  roofActions.guides = () => void openGuides(backend);
  roofActions.replay = (v) => openReplay(v, [...roofItems.values()]);
  roofActions.handoff = (l) => openHandoff(backend, l, () => toast(`${l.ticket}에 결과 메모를 올렸습니다.`));
  // the cargo lift: a ticket window's button hands the ticket to the AI office, as a 1:1 chat or a project
  async function liftTicket(b: Box) {
    const how = await chooseAction('AI 사무실에 맡기기', `${b.key}을(를) 어떻게 맡길까요? 어느 쪽이든 결과는 내부 메모 초안으로 받고, 확인한 뒤에 올립니다.`, [
      { label: '1:1 대화 · Claude 하나와 주고받으며 처리', value: 'chat' },
      { label: '프로젝트 · 여러 에이전트가 역할을 나눠 처리', value: 'project' },
    ]);
    if (!how) return;
    let detail = null;
    try {
      detail = await backend.ticketDetail(b.key);
    } catch (e) {
      toast(`티켓 내용을 읽지 못해 요약만 넘깁니다: ${errText(e)}`, 'error');
    }
    const lift = { key: b.key, title: `${b.key} ${b.summary}`, context: ticketContext(b, detail) };
    if (how === 'chat') return void openNewChat(backend, (id) => (toast(`${b.key}을(를) 1:1 대화로 맡겼습니다.`), window.setTimeout(() => openChat(backend, roofChats, id), 300)), lift);
    void openNewProject(backend, (id) => toast(`${b.key}을(를) 프로젝트로 맡겼습니다 (${id.slice(0, 8)})`), lift);
  }
  roofActions.newChat = () => openNewChat(backend, (id) => window.setTimeout(() => openChat(backend, roofChats, id), 300));
  roofActions.chat = (id) => openChat(backend, roofChats, id);
  roofActions.newJob = () => openJobMaker(backend, (id) => window.setTimeout(() => openChat(backend, roofChats, id), 300), roofChats.some(isJob) ? 'blank' : 'slack');
  roofActions.job = (id) => {
    const job = roofChats.find((c) => c.id === id);
    if (job) markJobSeen(job.id, job.ranDay);
    openChat(backend, roofChats, id);
    roofDraw(); // its result is read now
  };
  roofActions.teams = () => void openTeams(backend);
  roofActions.settings = () => void openRoofSettings(backend, (s) => {
    roofBudget = s.projectBudget;
    roofDraw();
  });
  roofActions.mcp = () => void openMCP(backend);
  roofActions.skills = () => void openSkills(backend);
  roofActions.decide = (gate, approve, note, always) => backend.roofDecide(gate, approve, note, always).then(roofDone(!approve ? '반려했습니다.' : always ? '승인했습니다. 이 프로젝트에서는 다시 묻지 않습니다.' : '승인했습니다.'), (e) => (toast(errText(e), 'error'), Promise.reject(e)));
  roofActions.answer = (ask, text) => backend.roofAnswer(ask, text).then(roofDone('답을 보냈습니다.'), (e) => (toast(errText(e), 'error'), Promise.reject(e)));
  roofActions.stop = (run) => backend.roofStop(run).then(roofDone('프로젝트를 중지했습니다.'), (e) => (toast(errText(e), 'error'), Promise.reject(e)));
  roofActions.send = (run, to, text) => backend.roofSend(run, to, text).then(() => void toast('메시지를 보냈습니다.'), (e) => (toast(errText(e), 'error'), Promise.reject(e)));
  const setRoof = async (on: boolean) => {
    if (!on && scene.roof.hives.length + scene.roof.queued.length + scene.roof.chats.filter((c) => c.busy).length > 0) {
      if (!(await confirmAction('AI 사무실 끄기', '진행 중이거나 대기 중인 프로젝트, 답을 쓰는 대화가 있습니다. 끄면 모두 멈춥니다.', '끄기', true))) return;
    }
    roofOn = on;
    try {
      localStorage.setItem(ROOF_KEY, on ? 'on' : 'off');
    } catch {
      // it stays for this run only
    }
    if (!on) {
      setLift(null);
      void backend.roofClose();
      roofReady = false;
      roofItems = new Map();
      roofPend = [];
      if (space === ROOF || space === OFFICE) {
        space = 0;
        scene.setSpace(0);
        legend();
      }
    }
    if (on) void roofOpen();
    hud();
  };
  initRailTips();
  document.getElementById('legend-toggle')!.append(icon('legend'));
  document.getElementById('zoom-in')!.addEventListener('click', () => scene.zoom(1.25));
  document.getElementById('zoom-out')!.addEventListener('click', () => scene.zoom(0.8));
  document.getElementById('zoom-fit')!.addEventListener('click', () => scene.resetView());
  /**
   * A box dragged onto a desk lane is given to that person; dragged into
   * another room, it is moved by the Jira transition that leads there (and
   * given to the lane's person too, when dropped on one). Each is confirmed.
   */
  async function dropBox(box: Box, zone: string, to: string | undefined) {
    if (!snap) return;
    const sp = snap.spaces.find((s) => s.id === box.space);
    const zoneName = sp?.zones.find((z) => z.id === zone)?.name ?? zone;
    const who = (id: string) => (id === '' ? '미배정' : `${snap?.members.find((m) => m.id === id)?.name ?? '그 사람'} 님`);
    const assignTo = to !== undefined && to !== box.assigneeId ? to : undefined;
    const meId = snap.members.find((m) => m.me)?.id ?? state.meId;
    const assign = async () => {
      if (assignTo === undefined) return;
      await backend.assignTicket(box.key, assignTo === meId ? 'me' : assignTo);
    };
    try {
      if (zone === box.zone) {
        if (assignTo === undefined) return;
        const off = game?.away.find((a) => a.active && a.id === assignTo);
        const text = assignTo === '' ? `${box.key}의 담당자를 비웁니다.` : `${box.key}을(를) ${who(assignTo)}에게 배정합니다.${off ? ` ${who(assignTo)}은(는) 지금 ${off.kind || '휴가'} 중입니다.` : ''}`;
        if (!(await confirmAction('담당자 변경', text, assignTo === '' ? '비우기' : '배정'))) return;
        await assign();
        toast(assignTo === '' ? `${box.key}의 담당자를 비웠습니다.` : `${box.key}을(를) ${who(assignTo)}에게 배정했습니다.`);
        return;
      }
      const acts = await backend.ticketActions(box.key);
      const ways = acts.transitions.filter((t) => t.toZone === zone);
      if (!ways.length) return void toast(`${box.key}은(는) 지금 ${zoneName}(으)로 바로 옮길 수 없습니다. 티켓 창에서 가능한 처리를 확인해 주세요.`, 'error');
      const free = ways.filter((t) => !t.needs.length);
      if (!free.length) {
        return void toast(`${zoneName}(으)로 옮기려면 Jira에서 ${ways[0].needs.join(', ')}을(를) 입력해야 합니다.`, 'error', [{ label: 'Jira에서 열기', run: () => backend.openUrl(box.url) }]);
      }
      const also = assignTo !== undefined ? ` 담당자는 ${who(assignTo)}(으)로 바꿉니다.` : '';
      let pick = free[0].id;
      if (free.length > 1) {
        const chosen = await chooseAction('상자 옮기기', `${box.key}을(를) ${zoneName}(으)로 옮깁니다.${also} 어떤 처리로 옮길까요?`, free.map((t) => ({ label: t.name, value: t.id })));
        if (!chosen) return;
        pick = chosen;
      } else if (!(await confirmAction('상자 옮기기', `${box.key}을(를) ${zoneName}(으)로 옮깁니다 (${free[0].name}).${also}`, '옮기기'))) return;
      await backend.moveTicket(box.key, pick);
      await assign();
      toast(`${box.key}을(를) ${zoneName}(으)로 옮겼습니다.`);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      void backend.refresh();
    }
  }

  /** Opens a ticket from a notification: its floor comes into view and its window opens. */
  const visit = (box: Box) => {
    if (!snap) return;
    const floor = snap.spaces.findIndex((sp) => sp.id === box.space);
    if (floor >= 0 && floor !== space) {
      space = floor;
      scene.setSpace(floor);
      legend();
    }
    selected = box;
    openTicket(box, snap, backend, tickets);
    seenTicket(box.key);
    scene.focus(box.key);
    scene.walkTo(box.key);
    hud();
  };
  // The panels on the right (notifications, filters, my state) take the same place: one at a time.
  const only = (which: 'notices' | 'filters' | 'profile' | 'settings' | '') => {
    if (which) week.open = false; // another panel takes its place
    if (which !== 'settings') toggleSettings(false);
    if (which !== 'notices') toggleNotices(false);
    if (which !== 'filters') toggleFilters(false);
    if (which !== 'profile') toggleProfile(false);
  };
  /** What I do often, at the top of my state: holidays, my avatar, the briefing. */
  const quick = (): ProfileAction[] => {
    // my holidays to come, the nearest first
    const mine = game?.away.filter((a) => a.me) ?? [];
    const next = mine[0];
    const list: (ProfileAction | false)[] = [
      // holidays are shared through Argus (and its team calendar): without it there is nowhere to put them
      !!state.server && {
        label: mine.length ? '휴가 관리' : '휴가 등록',
        note: next ? `${next.kind || '휴가'} ${days(next)}${next.cover ? ` · 대무자 ${next.cover}` : ''}${mine.length > 1 ? ` 외 ${mine.length - 1}건` : ''}` : undefined,
        run: () => {
          const seen = new Set<string>();
          const people = (snap?.members ?? []).filter((m) => !m.me && !seen.has(m.id) && seen.add(m.id)).map((m) => ({ id: m.id, name: m.name.trim().split(/\s+/)[0] }));
          void openVacation(backend, state.me.trim().split(/\s+/)[0] ?? '', people).catch(fail);
        },
      },
      { label: '주간 리포트', run: () => openReport(backend, () => snap), note: '센터 전체의 한 주: 들어온 요청, 처리 완료, 처리 시간, 다음 주 배포' },
      { label: '출근 브리핑', run: () => showBriefing(snap, game?.away ?? [], visit, true), note: '내 승인 대기, 요청자 답변, 오늘 배포, 새로 들어온 상자' },
      {
        label: '아바타',
        run: () => {
          const me = snap?.members.find((m) => m.me);
          openAvatarPicker(backend, me ? game?.avatars[me.id] : undefined);
        },
      },
    ];
    return list.filter((a): a is ProfileAction => !!a);
  };
  /** Everything else, behind the gear beside the app's name. */
  const settingsGroups = (): SettingsGroup[] => {
    const setNotify = (on: boolean) =>
      void backend.setNotify(on).then((next) => {
        apply(next);
        toast(on ? (next.notifyProblem ? `알림을 켰지만 보낼 수 없습니다: ${next.notifyProblem}` : '알림을 켰습니다.') : '알림을 껐습니다.');
      }, fail);
    return [
      {
        title: '화면',
        items: [
          {
            label: weatherOn() ? '날씨 끄기' : '날씨 켜기',
            run: () => {
              setWeatherOn(!weatherOn());
              sky();
            },
            note: fresh()
              ? `지금 창밖: ${WEATHER_NAME[outside()]} · ${real.place} 실제 날씨 ${Math.round(real.temp)}°C (30분마다 갱신)`
              : `지금 창밖: ${WEATHER_NAME[outside()]} · 실제 날씨를 못 읽어 계절 날씨로 보여 줍니다`,
          },
          { label: scene.hours ? '시간대 조명 끄기' : '시간대 조명 켜기', run: () => setHours(!scene.hours), note: '저녁과 밤에 센터 조명이 어두워집니다' },
          { label: '단축키 설정', run: () => openKeySettings(), note: `송장 쓰기 ${keyLabel('write') || '없음'} · 상자 찾기 ${keyLabel('search') || '없음'} · Esc 창 닫기` },
          openTickets() > 1 && { label: `티켓 창 모두 닫기 (${openTickets()})`, run: () => closeTickets(tickets) },
        ],
      },
      {
        title: 'AI 사무실',
        items: [
          { label: roofOn ? 'AI 사무실 끄기' : 'AI 사무실 켜기', run: () => void setRoof(!roofOn), note: roofOn && roofProblem ? `멀티 에이전트를 열지 못했습니다: ${roofProblem}` : '이 PC의 Claude와 1:1 대화(책상), 멀티 에이전트 프로젝트(회의실)를 AI 사무실 층에서 합니다. 승인과 질문은 알림판, 팀·설정·MCP·스킬·지침은 조직도, 설비실, 통신 랙, 자료실, 규정 바인더에서 관리합니다. 맨 위 옥상은 쉬는 곳입니다. 나만 보입니다.' },
        ],
      },
      {
        title: '알림',
        items: [{ label: state.notify ? 'OS 알림 끄기' : 'OS 알림 켜기', run: () => setNotify(!state.notify), note: state.notify && state.notifyProblem ? `알림을 보낼 수 없습니다: ${state.notifyProblem}` : '새 상자, 내 상자의 이동, 승인 요청, 요청자 답변' }],
      },
      state.server
        ? {
            title: 'Argus',
            items: [
              { label: 'Argus에서 설정 다시 받기', run: () => void backend.reloadConfig().then(apply, fail), note: state.configVersion ? `지금 설정 ${state.configVersion}` : undefined },
              state.serverNeeds === 'login' && { label: 'Argus에 다시 로그인', run: () => argusLogin() },
              { label: 'Argus 연결 끊기', run: () => void backend.forgetServer().then(apply, fail) },
            ],
          }
        : {
            title: '설정 파일 · Argus',
            items: [
              { label: '설정 파일 다시 읽기', run: () => void backend.reloadConfig().then(apply, fail), note: state.configPath ? `${state.configPath}${state.configVersion ? ` · ${state.configVersion}` : ''}` : undefined },
              {
                label: '다른 설정 파일 고르기',
                run: () =>
                  void backend.chooseConfigFile().then((path) => void (path && backend.useConfigFile(path).then((next) => (apply(next), void toast(`설정 ${next.configName || ''}을(를) 읽었습니다.`)), fail)), fail),
              },
              { label: 'Argus 연결하기', run: () => void connectArgus(), note: '연결하면 설정과 Jira 연결을 Argus에서 받고, 휴가 · 팀 캘린더 · 위치 공유 · Argus 알림이 나타납니다.' },
            ],
          },
      {
        title: '도움말',
        items: [
          { label: '둘러보기 다시 보기', run: () => tour(true) },
          { label: '진단 정보', run: () => void openDiagnostics(() => backend.diagnostics()) },
          { label: '업데이트 확인', run: () => void checkForUpdates(true) },
          { label: '로그아웃', run: () => void backend.logout().then(apply, fail), danger: true },
        ],
      },
    ];
  };
  /** Opens a window for every ticket that goes to production today. */
  const drawWeek = () =>
    renderWeek(document.getElementById('week')!, snap, week, {
      close: () => toggleWeek(false),
      redraw: () => drawWeek(),
      report: () => openReport(backend, () => snap),
      open: (box) => {
        if (!snap) return;
        const i = snap.spaces.findIndex((sp) => sp.id === box.space);
        if (i >= 0 && i !== space) {
          space = i;
          scene.setSpace(i);
        }
        openTicket(box, snap, backend, tickets);
        hud();
      },
    });
  function toggleWeek(on = !week.open) {
    week.open = on;
    if (on) {
      week.offset = 0;
      only('');
      gameOpen = false;
    }
    hud();
  }
  const openDeploys = (mine: boolean) => {
    if (!snap) return;
    const list = deploysToday(snap, mine);
    const what = mine ? '내 오늘 배포' : '팀 전체 오늘 배포';
    list.slice(0, 6).forEach((d) => openTicket(d.box, snap!, backend, tickets));
    const same = list.filter((d) => sameDayClashes(snap, d.box).length).length;
    const opened = list.length > 6 ? `${what} ${list.length}건 중 6건을 열었습니다. 창은 6개까지 열립니다.` : `${what} ${list.length}건을 열었습니다.`;
    toast(same ? `${opened} 같은 DB에 배포하는 건이 ${same}건 있습니다.` : opened, same ? 'error' : undefined);
  };

  /** Moves the day's quests along; a quest done, or the whole day, is celebrated. */
  const quests = () => {
    const meId = snap?.members.find((m) => m.me)?.id || state.meId;
    const won = updateQuests(snap, game, meId);
    if (won.day) {
      toast(`오늘의 퀘스트를 모두 끝냈습니다! 연속 ${won.day}일`);
      scene.celebrate();
    } else if (won.quest) toast(`퀘스트 완료: ${won.quest}`);
    hud();
  };

  // Where I stand, for the teammates: told to the backend when it changes (it gathers and sends on).
  let told = '';
  let presence: Presence = { on: false, members: [] };
  const tellPresence = () => {
    if (!snap) return;
    if (space === ROOF || space === OFFICE) return; // my own Claude floors: the team sees where I was
    const sp = space < 0 ? 'lodge' : snap.spaces[space]?.id;
    if (!sp) return;
    const zone = space < 0 ? '' : scene.myZone();
    const box = selected && selected.space === sp ? selected.key : '';
    const now = `${sp}|${zone}|${box}`;
    if (now === told) return;
    told = now;
    backend.setPresence(sp, zone, box);
  };
  const hud = () => {
    // after this draw, when the flag on the rail is where it will be
    requestAnimationFrame(() =>
      renderQuests(document.getElementById('quests')!, document.querySelector('#rail-right .quest-btn'), () => {
        toggleQuests(false);
        hud();
      }),
    );
    renderNotices(snap, visit, () => hud(), (url) => backend.openUrl(url));
    drawWeek();
    requestAnimationFrame(tellPresence); // after the room is drawn: my avatar's room is known
    const shown = view();
    renderFilters(snap, space, filter, shown?.boxes.length ?? 0, snap?.boxes.length ?? 0, setFilter, () => hud());
    renderProfile(
      state,
      snap,
      game,
      quick(),
      visit,
      () => {
        only('');
        gameOpen = true;
        hud();
      },
      () => hud(),
    );
    renderSettings(settingsGroups(), `ArgusDesk v${state.version}${state.server ? ` · Argus ${state.server.replace(/^https?:\/\//, '')}` : ''}`, () => hud());
    renderHud(state, shown, space, lastError, backend, {
      settingsOpen: settingsOpen(),
      toggleSettings: () => {
        const next = !settingsOpen();
        only(next ? 'settings' : '');
        toggleSettings(next);
        hud();
      },
      refresh: () => void backend.refresh(),
      argusLogin: () => argusLogin(),
      profileOpen: profileOpen(),
      toggleProfile: () => {
        const next = !profileOpen();
        only(next ? 'profile' : '');
        toggleProfile(next);
        hud();
      },
      spot,
      setSpot: (id) => {
        spot = id;
        scene.setSpot(id);
        hud();
      },
      filter,
      setFilter,
      filtersOpen: filtersOpen(),
      toggleFilters: () => {
        const next = !filtersOpen();
        only(next ? 'filters' : '');
        toggleFilters(next);
        hud();
      },
      search: openFinder,
      unassigned: unassigned(snap),
      deploys: { mine: deploysToday(snap, true).length, all: deploysToday(snap).length, open: (mine) => openDeploys(mine) },
      notices: {
        ...noticeCount(snap),
        open: noticesOpen(),
        toggle: () => {
          const next = !noticesOpen();
          only(next ? 'notices' : '');
          toggleNotices(next);
          hud();
        },
      },
      game,
      gameOpen,
      toggleGame: () => {
        gameOpen = !gameOpen;
        hud();
      },
      write: snap?.spaces.some((sp) => sp.create) ? write : null,
      week: { open: week.open, toggle: () => toggleWeek() },
      presence,
      quests: (() => {
        const t = questTally();
        return t
          ? {
              ...t,
              open: questsOpen(),
              toggle: () => {
                toggleQuests();
                hud();
              },
            }
          : null;
      })(),
      setSpace: (i) => {
        space = i;
        scene.setSpace(i);
        hud();
        legend();
      },
      roof: roofOn ? { waiting: roofPend.length, working: scene.roof.hives.length + scene.roof.chats.filter((c) => c.busy).length } : undefined,
    });
  };
  let legendOpen = false;
  /** Plays the tour of the centre. */
  const tour = (full = false) => {
    if (!snap || tourRunning()) return;
    only('');
    gameOpen = false;
    closeTickets(tickets);
    hud();
    const home = Math.max(0, space);
    const to = (i: number) => {
      if (i === space) return;
      space = i;
      scene.setSpace(i);
      hud();
      legend();
    };
    to(home);
    startTour({
      rect: (what) => scene.rectOf(what),
      toWritingFloor: () => {
        const i = snap?.spaces.findIndex((sp) => sp.create) ?? -1;
        if (i >= 0) to(i);
        return i >= 0;
      },
      toFirstFloor: () => to(home),
      aiOn: () => roofOn,
      toOffice: () => {
        if (!roofOn) return false;
        if (space !== OFFICE) to(OFFICE);
        return true;
      },
      closeWindows: () => closeTickets(tickets),
      celebrate: () => scene.celebrate(),
    }, () => {}, full);
  };
  // the core on every floor: the stairs go to another floor, the cargo lift up to the roof
  const goTo = (i: number) => {
    space = i;
    scene.setSpace(i);
    hud();
    legend();
  };
  scene.onCore = async (what) => {
    if (!snap) return;
    const n = snap.spaces.length;
    const name = (i: number) => (i === ROOF ? 'R 옥상' : i === OFFICE ? `${n + 1}F AI 사무실` : i < 0 ? 'B1 숙소' : `${i + 1}F ${snap!.spaces[i].name}`);
    // the building bottom up: the lodge, the floors, then (when it is on) the AI office and the roof
    // (the lodge only with Argus: the holidays it shows come from there)
    const order = [...(state.server ? [-1] : []), ...snap.spaces.map((_, i) => i), ...(roofOn ? [OFFICE, ROOF] : [])];
    const at = order.indexOf(space);
    if (what === 'lift') {
      if (!roofOn) return void toast('화물 리프트는 AI 사무실로 올라갑니다. 설정에서 AI 사무실을 켜면 티켓 창의 "AI 사무실에 맡기기"로 티켓을 1:1 대화나 프로젝트로 맡길 수 있습니다.');
      if (space === OFFICE) {
        // the lift goes anywhere from here
        const to = await chooseAction('화물 리프트', '어디로 갈까요?', order.filter((i) => i !== OFFICE).reverse().map((i) => ({ label: name(i), value: String(i) })));
        return void (to !== null && goTo(Number(to)));
      }
      goTo(OFFICE);
      if (space !== ROOF) toast('티켓은 티켓 창 위쪽의 "AI 사무실에 맡기기"로 올립니다. 결과는 리프트 옆 우편실에서 내부 메모로 내립니다.');
      return;
    }
    const options = [
      at + 1 < order.length ? { label: `위층 · ${name(order[at + 1])}`, value: String(order[at + 1]) } : null,
      at - 1 >= 0 ? { label: `아래층 · ${name(order[at - 1])}`, value: String(order[at - 1]) } : null,
    ].filter((o): o is { label: string; value: string } => !!o);
    if (options.length === 1) return goTo(Number(options[0].value));
    const to = await chooseAction('계단', `지금 ${name(space)}입니다. 어디로 갈까요?`, options);
    if (to !== null) goTo(Number(to));
  };
  const floor = (step: number) => {
    if (!snap) return;
    const order = [...snap.spaces.map((_, i) => i), ...(roofOn ? [OFFICE, ROOF] : [])];
    const next = order[Math.max(0, Math.min(order.length - 1, order.indexOf(space) + step))];
    if (next === space) return;
    space = next;
    scene.setSpace(next);
    hud();
    legend();
  };
  const panel = (which: 'notices' | 'profile', isOpen: boolean, toggle: (on: boolean) => void) => {
    only(isOpen ? '' : which);
    toggle(!isOpen);
    hud();
  };
  initKeys(
    {
      search: toggleFinder,
      write,
      refresh: () => void backend.refresh(),
      // 전체 → 내 작업 → 미배정 → 전체: one key goes round every view.
      mine: () => {
        const order = ['all', 'mine', 'unassigned'] as const;
        const scope = order[(order.indexOf(filter.scope as (typeof order)[number]) + 1) % order.length];
        setFilter({ ...filter, scope });
        toast({ all: '전체 보기', mine: '내 작업만 보기', unassigned: '미배정만 보기' }[scope], 'info', [], 'scope');
      },
      notices: () => panel('notices', noticesOpen(), toggleNotices),
      profile: () => panel('profile', profileOpen(), toggleProfile),
      floorUp: () => floor(1),
      floorDown: () => floor(-1),
      fit: () => scene.resetView(),
    },
    () => hud(),
  );
  // Esc shuts what is open, one thing at a time: a panel, the quests, the record, the legend, then the ticket window in front.
  // Dialogs and the search shut themselves; in a text box, the first Esc only leaves the box.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
    if (document.querySelector('dialog[open]') || finderOpen()) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return void t.blur();
    if (noticesOpen() || filtersOpen() || profileOpen() || settingsOpen()) {
      only('');
      hud();
    } else if (week.open) {
      toggleWeek(false);
    } else if (questsOpen()) {
      toggleQuests(false);
      hud();
    } else if (gameOpen) {
      gameOpen = false;
      hud();
    } else if (legendOpen) {
      legendOpen = false;
      legend();
    } else closeFront(tickets);
  });
  document.getElementById('legend-toggle')!.addEventListener('click', () => {
    legendOpen = !legendOpen;
    legend();
  });
  /** The legend lists the request types on the floor and the age colours. */
  const legend = () => {
    const el = document.getElementById('legend')!;
    const id = snap?.spaces[space]?.id;
    const types = new Map<string, string>();
    view()?.boxes.filter((b) => b.space === id).forEach((b) => types.set(b.type, b.tag));
    const toggle = document.getElementById('legend-toggle')!;
    toggle.hidden = !snap || types.size === 0;
    toggle.setAttribute('aria-expanded', String(legendOpen));
    el.hidden = toggle.hidden || !legendOpen; // shown only while asked for
    if (el.hidden) return;
    const css = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
    const item = (cls: string, colour: number, text: string) => {
      const span = document.createElement('span');
      span.className = 'item';
      const dot = document.createElement('i');
      dot.className = cls;
      dot.style.background = css(colour);
      span.append(dot, text);
      return span;
    };
    const row = (title: string, items: HTMLElement[]) => {
      const div = document.createElement('div');
      div.className = 'row';
      const b = document.createElement('b');
      b.textContent = title;
      div.append(b, ...items);
      return div;
    };
    const people = () => {
      const seen = new Set<string>();
      return (snap?.members ?? []).filter((m) => !seen.has(m.id) && seen.add(m.id));
    };
    const ages = ['여유', '기준 절반', '기준 초과', '3배 초과', '10배 초과'];
    el.replaceChildren(
      row('유형', [...types].sort().map(([name, tag]) => item('tag', TAGS[tag] ?? TAGS.gray, name.replace(/^\[[^\]]+\]\s*/, '')))),
      row('묵음', ages.map((t, i) => item('', AGE[i], t))),
      // the tape across a box has the colour of its holder's clothes
      row('담당', [
        ...people().map((m) => item('tape', lookOf(m.id, game?.avatars ?? {}).body, m.me ? `${m.name} (나)` : m.name)),
        item('tape none', 0xb9c0cc, '미배정'),
      ]),
    );
  };
  /** Takes new game statistics and celebrates what was just earned. */
  const score = (next: GameStats | null) => {
    if (!next) return;
    const fresh = news(game, next);
    const prev = game;
    game = next;
    // The centre grows with its level: what a level just reached brings drops into the yard.
    const forcedYear = backend.mock ? Number(new URLSearchParams(location.search).get('season-year')) : NaN;
    const year = forcedYear > 0 ? forcedYear : seasonYear(next.since);
    const level = growthLevel(next.team.level);
    const brought = prev && seasonYear(prev.since) === year ? arrived(growthLevel(prev.team.level), level, year) : [];
    scene.setGrowth(level, year, brought.map((i) => i.id));
    // my own work, just counted: the experience it earned rises from my avatar
    if (prev && next.me.xp > prev.me.xp && seasonYear(prev.since) === year) scene.gain(`+${next.me.xp - prev.me.xp} XP`);
    loading(state, !!snap, true, false);
    quests();
    setStrength(next.myFatigue);
    scene.setTeam(next.fatigue ?? {}, next.away ?? [], next.avatars ?? {});
    hud();
    // Everything won at once is said once, with one celebration.
    const won = [
      fresh.myLevel ? `레벨 업! 나 Lv.${fresh.myLevel}` : '',
      fresh.teamLevel ? `센터 레벨 업! Lv.${fresh.teamLevel}${brought.length ? ` · 새로 생김: ${brought.map((i) => i.name).join(', ')}` : ''}` : '',
      fresh.badges.length === 1 ? `배지 획득: ${fresh.badges[0].name} · ${fresh.badges[0].desc}` : fresh.badges.length ? `배지 ${fresh.badges.length}개 획득: ${fresh.badges.map((b) => b.name).join(', ')}` : '',
    ].filter(Boolean);
    if (won.length) {
      toast(won.join(' · '), 'info', fresh.badges.length ? [{ label: '배지 보기', run: () => ((gameOpen = true), hud()) }] : []);
      scene.celebrate();
    }
  };
  const fail = (e: unknown) => void toast(errText(e), 'error');
  /** The centre level the yard shows: `?growth=N` sets it in the prototype, to look at. */
  function growthLevel(level: number) {
    const forced = backend.mock ? Number(new URLSearchParams(location.search).get('growth')) : NaN;
    return forced > 0 ? forced : level;
  }

  /** Takes a new app state: shows a setup page if something is missing. */
  function argusLogin() {
    toast('브라우저에서 Argus에 로그인해 주세요.');
    void backend.connectServer(state.server).then(apply, fail);
  }

  /** Working without Argus: asks for its address and signs in there; the centre goes on as it was if that does not go through. */
  function connectArgus() {
    const dlg = h('dialog', { class: 'confirm' }) as HTMLDialogElement;
    const close = () => (dlg.close(), dlg.remove());
    const address = h('input', { id: 'argus-address', placeholder: 'argus.example.com', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }) as HTMLInputElement;
    const where = h('p', { class: 'quiet' }, '주소를 넣으면 브라우저에서 Argus 로그인 화면이 열립니다.');
    const error = h('p', { class: 'error', hidden: true });
    const go = h('button', { class: 'primary', type: 'submit' }, 'Argus로 로그인') as HTMLButtonElement;
    address.addEventListener('input', () => {
      const v = address.value.trim();
      where.textContent = v ? `${(/^https?:\/\//i.test(v) ? v : `https://${v}`).replace(/\/+$/, '')} 에 로그인합니다. 주소가 맞는지 확인하세요.` : '주소를 넣으면 브라우저에서 Argus 로그인 화면이 열립니다.';
    });
    dlg.append(
      h('h3', {}, 'Argus 연결하기'),
      h('p', {}, '연결하면 설정과 Jira 연결을 Argus에서 받습니다. 휴가 · 팀 캘린더 · 위치 공유 · Argus 알림이 나타납니다.'),
      h(
        'form',
        {
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (!address.value.trim()) return;
            go.disabled = true;
            error.hidden = true;
            toast('브라우저에서 Argus에 로그인해 주세요.');
            backend.connectServer(address.value.trim()).then(
              (next) => (close(), apply(next), toast('Argus에 연결했습니다.')),
              (err) => {
                go.disabled = false;
                error.textContent = `${errText(err)} · 설정 파일로 계속 씁니다.`;
                error.hidden = false;
                void backend.state().then(apply);
              },
            );
          },
        },
        h('label', { for: 'argus-address' }, 'Argus 주소'),
        address,
        where,
        error,
        h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => (void backend.cancelServerLogin(), close()) }, '닫기'), go),
      ),
    );
    dlg.addEventListener('cancel', (e) => (e.preventDefault(), void backend.cancelServerLogin(), close()));
    document.body.append(dlg);
    dlg.showModal();
    address.focus();
  }

  function apply(next: AppState) {
    // A sign-in that ran out while the centre is open: offered at once, once.
    const lapsed = next.server && next.serverNeeds === 'login' && state.serverNeeds !== 'login' && state.signedIn && next.signedIn;
    const reloaded = next.configVersion !== state.configVersion && state.configLoaded;
    // A problem with the settings is told when it appears, not again with every later state.
    const problem = next.configLoaded && next.configError && next.configError !== state.configError;
    state = next;
    scene.setMe(state.meId, state.me);
    if (lapsed) toast('Argus 로그인이 끝났습니다. 다시 로그인하면 Argus 알림과 설정을 계속 받습니다.', 'error', [{ label: '로그인', run: argusLogin }]);
    if (problem) toast(state.configError, 'error');
    else if (reloaded) toast(`설정 ${state.configVersion}을 읽었습니다.`);
    const blocked = renderSetup(state, backend, apply);
    loading(state, !!snap, !!game, blocked);
    if (blocked) {
      snap = null;
      closeTickets();
      legend();
    }
    hud();
  }

  // when my boxes were finished, for combos: three or more within ten minutes
  let finishedAt: number[] = [];
  backend.onBoard((ev) => {
    const before = snap;
    const doneZone = (space: string, zone: string | undefined) => ev.snapshot.spaces.find((sp) => sp.id === space)?.zones.find((z) => z.id === zone)?.kind === 'done';
    const mineDone = ev.changes.filter((c) => {
      const was = before?.boxes.find((b) => b.key === c.key);
      return c.kind === 'moved' && !!was?.mine && doneZone(was.space, c.toZone);
    }).length;
    if (mineDone) {
      const now = Date.now();
      finishedAt = [...finishedAt.filter((t) => now - t < 10 * 60_000), ...Array<number>(mineDone).fill(now)];
      if (finishedAt.length >= 3) setTimeout(() => scene.combo(finishedAt.length), 900);
    }
    snap = ev.snapshot;
    lastError = '';
    // dust monsters, from the whole centre; one swept away goes up in a puff
    const { dust, gone } = readDust(ev.snapshot);
    gone.forEach((d) => scene.sweep(d.key));
    if (gone.length) toast(`먼지 괴물을 물리쳤습니다! (${gone.map((d) => d.name).join(', ')})`);
    scene.setDust(dust);
    draw(ev.changes);
    syncTickets(ev.snapshot, backend);
    addNotes(ev.notes, ev.snapshot.fetchedAt);
    loading(state, true, !!game, false);
    quests();
    // the first view of a day with deployments: the morning card, which leads with them
    // (counted as shown when a briefing is already up: it has them too)
    if (tourSeen() && !tourRunning() && deployPopupDue(ev.snapshot) && !document.querySelector('dialog.brief[open]')) showBriefing(ev.snapshot, game?.away ?? [], visit, true);
    const arrived = awaited && ev.snapshot.boxes.find((b) => b.key === awaited);
    if (arrived) {
      awaited = '';
      visit(arrived);
    }
    hud();
    legend();
  });
  backend.onGame(score);
  backend.onServer(apply);
  // What Argus answered while this screen was starting was told before anyone
  // listened: ask once more now, and once the first sync has had time to end.
  const recheck = () => void backend.state().then((next) => (next.configVersion !== state.configVersion || next.serverNeeds !== state.serverNeeds || next.signedIn !== state.signedIn) && apply(next), () => {});
  recheck();
  window.setTimeout(recheck, 5000);
  const fed = (f: Parameters<typeof setServerFeed>[0]) => {
    setServerFeed(f);
    // the server room's lamps show how Argus says it is doing
    if (scene.system !== (f?.system ?? '')) {
      scene.system = f?.system ?? '';
      draw([]);
    }
    hud();
  };
  backend.onFeed(fed);
  // From the tray menu: the notices, or the briefing.
  /** Who else has each ticket open, by name: for the ticket windows. */
  const watching = () => {
    const meId = snap?.members.find((m) => m.me)?.id || state.meId;
    const names = new Map((snap?.members ?? []).map((m) => [m.id, m.name.trim().split(/\s+/)[0]]));
    const by = new Map<string, string[]>();
    if (presence.on)
      for (const m of presence.members) {
        if (!m.box || m.id === meId || !names.has(m.id)) continue;
        by.set(m.box, [...(by.get(m.box) ?? []), names.get(m.id)!]);
      }
    setViewers(by);
  };
  const takePresence = (p: Presence) => {
    presence = p;
    scene.setPresence(p);
    watching();
    hud();
  };
  backend.onPresence(takePresence);
  void backend.teamPresence().then(takePresence, () => {});
  backend.onTray((what) => {
    if (what === 'notices') {
      only('notices');
      toggleNotices(true);
      hud();
    } else if (what === 'brief') showBriefing(snap, game?.away ?? [], visit, true);
    else if (what === 'deploys:mine' || what === 'deploys:all') openDeploys(what === 'deploys:mine');
  });
  void backend.serverFeed().then(fed, () => {});
  backend.onError((err) => {
    lastError = err.message;
    if (err.auth) void backend.state().then(apply);
    else hud();
  });

  initFinder(
    () => snap,
    (box) => {
      // a ticket Jira found that is not on the floor (finished, older): only its window
      if (snap && !snap.boxes.some((b) => b.key === box.key)) openTicket(box, snap, backend, tickets);
      else visit(box);
    },
    (query) => backend.findTickets(query),
  );
  apply(state);
  const first = await backend.snapshot();
  if (first) {
    snap = first;
    draw([]);
    hud();
    legend();
    loading(state, true, !!game, false);
  }
  // The first time the centre opens on this computer, a guide shows the way round.
  const greet = () => !tourSeen() && !tourRunning() && snap && !document.querySelector('#setup:not([hidden])') && window.setTimeout(tour, 900);
  if (first) greet();
  else {
    const wait = window.setInterval(() => snap && (window.clearInterval(wait), greet()), 1000);
  }
  score(await backend.gameStats().catch(() => null));
  window.addEventListener('argusdesk:update', () => hud());
  initUpdates(backend);
  // Back after a long absence: what happened meanwhile, once the centre is in view.
  watchPresence(() => {
    const ready = () => snap && tourSeen() && !tourRunning() && !document.querySelector('#setup:not([hidden])');
    const show = () => showBriefing(snap, game?.away ?? [], visit);
    if (ready()) return show();
    const wait = window.setInterval(() => ready() && (window.clearInterval(wait), show()), 1000);
  });
}

boot().catch((e) => {
  document.body.textContent = `시작하지 못했습니다: ${errText(e)}`;
});
