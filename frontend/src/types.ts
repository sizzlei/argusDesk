// Shapes sent by the Go backend (internal/model and app.go).

export interface PathStep {
  statusId: string;
  name: string;
  state: 'done' | 'current' | 'next';
}

export interface Box {
  key: string;
  summary: string;
  type: string;
  statusId: string;
  status: string;
  priority: string;
  assigneeId: string;
  assignee: string;
  reporter: string;
  reporterId?: string; // who made it: a ticket of mine can be changed from its window
  created: string;
  updated: string;
  url: string;
  space: string;
  zone: string;
  tag: string;
  workflow: string;
  mine: boolean;
  myApproval?: boolean; // waiting for the signed-in user to approve
  reply?: string; // the requester wrote last, at this time: an answer is due
  urgent?: boolean; // its priority is one the settings call urgent
  deploy?: string; // when it goes to production: a date or a date-time, as Jira has it
  targets?: string[]; // the databases it works on (the settings' target_field)
  links?: TicketLink[]; // the tickets it is linked to in Jira, in any project
  blocked?: boolean; // a linked ticket that blocks it is not done yet
  enteredAt?: string;
  staleFrom?: string;
  staleRatio: number;
  stale: boolean;
  note?: string;
  path?: PathStep[];
}

export type ZoneKind = 'siding' | 'wait' | 'work' | 'desk' | 'done' | 'returned' | 'unsorted';

export interface ZoneView {
  id: string;
  name: string;
  kind: ZoneKind;
  count: number;
  staleCount: number;
  staleAfter?: string;
  approval?: boolean; // boxes here wait for an approving move
}

export interface SpaceView {
  id: string;
  name: string;
  project: string; // Jira project key
  zones: ZoneView[];
  create?: boolean; // the team writes this space's tickets itself: the app can make one
  attach?: boolean; // files can be added to its tickets
  types?: { name: string; tag: string }[]; // the kinds of ticket that can be made there
}

/** One thing the team server wants seen. */
export interface ServerNotice {
  id: number;
  category: string;
  severity: 'crit' | 'warn' | 'info' | 'good';
  title: string;
  target: string;
  url: string; // the page on the server ("" = none)
  changed: string;
  due: string;
}

/** The team server's state in brief. */
export interface ServerFeed {
  notices: ServerNotice[];
  total: number; // more than are listed when the server holds over a hundred
  system: '' | 'ok' | 'warn' | 'fail'; // "" = this user may not see it
  systemUrl: string;
  allUrl: string;
}

/** One field of the form a ticket is made with. */
export interface CreateField {
  id: string;
  name: string;
  required: boolean;
  hasDefault: boolean;
  kind: 'text' | 'long' | 'option' | 'options' | 'date' | 'datetime' | 'number' | 'user' | 'users' | 'links' | 'other';
  options?: { id: string; name: string }[];
  default?: string; // a text, option ids apart by commas, a template, or the kind of link offered first
  people?: { id: string; name: string }[]; // who a person field starts with
  forced?: boolean; // Jira wants it though the settings did not list it for the waybill
}

/** The waybill for one kind of ticket. */
/** The settings wizard (internal/desk/wizard.go). */
export interface WizardProject {
  key: string;
  name: string;
  serviceDesk: boolean;
}
export interface WizardFloor {
  key: string;
  name: string;
  statuses: { id: string; name: string; category: string; zone: string; types: string[] }[];
  types: string[];
  dates: { id: string; name: string; kind: string }[];
}
export interface WizardFloorSpec {
  key: string;
  name: string;
  create: boolean;
  statusNames: Record<string, string>;
  statusZones: Record<string, string>;
  types: string[];
  deployField: string;
  staleField: string;
  workDays: number;
  reviewHours: number;
}
export interface WizardSpec {
  name: string;
  weekStart: string;
  floors: WizardFloorSpec[];
}

/** What a ticket of mine can be changed in (desk.EditForm): each field holds what the ticket has now. */
export interface EditForm {
  key: string;
  fields: CreateField[];
  kept: string[]; // fields left to Jira: rich text the form would lose
}

export interface CreateForm {
  space: string;
  type: string;
  fields: CreateField[];
  auto: string[]; // fields the app cannot show that Jira fills in by itself
  blocked: string[]; // required fields the app cannot fill in: the ticket has to be made in Jira
  missing?: string[]; // fields the settings ask for that Jira's create screen does not have
  jiraUrl: string;
}

export interface Member {
  id: string;
  name: string;
  space: string;
  zone: string;
  count: number;
  me: boolean;
}

/** The real weather outside, read by the backend (kind "" = none yet, or it could not be read). */
export interface WeatherNow {
  kind: '' | 'clear' | 'cloudy' | 'snow' | 'rain' | 'wind' | 'leaves' | 'blossom';
  temp: number;
  place: string;
  at: string;
}

/** Where a teammate stands now, as the team server last heard it. */
export interface TeamSpot {
  id: string; // Jira account id
  space: string; // floor id ("lodge" = the basement)
  zone: string; // room id ("" = none in particular)
  box: string; // the ticket in front of them ("" = none)
  at: string;
}

/** The team's whereabouts. `on` is false when the server has no presence: people are placed by their work, as before. */
export interface Presence {
  on: boolean;
  members: TeamSpot[];
}

export interface Snapshot {
  /** The day the team's week begins (0 = Sunday … 6 = Saturday; Monday when not given). */
  weekStart?: number;
  name: string;
  configVersion: string;
  fetchedAt: string;
  spaces: SpaceView[];
  boxes: Box[];
  members: Member[];
  warnings: string[];
}

export interface Change {
  kind: 'added' | 'moved' | 'updated' | 'removed' | 'reply' | 'urgent';
  key: string;
  fromZone?: string;
  toZone?: string;
}

/** Something worth telling the user: shown in the notification centre. */
export interface Note {
  key: string; // the ticket it is about ("" for a summary)
  kind: 'urgent' | 'approval' | 'reply' | 'new' | 'arrive' | 'mine' | 'assigned' | 'summary';
  title: string;
  body: string;
}

export interface BoardEvent {
  snapshot: Snapshot;
  changes: Change[];
  notes?: Note[];
}

export interface BoardError {
  message: string;
  auth: boolean;
}

export interface AppState {
  version: string;
  configName: string;
  configVersion: string;
  configFileVersion?: string; // what the settings call themselves, when configVersion is the team server's
  configError: string;
  configLoaded: boolean;
  usingLastGood: boolean;
  site: string;
  email: string;
  signedIn: boolean;
  me: string;
  meId: string; // the signed-in Jira account
  authError: string;
  pollSeconds: number;
  notify: boolean; // the user wants notifications
  notifyProblem: string; // why the system will not show them ("" = fine)
  server: string; // team server address ("" = none: settings file and Jira token)
  serverBusy: boolean; // waiting for the browser sign-in
  serverNeeds: '' | 'login' | 'jira' | 'config' | 'forbidden' | 'disabled' | 'locked' | 'site';
  serverProblem: string; // the last thing that went wrong with the server
  /** Working without Argus, from a settings file and a Jira token: team features stay hidden. */
  local?: boolean;
  configPath?: string; // the settings file picked (local)
}

export interface Release {
  version: string;
  tag: string;
  name: string;
  notes: string;
  notesHtml: string;
  url: string;
  published: string;
  assetName: string;
  assetUrl: string;
  assetSize: number;
}

export interface UpdateInfo {
  current: string;
  available: boolean;
  supported: boolean;
  release: Release;
}

export interface TicketComment {
  id: string;
  author: string;
  authorId: string;
  created: string;
  edited: boolean; // changed after it was written
  bodyHtml: string;
  internal: boolean;
  text: string; // as the comment box writes it, to change it in the app ('' = to be changed in Jira)
  mentioned: { id: string; name: string }[];
  mine: boolean; // written by me: it can be changed and taken back
}

export interface FormAnswer {
  label: string;
  value: string;
  html?: string; // a rich text field as Jira draws it (untrusted): code only where written as code
}

/** A Jira form attached to the ticket, with its answers in form order. */
export interface TicketForm {
  name: string;
  submitted: boolean;
  answers: FormAnswer[];
}

/** Forms, description and comments of one ticket. The HTML is rendered by Jira (untrusted). */
/** A file attached to a ticket. Its url opens in the browser. */
export interface TicketFile {
  id: string;
  name: string;
  size: number;
  mime: string;
  author: string;
  created: string;
  url: string;
}

export interface TicketDetail {
  key: string;
  descriptionHtml: string;
  comments: TicketComment[];
  attachments: number;
  files?: TicketFile[];
  forms: TicketForm[];
  formsError: string;
  fields?: FormAnswer[]; // what was filled in when it was made (projects the team writes in the app)
  fieldsError?: string;
  remote?: RemoteLink[]; // links outside the site (another site's ticket, a system, a page)
}

/** One move a ticket can make from its current status. */
export interface Transition {
  id: string;
  name: string;
  toId: string;
  toName: string;
  toKind: string; // kind of the zone it leads to ("" = unknown)
  toZone: string; // the zone it leads to ("" = unknown)
  needs: string[]; // fields Jira insists on: such a move is made in Jira
}

export interface Approver {
  id: string;
  name: string;
  decision: string; // "pending" | "approved" | "declined"
}

/** A pending Jira Service Management approval. */
export interface Approval {
  id: string;
  name: string;
  canAnswer: boolean;
  approvers: Approver[];
}

/** What the signed-in user can do with a ticket right now. */
export interface TicketActions {
  key: string;
  transitions: Transition[];
  approvals: Approval[];
  serviceDesk: boolean; // comments are internal or public; otherwise plain
  approvalsError: string;
  fields?: EditField[]; // its schedule: the deployment date, whether it is settled
  fieldsError?: string;
  approvers?: EditField[]; // the person fields that say who approves it (approver_fields)
  approversError?: string;
}

/** A field of a ticket the team may change from its window. */
export interface EditField {
  id: string;
  name: string;
  kind: 'date' | 'datetime' | 'checkbox' | 'option' | 'user' | 'users' | 'other';
  options: { id: string; name: string }[];
  value: string; // "2026-11-27", or "2026-11-27T14:00" in the centre's time zone; "" = empty
  chosen: string[]; // option ids ticked; for a person field the account ids in it
  people?: { id: string; name: string }[]; // a person field: who is in it now
  editable: boolean;
  role: 'deploy' | 'date' | 'confirm' | ''; // what it means to the centre
  yes: string; // a yes-or-no field: the option that says yes ("배포 일정 확정")
  no: string; // the one that says no ("배포 일정 미정"); "" = clearing says no
}

/** What a person, or the whole team, has done in the season. */
export interface Tally {
  done: number;
  today: number;
  week: number;
  xp: number;
  level: number;
  levelXp: number; // experience this level starts at
  nextXp: number; // experience the next level starts at
}

export interface Badge {
  id: string;
  name: string;
  desc: string;
  scope: 'me' | 'team';
  have: number;
  need: number;
  earned: boolean;
}

/** The game state for one user: the team's total and the user's own, never anyone else's. */
export interface GameStats {
  since: string;
  team: Tally;
  me: Tally;
  badges: Badge[];
  fatigue: Record<string, number>; // by account id: 0 fresh, 1 tired, 2 resting
  away: Away[]; // holidays, current and coming
  myFatigue: number; // own strength left for the week, percent: 100 on Monday, 0 = no more boxes can be taken
  avatars: Record<string, number>; // chosen look by account id
}

/** One teammate's holiday. */
export interface Away {
  id: string;
  name: string;
  from: string; // "2026-12-01"
  to: string;
  kind: string; // "연차", "오전반차", ... ("" = not given)
  half: boolean; // part of a day: the teammate stays in the centre
  coverId: string; // who covers meanwhile
  cover: string;
  active: boolean; // away right now: resting in the lodge
  me: boolean;
}

/** The signed-in user's own holiday ("" = none). */
/** What Jira says of one week of the centre (the weekly report). */
export interface WeekFacts {
  from: string; // first day
  to: string; // the day after the last
  arrived: number; // requests created in the week
  finished: { key: string; space: string; type: string; created: string; at: string }[];
}

/** A ticket another is linked to, as the one holding the link sees it ("is blocked by SEC-412"). */
export interface TicketLink {
  id?: string; // the link itself, to take it away
  key: string;
  summary: string;
  status: string;
  category: 'new' | 'indeterminate' | 'done' | string; // Jira's status category, the same in every project
  relation: string; // as Jira words it from this side: "is blocked by", "relates to"
  blocker: boolean; // it blocks this ticket
  type: string;
}

/** A kind of link between tickets, worded from both ends: "blocks" / "is blocked by". */
export interface LinkKind {
  id: string;
  name: string;
  inward: string;
  outward: string;
}

/** A link from a ticket to something outside the Jira site. */
export interface RemoteLink {
  title: string;
  url: string;
  relation: string;
  app: string;
  resolved: boolean | null;
}

/** One of my holidays. */
export interface Vacation {
  id: string; // the server's id ('' on a server that keeps one per person)
  from: string;
  to: string;
  kind: string;
  coverId: string;
  cover: string;
}

/** My holidays still to come or under way, oldest first. */
export interface Vacations {
  list: Vacation[];
  kinds: { name: string; half: boolean }[]; // the kinds a holiday can be
  multi: boolean; // the team server keeps several per person
  offline: boolean; // the server could not be asked: what was saved on this computer
  calendar?: string; // how putting them on the team calendar went: '' none, 'ok', or why it failed
}
