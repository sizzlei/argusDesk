// One door to the Go backend. Bound methods are called by name
// ("github.com/sizzlei/argusDesk/internal/desk.App.<Method>"), so nothing depends on generated bindings.
//
// In mock mode (npm run dev:mock) the same interface is served by mock.ts
// with made-up data, so the screen runs in a plain browser.

import type { ChatSpec, Guide, Item, MCPServer, PendingReq, ProjectSpec, SkillDetail, SkillInfo, SkillVersion, RoofSettings, RoofStatus, RoofTemplate, ToolGroup } from './roofmodel';
import type { Routine } from './roofchat';
import type { AppState, BoardError, BoardEvent, Box, LinkKind, TicketLink, CreateForm, EditForm, GameStats, WizardFloor, WizardProject, WizardSpec, Presence, Release, WeatherNow, ServerFeed, Snapshot, TicketActions, TicketDetail, UpdateInfo, Vacations, WeekFacts } from './types';

export interface Backend {
  mock: boolean;
  state(): Promise<AppState>;
  reloadConfig(): Promise<AppState>;
  logout(): Promise<AppState>;
  connectServer(address: string): Promise<AppState>; // resolves when the browser sign-in is over
  cancelServerLogin(): Promise<void>;
  syncServer(): Promise<AppState>;
  forgetServer(): Promise<AppState>;
  /** Without Argus: the settings file to work from, read and kept. */
  useConfigFile(path: string): Promise<AppState>;
  /** Without Argus: sign in to Jira with an API token typed in (site '' = the settings' site). */
  signInJira(site: string, email: string, token: string): Promise<AppState>;
  /** Leaves the settings file: the first page asks again how to start. */
  forgetConfigFile(): Promise<AppState>;
  /** Asks for a settings file (YAML); '' when nothing was picked. */
  chooseConfigFile(): Promise<string>;
  /** Asks where to save a settings file; '' when cancelled. */
  chooseSaveConfig(): Promise<string>;
  /** The settings wizard: sign in to Jira before there are settings, read projects, write and save the file. */
  wizardConnect(site: string, email: string, token: string): Promise<AppState>;
  wizardProjects(): Promise<WizardProject[]>;
  wizardFloor(key: string): Promise<WizardFloor>;
  wizardBuild(spec: WizardSpec): Promise<string>;
  wizardSave(path: string, text: string): Promise<AppState>;
  onServer(cb: (state: AppState) => void): void;
  serverFeed(): Promise<ServerFeed | null>;
  onFeed(cb: (feed: ServerFeed) => void): void;
  /** Where my avatar stands now: the floor ("lodge" below ground), the room, the ticket in front. Sent on within seconds. */
  setPresence(space: string, zone: string, box: string): void;
  teamPresence(): Promise<Presence>;
  onPresence(cb: (p: Presence) => void): void;
  /** The real weather outside (read every half hour). */
  weather(): Promise<WeatherNow>;
  onWeather(cb: (w: WeatherNow) => void): void;
  /** How far a reading of Jira is, from 0 to 1 (the first one, at start, takes a while). */
  onLoad(cb: (f: number) => void): void;
  /** The tray menu asks to open something: "notices" or "brief". */
  onTray(cb: (what: string) => void): void;
  setNotify(on: boolean): Promise<AppState>;
  snapshot(): Promise<Snapshot | null>;
  refresh(): Promise<void>;
  ticketDetail(key: string): Promise<TicketDetail>;
  // working on a ticket: each of these changes Jira
  ticketActions(key: string): Promise<TicketActions>;
  moveTicket(key: string, transitionId: string): Promise<void>;
  /** Changes one schedule field of a ticket (see TicketActions.fields). */
  setTicketField(key: string, id: string, kind: string, value: string, chosen: string[]): Promise<void>;
  /** account: an account id, "me", or "" to leave the ticket unassigned */
  assignTicket(key: string, account: string): Promise<void>;
  answerApproval(key: string, approvalId: string, approve: boolean): Promise<void>;
  /** mode: internal / public for a service desk request, plain elsewhere */
  createForm(space: string, type: string): Promise<CreateForm>;
  createTicket(space: string, type: string, values: Record<string, string | string[]>, assignee: string): Promise<string>;
  /** The form a ticket of mine is changed in. */
  ticketEditForm(key: string): Promise<EditForm>;
  /** Writes what changed in that form (an empty value clears the field). */
  updateTicket(key: string, values: Record<string, string | string[]>): Promise<void>;
  addComment(key: string, text: string, mode: 'internal' | 'public' | 'plain', mentioned: { id: string; name: string }[]): Promise<void>;
  /** Changes one of my comments (its whole text, as the comment box writes it). */
  editComment(key: string, id: string, text: string, mentioned: { id: string; name: string }[]): Promise<void>;
  /** Takes one of my comments away for good. */
  deleteComment(key: string, id: string): Promise<void>;
  /** Tickets of the configured projects in Jira, finished ones too, by key or words (newest change first, 30 at most). */
  findTickets(query: string): Promise<Box[]>;
  /** The kinds of link the Jira site has, worded from both ends. */
  linkKinds(): Promise<LinkKind[]>;
  /** Tickets of any project, by key or title, to link a ticket to (Jira's picker). */
  pickTickets(key: string, query: string): Promise<{ key: string; summary: string }[]>;
  /** Links ticket key to other; outward: key reads the kind's outward wording ("blocks"). Returns key's links now (null if not read). */
  linkTicket(key: string, typeId: string, outward: boolean, other: string): Promise<TicketLink[] | null>;
  /** Takes one of key's links away. Returns key's links now (null if not read). */
  unlinkTicket(key: string, linkId: string): Promise<TicketLink[] | null>;
  /** People in Jira whose name holds the text, for the person fields of a waybill. */
  findPeople(query: string): Promise<{ id: string; name: string }[]>;
  /** The team, myself aside: those registered on Argus (without it, those with a ticket in the centre). */
  teamPeople(): Promise<{ id: string; name: string }[]>;
  /** The people a ticket can be given to (its project's agents), by a part of their name; '' lists the first. */
  findAssignable(key: string, query: string): Promise<{ id: string; name: string }[]>;
  /** Where the app stands and what it did lately, as text. */
  diagnostics(): Promise<string>;
  // the roof garden's multi-agent projects (opened only when the roof is on)
  roofOpen(): Promise<RoofStatus>;
  roofClose(): Promise<void>;
  roofHistory(limit: number): Promise<Item[]>;
  onRoofItem(cb: (it: Item) => void): void;
  roofPending(): Promise<PendingReq[]>;
  roofTemplates(): Promise<RoofTemplate[]>;
  roofSaveTemplate(t: RoofTemplate): Promise<RoofTemplate>;
  roofDeleteTemplate(id: string): Promise<void>;
  roofToolGroups(): Promise<ToolGroup[]>;
  roofSettings(): Promise<RoofSettings>;
  roofSaveSettings(s: RoofSettings): Promise<RoofSettings>;
  /** claude --version of bin ("" = the saved path). */
  roofClaudeVersion(bin: string): Promise<string>;
  // 1:1 chats: dir "" = the chat's own empty folder
  roofChatOpen(spec: ChatSpec): Promise<string>;
  /** null turns the daily message off. */
  roofChatSetRoutine(id: string, r: Routine | null): Promise<void>;
  /** Sends the daily message now (it counts as today's). */
  roofChatRunRoutine(id: string): Promise<void>;
  /** Opens the folder a chat's routine saves its Markdown files in. */
  roofChatOpenSaved(id: string): Promise<void>;
  roofChatSend(id: string, text: string): Promise<void>;
  roofChatStop(id: string): Promise<void>;
  roofChatEnd(id: string): Promise<void>;
  // MCP servers (the antenna); secrets: new values by name, "" keeps the saved one
  roofMCPServers(): Promise<MCPServer[]>;
  roofSaveMCPServer(s: MCPServer, secrets: Record<string, string>): Promise<MCPServer>;
  roofDeleteMCPServer(id: string): Promise<void>;
  roofTestMCPServer(id: string): Promise<MCPServer>;
  /** Opens the browser sign-in of an OAuth server and waits (up to 5 minutes). */
  roofLoginMCPServer(id: string): Promise<MCPServer>;
  // my Claude Code skills (the seed cabinet)
  roofSkills(): Promise<SkillInfo[]>;
  roofSkillsDir(): Promise<string>;
  roofSkill(name: string): Promise<SkillDetail>;
  roofSaveSkill(name: string, content: string): Promise<SkillDetail>;
  roofNewSkill(name: string, description: string): Promise<SkillDetail>;
  /** Fails with a message starting "exists:" when replace is false and one of that name is there. */
  roofImportSkill(path: string, replace: boolean): Promise<SkillDetail>;
  roofRemoveSkill(name: string): Promise<void>;
  /** Earlier SKILL.md versions, newest first, and one of them. */
  roofSkillVersions(name: string): Promise<SkillVersion[]>;
  roofSkillVersion(name: string, id: string): Promise<string>;
  roofRevealSkill(name: string): Promise<void>;
  /** Asks for a skill to bring in: a folder or a .skill/.zip file ("" = none). */
  chooseSkillSource(): Promise<string>;
  /** Starts (or queues) a project; with a ticket it came up the cargo lift. */
  roofStartProject(p: ProjectSpec): Promise<string>;
  roofGuides(): Promise<Guide[]>;
  /** id '' adds one. */
  roofSaveGuide(g: Guide): Promise<Guide>;
  roofDeleteGuide(id: string): Promise<void>;
  /** Says a ticket project's result went onto the ticket as an internal note. */
  roofMarkHandoff(run: string, ticket: string): Promise<void>;
  roofStop(run: string): Promise<void>;
  /** always: that role may use that tool for the rest of the project or chat (not the shell). */
  roofDecide(gate: string, approve: boolean, note: string, always: boolean): Promise<void>;
  roofAnswer(ask: string, text: string): Promise<void>;
  roofSend(run: string, to: string, text: string): Promise<string>;
  /** Asks for a folder on this computer ("" = none chosen). */
  chooseFolder(title: string): Promise<string>;
  attachFile(key: string, name: string, base64: string): Promise<void>;
  /** Saves an attached file in the Downloads folder; resolves to where it is. */
  saveAttachment(id: string): Promise<string>;
  revealFile(path: string): Promise<void>;
  openUrl(url: string): void;
  /** Puts text on the system clipboard; absent where the web view's own is used. */
  copy?(text: string): Promise<unknown>;
  onBoard(cb: (ev: BoardEvent) => void): void;
  onError(cb: (err: BoardError) => void): void;
  // the season's experience, levels and badges
  gameStats(): Promise<GameStats | null>;
  onGame(cb: (stats: GameStats) => void): void;
  // the user's own holiday; empty days cancel it
  /** The requests created and finished in [from, to), for the weekly report. */
  weekFacts(from: string, to: string): Promise<WeekFacts>;
  myVacations(): Promise<Vacations>;
  /** id '' adds one; otherwise that one is changed. */
  saveVacation(id: string, from: string, to: string, kind: string, coverId: string): Promise<Vacations>;
  deleteVacation(id: string): Promise<Vacations>;
  /** Chooses the look of the user's own avatar (an index into LOOKS). */
  setAvatar(look: number): Promise<void>;
  // updates
  checkUpdate(): Promise<UpdateInfo>;
  lastUpdateCheck(): Promise<number>;
  releaseNotes(tag: string): Promise<Release>;
  notesToShow(): Promise<string>;
  installUpdate(tag: string): Promise<void>;
  restartApp(): Promise<void>;
  onUpdateProgress(cb: (done: number, total: number) => void): void;
}

/**
 * The Go service the screen calls. Wails names a method by the package path
 * of its type, its type and itself (internal/desk, App).
 */
const SERVICE = 'github.com/sizzlei/argusDesk/internal/desk.App';

async function real(): Promise<Backend> {
  const { Call, Events, Browser, Clipboard, Dialogs } = await import('@wailsio/runtime');
  const call = <T>(method: string, ...args: unknown[]) => Call.ByName(`${SERVICE}.${method}`, ...args) as Promise<T>;
  return {
    mock: false,
    state: () => call('State'),
    reloadConfig: () => call('ReloadConfig'),
    logout: () => call('Logout'),
    connectServer: (address) => call('ConnectServer', address),
    cancelServerLogin: () => call('CancelServerLogin'),
    syncServer: () => call('SyncServer'),
    forgetServer: () => call('ForgetServer'),
    useConfigFile: (path) => call('UseConfigFile', path),
    signInJira: (site, email, token) => call('SignInJira', site, email, token),
    forgetConfigFile: () => call('ForgetConfigFile'),
    chooseSaveConfig: async () => (await Dialogs.SaveFile({ Title: '설정 파일 저장', Filename: 'argusdesk-settings.yaml', CanCreateDirectories: true, Filters: [{ DisplayName: '설정 (YAML)', Pattern: '*.yaml;*.yml' }] })) ?? '',
    wizardConnect: (site, email, token) => call('WizardConnect', site, email, token),
    wizardProjects: () => call('WizardProjects'),
    wizardFloor: (key) => call('WizardFloor', key),
    wizardBuild: (spec) => call('WizardBuild', spec),
    wizardSave: (path, text) => call('WizardSave', path, text),
    chooseConfigFile: async () => {
      const r = await Dialogs.OpenFile({ Title: '설정 파일 고르기', CanChooseFiles: true, CanChooseDirectories: false, Filters: [{ DisplayName: '설정 (YAML)', Pattern: '*.yaml;*.yml' }] });
      return (Array.isArray(r) ? r[0] : r) ?? '';
    },
    onServer: (cb) => void Events.On('server:state', (ev: { data: AppState }) => cb(ev.data)),
    serverFeed: () => call('ServerFeed'),
    onFeed: (cb) => void Events.On('server:feed', (ev: { data: ServerFeed }) => cb(ev.data)),
    onTray: (cb) => void Events.On('tray:open', (ev: { data: string }) => cb(ev.data)),
    setPresence: (space, zone, box) => void call('SetPresence', space, zone, box).catch(() => {}),
    teamPresence: () => call('TeamPresence'),
    weather: () => call('Weather'),
    onWeather: (cb) => void Events.On('weather:now', (ev: { data: WeatherNow }) => cb(ev.data)),
    onLoad: (cb) => void Events.On('board:progress', (ev: { data: number }) => cb(ev.data)),
    onPresence: (cb) => void Events.On('server:presence', (ev: { data: Presence }) => cb(ev.data)),
    setNotify: (on) => call('SetNotify', on),
    snapshot: () => call('Snapshot'),
    refresh: () => call('Refresh'),
    ticketDetail: (key) => call('TicketDetail', key),
    ticketActions: (key) => call('TicketActions', key),
    moveTicket: (key, id) => call('MoveTicket', key, id),
    setTicketField: (key, id, kind, value, chosen) => call('SetTicketField', key, id, kind, value, chosen),
    assignTicket: (key, account) => call('AssignTicket', key, account),
    answerApproval: (key, id, approve) => call('AnswerApproval', key, id, approve),
    createForm: (space, type) => call('CreateForm', space, type),
    createTicket: (space, type, values, assignee) => call('CreateTicket', space, type, values, assignee),
    ticketEditForm: (key) => call('TicketEditForm', key),
    updateTicket: (key, values) => call('UpdateTicket', key, values),
    addComment: (key, text, mode, mentioned) => call('AddComment', key, text, mode, mentioned),
    editComment: (key, id, text, mentioned) => call('EditComment', key, id, text, mentioned),
    deleteComment: (key, id) => call('DeleteComment', key, id),
    findTickets: (query) => call('FindTickets', query),
    linkKinds: () => call('LinkKinds'),
    pickTickets: (key, query) => call('PickTickets', key, query),
    linkTicket: (key, typeId, outward, other) => call('LinkTicket', key, typeId, outward, other),
    unlinkTicket: (key, linkId) => call('UnlinkTicket', key, linkId),
    findPeople: (query) => call('FindPeople', query),
    teamPeople: () => call('TeamPeople'),
    findAssignable: (key, query) => call('FindAssignable', key, query),
    diagnostics: () => call('Diagnostics'),
    roofOpen: () => call('RoofOpen'),
    roofClose: () => call('RoofClose'),
    roofHistory: (limit) => call<Item[] | null>('RoofHistory', limit).then((r) => r ?? []),
    onRoofItem: (cb) => void Events.On('roof:item', (ev: { data: Item }) => cb(ev.data)),
    roofPending: () => call<PendingReq[] | null>('RoofPending').then((r) => r ?? []),
    roofTemplates: () => call<RoofTemplate[] | null>('RoofTemplates').then((r) => r ?? []),
    roofSettings: () => call('RoofSettings'),
    roofSaveSettings: (st) => call('RoofSaveSettings', st),
    roofClaudeVersion: (bin) => call('RoofClaudeVersion', bin),
    roofChatOpen: (spec) => call('RoofChatOpen', spec),
    roofChatSetRoutine: (id, r) => call('RoofChatSetRoutine', id, r),
    roofChatRunRoutine: (id) => call('RoofChatRunRoutine', id),
    roofChatOpenSaved: (id) => call('RoofChatOpenSaved', id),
    roofChatSend: (id, text) => call('RoofChatSend', id, text),
    roofChatStop: (id) => call('RoofChatStop', id),
    roofChatEnd: (id) => call('RoofChatEnd', id),
    roofMCPServers: () => call<MCPServer[] | null>('RoofMCPServers').then((r) => r ?? []),
    roofSaveMCPServer: (srv, secrets) => call('RoofSaveMCPServer', srv, secrets),
    roofDeleteMCPServer: (id) => call('RoofDeleteMCPServer', id),
    roofTestMCPServer: (id) => call('RoofTestMCPServer', id),
    roofLoginMCPServer: (id) => call('RoofLoginMCPServer', id),
    roofSkills: () => call<SkillInfo[] | null>('RoofSkills').then((r) => r ?? []),
    roofSkillsDir: () => call('RoofSkillsDir'),
    roofSkill: (name) => call('RoofSkill', name),
    roofSaveSkill: (name, content) => call('RoofSaveSkill', name, content),
    roofNewSkill: (name, description) => call('RoofNewSkill', name, description),
    roofImportSkill: (path, replace) => call('RoofImportSkill', path, replace),
    roofRemoveSkill: (name) => call('RoofRemoveSkill', name),
    roofSkillVersions: (name) => call<SkillVersion[] | null>('RoofSkillVersions', name).then((r) => r ?? []),
    roofSkillVersion: (name, id) => call('RoofSkillVersion', name, id),
    roofRevealSkill: (name) => call('RoofRevealSkill', name),
    chooseSkillSource: async () => {
      const r = await Dialogs.OpenFile({ Title: '가져올 스킬 (폴더 또는 .skill · .zip)', CanChooseDirectories: true, CanChooseFiles: true, Filters: [{ DisplayName: '스킬', Pattern: '*.skill;*.zip' }] });
      return (Array.isArray(r) ? r[0] : r) ?? '';
    },
    roofSaveTemplate: (t) => call('RoofSaveTemplate', t),
    roofDeleteTemplate: (id) => call('RoofDeleteTemplate', id),
    roofToolGroups: () => call<ToolGroup[] | null>('RoofToolGroups').then((r) => r ?? []),
    roofStartProject: (p) => call('RoofStartProject', p),
    roofGuides: () => call<Guide[] | null>('RoofGuides').then((r) => r ?? []),
    roofSaveGuide: (g) => call('RoofSaveGuide', g),
    roofDeleteGuide: (id) => call('RoofDeleteGuide', id),
    roofMarkHandoff: (run, ticket) => call('RoofMarkHandoff', run, ticket),
    roofStop: (run) => call('RoofStop', run),
    roofDecide: (gate, approve, note, always) => call('RoofDecide', gate, approve, note, always),
    roofAnswer: (ask, text) => call('RoofAnswer', ask, text),
    roofSend: (run, to, text) => call('RoofSend', run, to, text),
    chooseFolder: async (title) => {
      const r = await Dialogs.OpenFile({ Title: title, CanChooseDirectories: true, CanChooseFiles: false, CanCreateDirectories: true });
      return (Array.isArray(r) ? r[0] : r) ?? '';
    },
    attachFile: (key, name, base64) => call('AttachFile', key, name, base64),
    saveAttachment: (id) => call('SaveAttachment', id),
    revealFile: (path) => call('RevealFile', path),
    // Only web pages are handed to the system: never a file or another app's link.
    // https only, except a server on this computer (development)
    copy: (text) => Clipboard.SetText(text),
    openUrl: (url) => void (/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url) && Browser.OpenURL(url)),
    onBoard: (cb) => void Events.On('board:snapshot', (ev: { data: BoardEvent }) => cb(ev.data)),
    onError: (cb) => void Events.On('board:error', (ev: { data: BoardError }) => cb(ev.data)),
    gameStats: () => call('GameStats'),
    weekFacts: (from, to) => call('WeekFacts', from, to),
    myVacations: () => call('MyVacations'),
    saveVacation: (id, from, to, kind, coverId) => call('SaveVacation', id, from, to, kind, coverId),
    deleteVacation: (id) => call('DeleteVacation', id),
    setAvatar: (look) => call('SetAvatar', look),
    onGame: (cb) => void Events.On('game:stats', (ev: { data: GameStats }) => cb(ev.data)),
    checkUpdate: () => call('CheckUpdate'),
    lastUpdateCheck: () => call('LastUpdateCheck'),
    releaseNotes: (tag) => call('ReleaseNotes', tag),
    notesToShow: () => call('NotesToShow'),
    installUpdate: (tag) => call('InstallUpdate', tag),
    restartApp: () => call('RestartApp'),
    onUpdateProgress: (cb) =>
      void Events.On('update:progress', (ev: { data: [number, number] }) => cb(ev.data[0], ev.data[1])),
  };
}

export async function connect(): Promise<Backend> {
  if (__MOCK__) return (await import('./mock')).mockBackend();
  return real();
}
