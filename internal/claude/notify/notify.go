// Package notify shows OS notifications when a person is needed. Messages
// say what kind of decision is waiting, never the SQL, file contents or
// question text: notifications show on the lock screen.
package notify

// Notifier shows one notification.
type Notifier interface {
	Notify(title, subtitle, body string) error
}

// Func adapts a function to Notifier.
type Func func(title, subtitle, body string) error

func (f Func) Notify(title, subtitle, body string) error { return f(title, subtitle, body) }

// Nop discards notifications.
var Nop Notifier = Func(func(string, string, string) error { return nil })

// ToolLabel names tools the way the notification design does.
func ToolLabel(tool string) string {
	switch tool {
	case "Write", "Edit", "MultiEdit", "NotebookEdit":
		return "파일 쓰기"
	case "Read", "Glob", "Grep":
		return "파일 읽기"
	case "Bash":
		return "셸 명령"
	case "WebSearch":
		return "웹 검색"
	case "WebFetch":
		return "웹 페이지 읽기"
	case "Task":
		return "하위 에이전트"
	}
	return tool
}

// System is the notifier used until ArgusDesk gives its own: none. ArgusDesk
// sends the roof garden's notifications through the app's own notifications
// (Mac and Windows), so this package no longer talks to the OS itself.
func System() Notifier { return Nop }
