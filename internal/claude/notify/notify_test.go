package notify

import "testing"

func TestToolLabel(t *testing.T) {
	if ToolLabel("Edit") != "파일 쓰기" || ToolLabel("Bash") != "셸 명령" || ToolLabel("mcp__x__y") != "mcp__x__y" {
		t.Fatal("labels")
	}
	if err := Nop.Notify("a", "b", "c"); err != nil {
		t.Fatal(err)
	}
}
