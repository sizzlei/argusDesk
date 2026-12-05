package skills

import (
	"archive/zip"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	d := t.TempDir()
	return &Store{Dir: filepath.Join(d, "claude", "skills"), Trash: filepath.Join(d, "roof", "skills-trash")}
}

func TestFront(t *testing.T) {
	m, ok := Front("---\r\nname: sql-review\r\ndescription: >\r\n  긴 설명\r\n  둘째 줄\r\nother: 'it''s'\r\n---\r\n본문")
	if !ok || m["name"] != "sql-review" || m["description"] != "긴 설명 둘째 줄" || m["other"] != "it's" {
		t.Fatalf("%v %v", m, ok)
	}
	if _, ok := Front("# 머리말 없음"); ok {
		t.Fatal("no front matter")
	}
	m, _ = Front("---\nname: x\ndescription: \"a: \\\"b\\\"\"\n---\n")
	if m["description"] != `a: "b"` {
		t.Fatal(m["description"])
	}
}

func TestCreateEditListRemove(t *testing.T) {
	s := newStore(t)
	if l, err := s.List(); err != nil || len(l) != 0 {
		t.Fatalf("a missing folder is an empty list: %v %v", l, err)
	}
	if _, err := s.Create("Bad Name", "x"); err == nil {
		t.Fatal("bad name")
	}
	if _, err := s.Create("sql-review", " "); err == nil {
		t.Fatal("a description is required")
	}
	d, err := s.Create("sql-review", "쿼리를 볼 때: 인덱스와 실행 계획을 확인")
	if err != nil {
		t.Fatal(err)
	}
	if d.Description != "쿼리를 볼 때: 인덱스와 실행 계획을 확인" || d.Title != "sql-review" {
		t.Fatalf("%+v", d.Skill)
	}
	if _, err := s.Create("sql-review", "x"); err == nil {
		t.Fatal("twice")
	}
	if _, err := s.Save("sql-review", "no front matter"); err == nil {
		t.Fatal("front matter is required")
	}
	if _, err := s.Save("sql-review", "---\nname: sql-review\n---\n"); err == nil {
		t.Fatal("description is required")
	}
	d, err = s.Save("sql-review", "---\nname: sql-review\ndescription: 새 설명\n---\n본문\n")
	if err != nil || d.Description != "새 설명" || !strings.Contains(d.Content, "본문") {
		t.Fatalf("%+v %v", d, err)
	}
	os.MkdirAll(filepath.Join(s.Dir, "sql-review", "refs"), 0o755)
	os.WriteFile(filepath.Join(s.Dir, "sql-review", "refs", "a.md"), []byte("x"), 0o644)
	os.MkdirAll(filepath.Join(s.Dir, "broken"), 0o755)
	l, _ := s.List()
	if len(l) != 2 || l[0].Name != "broken" || l[0].Problem == "" || l[1].Files != 1 {
		t.Fatalf("%+v", l)
	}
	if err := s.Remove("sql-review"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.Dir, "sql-review")); !os.IsNotExist(err) {
		t.Fatal("removed")
	}
	if ents, _ := os.ReadDir(s.Trash); len(ents) != 1 || !strings.HasPrefix(ents[0].Name(), "sql-review-") {
		t.Fatal("kept in the trash")
	}
}

func TestImportFolderAndZip(t *testing.T) {
	s := newStore(t)
	src := filepath.Join(t.TempDir(), "My Skill")
	os.MkdirAll(filepath.Join(src, "scripts"), 0o755)
	os.WriteFile(filepath.Join(src, "SKILL.md"), []byte("---\nname: my-skill\ndescription: 예시\n---\n"), 0o644)
	os.WriteFile(filepath.Join(src, "scripts", "run.sh"), []byte("echo"), 0o644)
	d, err := s.Import(src, false)
	if err != nil || d.Name != "my-skill" || len(d.Others) != 1 {
		t.Fatalf("%+v %v", d, err)
	}
	if _, err := os.Stat(filepath.Join(src, "SKILL.md")); err != nil {
		t.Fatal("the source stays")
	}
	if _, err := s.Import(src, false); !errors.Is(err, ErrExists) {
		t.Fatalf("exists: %v", err)
	}
	if _, err := s.Import(src, true); err != nil {
		t.Fatal(err)
	}

	zp := filepath.Join(t.TempDir(), "other.skill")
	f, _ := os.Create(zp)
	zw := zip.NewWriter(f)
	w, _ := zw.Create("other/SKILL.md")
	w.Write([]byte("---\nname: other\ndescription: 압축\n---\n"))
	w, _ = zw.Create("__MACOSX/other/._SKILL.md")
	w.Write([]byte("x"))
	zw.Close()
	f.Close()
	if d, err := s.Import(zp, false); err != nil || d.Name != "other" || len(d.Others) != 0 {
		t.Fatalf("%+v %v", d, err)
	}

	bad := filepath.Join(t.TempDir(), "bad.zip")
	f, _ = os.Create(bad)
	zw = zip.NewWriter(f)
	w, _ = zw.Create("../evil/SKILL.md")
	w.Write([]byte("x"))
	zw.Close()
	f.Close()
	if _, err := s.Import(bad, false); err == nil {
		t.Fatal("a path out of the folder must be refused")
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(s.Trash), "..", "evil")); err == nil {
		t.Fatal("nothing written outside")
	}
	if _, err := s.Import(filepath.Join(t.TempDir()), false); err == nil {
		t.Fatal("an empty folder has no SKILL.md")
	}
}

func TestBuildPlugin(t *testing.T) {
	s := newStore(t)
	if _, err := s.Create("a-skill", "설명"); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(t.TempDir(), "p")
	if err := s.BuildPlugin(dst, []string{"a-skill"}); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{".claude-plugin/plugin.json", "skills/a-skill/SKILL.md"} {
		if _, err := os.Stat(filepath.Join(dst, f)); err != nil {
			t.Fatal(f, err)
		}
	}
	if err := s.BuildPlugin(dst, []string{"missing"}); err == nil {
		t.Fatal("a missing skill must be named")
	}
	if err := s.BuildPlugin(dst, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dst, "skills", "a-skill")); !os.IsNotExist(err) {
		t.Fatal("rebuilt from scratch")
	}
}

func TestVersions(t *testing.T) {
	s := newStore(t)
	s.History = filepath.Join(filepath.Dir(s.Trash), "skills-history")
	clock := time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC)
	s.Now = func() time.Time { clock = clock.Add(time.Second); return clock }
	if _, err := s.Create("v-skill", "처음"); err != nil {
		t.Fatal(err)
	}
	body := func(d string) string { return "---\nname: v-skill\ndescription: " + d + "\n---\n" }
	for _, d := range []string{"둘째", "셋째", "셋째"} { // the same text again keeps nothing
		if _, err := s.Save("v-skill", body(d)); err != nil {
			t.Fatal(err)
		}
	}
	vs, err := s.Versions("v-skill")
	if err != nil || len(vs) != 2 || vs[0].Title != "둘째" || vs[1].Title != "처음" {
		t.Fatalf("%+v %v", vs, err)
	}
	old, err := s.Version("v-skill", vs[1].ID)
	if err != nil || !strings.Contains(old, "description: 처음") {
		t.Fatalf("%q %v", old, err)
	}
	if _, err := s.Version("v-skill", "../../etc/passwd"); err == nil {
		t.Fatal("a path out of the folder")
	}
	for i := 0; i < MaxVersions+5; i++ {
		if _, err := s.Save("v-skill", body(fmt.Sprint(i))); err != nil {
			t.Fatal(err)
		}
	}
	if vs, _ := s.Versions("v-skill"); len(vs) != MaxVersions {
		t.Fatalf("kept %d", len(vs))
	}
}
