// Package domain holds the core types shared by every ArgusClaude package.
// State changes are always expressed as Events; the other types are
// current-state views derived from them (see docs/data-model.md).
package domain

import "time"

// ProjectStatus is the lifecycle state of a Project (Epic).
type ProjectStatus string

const (
	ProjectQueued  ProjectStatus = "queued"
	ProjectRunning ProjectStatus = "running"
	ProjectBlocked ProjectStatus = "blocked"
	ProjectReview  ProjectStatus = "review"
	ProjectDone    ProjectStatus = "done"
	ProjectStopped ProjectStatus = "stopped"
)

// AgentState is what an agent is doing right now. The HUD draws each state
// with a different shape, not only a different colour.
type AgentState string

const (
	AgentIdle     AgentState = "idle"
	AgentThinking AgentState = "thinking"
	AgentTool     AgentState = "tool"
	AgentWaiting  AgentState = "waiting"
	AgentDone     AgentState = "done"
	AgentStopped  AgentState = "stopped"
)

// TaskStatus is the state of one unit of work in a Run's task DAG.
type TaskStatus string

const (
	TaskQueued  TaskStatus = "queued"
	TaskRunning TaskStatus = "running"
	TaskGate    TaskStatus = "gate"
	TaskBlocked TaskStatus = "blocked"
	TaskDone    TaskStatus = "done"
)

// FolderAccess is the permission a project has on a user-assigned folder.
type FolderAccess string

const (
	AccessRead      FolderAccess = "ro"
	AccessReadWrite FolderAccess = "rw"
)

// Project is an Epic: a goal with a team, a budget and assigned folders.
type Project struct {
	ID          string
	Code        string // e.g. EPIC-042
	Name        string
	Team        string // team template name
	Status      ProjectStatus
	TokenBudget int64
	OwnerID     string
	CreatedAt   time.Time
	Folders     []Folder
}

// Folder is a directory the user added and assigned to a project.
type Folder struct {
	Path     string
	Access   FolderAccess
	IsOutput bool
}

// Run is one execution of a project's goal.
type Run struct {
	ID         string
	ProjectID  string
	StartedAt  time.Time
	EndedAt    *time.Time
	TokensUsed int64
}

// Agent is one Claude Code worker process with a role.
type Agent struct {
	ID          string
	RunID       string
	Role        string
	RoleVersion int
	Model       string
	State       AgentState
	PID         int
	TokensUsed  int64
}

// Task is one node of the task DAG.
type Task struct {
	ID        string
	RunID     string
	Code      string // T1, T2 ...
	Title     string
	Assignee  string
	Status    TaskStatus
	DependsOn []string
}

// MessageKind distinguishes how a message travels between agents.
type MessageKind string

const (
	MessageDM        MessageKind = "dm"
	MessageBroadcast MessageKind = "broadcast"
	MessageBoard     MessageKind = "board"
	MessageAskUser   MessageKind = "ask_user"
)

// Message is a plaintext view of a message. It must never be persisted as
// is: the store keeps Body only in encrypted form.
type Message struct {
	ID        string
	RunID     string
	Sender    string
	Recipient string
	Kind      MessageKind
	Body      string
	Tokens    int
	CreatedAt time.Time
}
