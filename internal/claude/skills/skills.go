// Package skills keeps my personal Claude Code skills: the folders under
// ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills), each with a SKILL.md. The
// roof garden's seed cabinet lists them, edits SKILL.md, makes new ones and
// brings them in from a folder or a .skill/.zip file.
//
// These are the same skills Claude Code loads everywhere on this computer
// (the terminal too): nothing here is private to the roof. Removing one
// moves it to the roof's own trash instead of deleting it.
package skills

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// Skill is one folder as the cabinet lists it.
type Skill struct {
	Name        string    `json:"name"`        // folder name
	Title       string    `json:"title"`       // name: in SKILL.md ("" if missing)
	Description string    `json:"description"` // description: in SKILL.md
	Files       int       `json:"files"`       // files besides SKILL.md
	Modified    time.Time `json:"modified"`    // SKILL.md
	Problem     string    `json:"problem,omitempty"`
}

// Detail is one skill opened for editing.
type Detail struct {
	Skill
	Content string   `json:"content"` // SKILL.md
	Others  []string `json:"others"`  // other files, relative, up to 200
	Dir     string   `json:"dir"`
}

// Limits.
const (
	MaxSkillMD   = 1 << 20  // SKILL.md that can be edited here
	MaxImport    = 20 << 20 // total bytes of an import
	MaxFiles     = 500      // files of an import
	MaxDescChars = 1024
)

var nameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

// Store is a skills folder and the trash removed skills go to.
type Store struct {
	Dir     string
	Trash   string
	History string // earlier SKILL.md versions, one folder per skill ("" = none kept)
	Now     func() time.Time
}

// Default is ~/.claude/skills ($CLAUDE_CONFIG_DIR/skills when set) with the
// trash in dataDir/skills-trash.
func Default(dataDir string) (*Store, error) {
	base := os.Getenv("CLAUDE_CONFIG_DIR")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		base = filepath.Join(home, ".claude")
	}
	return &Store{Dir: filepath.Join(base, "skills"), Trash: filepath.Join(dataDir, "skills-trash"), History: filepath.Join(dataDir, "skills-history")}, nil
}

func (s *Store) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// CheckName reports a folder name Claude Code would not take.
func CheckName(name string) error {
	if !nameRe.MatchString(name) {
		return fmt.Errorf("스킬 이름 %q는 영문 소문자·숫자·-로 된 64자 이내여야 합니다", name)
	}
	return nil
}

// List reads every skill folder, by name.
func (s *Store) List() ([]Skill, error) {
	ents, err := os.ReadDir(s.Dir)
	if errors.Is(err, fs.ErrNotExist) {
		return []Skill{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []Skill{}
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), ".") {
			continue
		}
		dir := filepath.Join(s.Dir, e.Name())
		if fi, err := os.Stat(dir); err != nil || !fi.IsDir() { // a linked folder counts
			continue
		}
		out = append(out, s.read(e.Name(), dir))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (s *Store) read(name, dir string) Skill {
	sk := Skill{Name: name}
	f := filepath.Join(dir, "SKILL.md")
	fi, err := os.Stat(f)
	if err != nil {
		sk.Problem = "SKILL.md가 없습니다"
		return sk
	}
	sk.Modified = fi.ModTime()
	if b, err := readHead(f, 64<<10); err == nil {
		meta, ok := Front(string(b))
		sk.Title, sk.Description = meta["name"], meta["description"]
		if !ok {
			sk.Problem = "SKILL.md 앞에 --- 머리말이 없습니다"
		} else if sk.Description == "" {
			sk.Problem = "description이 비어 있습니다"
		}
	}
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && p != f {
			sk.Files++
		}
		return nil
	})
	return sk
}

func readHead(p string, n int64) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, n))
}

// Get opens one skill for editing.
func (s *Store) Get(name string) (Detail, error) {
	if err := CheckName(name); err != nil {
		return Detail{}, err
	}
	dir := filepath.Join(s.Dir, name)
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return Detail{}, fmt.Errorf("스킬 %s가 없습니다", name)
	}
	d := Detail{Skill: s.read(name, dir), Dir: dir, Others: []string{}}
	f := filepath.Join(dir, "SKILL.md")
	if fi, err := os.Stat(f); err == nil {
		if fi.Size() > MaxSkillMD {
			return Detail{}, errors.New("SKILL.md가 1MB보다 커서 여기서 고칠 수 없습니다")
		}
		b, err := os.ReadFile(f)
		if err != nil {
			return Detail{}, err
		}
		d.Content = string(b)
	}
	_ = filepath.WalkDir(dir, func(p string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() || p == f || len(d.Others) >= 200 {
			return nil
		}
		if r, err := filepath.Rel(dir, p); err == nil {
			d.Others = append(d.Others, filepath.ToSlash(r))
		}
		return nil
	})
	return d, nil
}

// Validate checks SKILL.md the way the editor saves it.
func Validate(content string) error {
	if len(content) > MaxSkillMD {
		return errors.New("SKILL.md는 1MB까지입니다")
	}
	if !utf8.ValidString(content) {
		return errors.New("UTF-8 글자가 아닌 것이 있습니다")
	}
	meta, ok := Front(content)
	switch {
	case !ok:
		return errors.New("맨 앞에 --- 로 둘러싼 머리말(name, description)이 있어야 합니다")
	case strings.TrimSpace(meta["name"]) == "":
		return errors.New("머리말에 name이 있어야 합니다")
	case strings.TrimSpace(meta["description"]) == "":
		return errors.New("머리말에 description이 있어야 합니다. Claude는 이 설명을 보고 스킬을 쓸지 정합니다")
	case utf8.RuneCountInString(meta["description"]) > MaxDescChars:
		return fmt.Errorf("description은 %d자까지입니다", MaxDescChars)
	}
	return nil
}

// Save writes SKILL.md of an existing skill.
func (s *Store) Save(name, content string) (Detail, error) {
	if err := CheckName(name); err != nil {
		return Detail{}, err
	}
	if err := Validate(content); err != nil {
		return Detail{}, err
	}
	dir := filepath.Join(s.Dir, name)
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return Detail{}, fmt.Errorf("스킬 %s가 없습니다", name)
	}
	f := filepath.Join(dir, "SKILL.md")
	if old, err := os.ReadFile(f); err == nil && string(old) != content {
		if err := s.keep(name, old); err != nil {
			return Detail{}, fmt.Errorf("이전 판을 남기지 못해 저장하지 않았습니다: %w", err)
		}
	}
	if err := writeFile(f, []byte(content)); err != nil {
		return Detail{}, err
	}
	return s.Get(name)
}

// MaxVersions is how many earlier versions of one SKILL.md are kept.
const MaxVersions = 30

// Version is one earlier SKILL.md.
type Version struct {
	ID    string    `json:"id"` // its file name: when it was replaced
	At    time.Time `json:"at"`
	Size  int64     `json:"size"`
	Title string    `json:"title"` // its description, as it was
}

// keep stores the SKILL.md being replaced, and drops the oldest past MaxVersions.
func (s *Store) keep(name string, old []byte) error {
	if s.History == "" {
		return nil
	}
	dir := filepath.Join(s.History, name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	id := s.now().UTC().Format("20060102-150405.000") + ".md"
	if err := os.WriteFile(filepath.Join(dir, id), old, 0o600); err != nil {
		return err
	}
	vs, _ := s.Versions(name)
	for _, v := range vs[min(len(vs), MaxVersions):] {
		_ = os.Remove(filepath.Join(dir, v.ID))
	}
	return nil
}

// Versions lists the earlier SKILL.md versions, newest first.
func (s *Store) Versions(name string) ([]Version, error) {
	if err := CheckName(name); err != nil {
		return nil, err
	}
	out := []Version{}
	if s.History == "" {
		return out, nil
	}
	ents, err := os.ReadDir(filepath.Join(s.History, name))
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	for _, e := range ents {
		at, err := time.Parse("20060102-150405.000", strings.TrimSuffix(e.Name(), ".md"))
		if err != nil || e.IsDir() {
			continue
		}
		v := Version{ID: e.Name(), At: at}
		if fi, err := e.Info(); err == nil {
			v.Size = fi.Size()
		}
		if b, err := readHead(filepath.Join(s.History, name, e.Name()), 64<<10); err == nil {
			meta, _ := Front(string(b))
			v.Title = meta["description"]
		}
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID > out[j].ID })
	return out, nil
}

// Version reads one earlier SKILL.md.
func (s *Store) Version(name, id string) (string, error) {
	if err := CheckName(name); err != nil {
		return "", err
	}
	if s.History == "" || id != filepath.Base(id) || !strings.HasSuffix(id, ".md") {
		return "", errors.New("없는 판입니다")
	}
	b, err := os.ReadFile(filepath.Join(s.History, name, id))
	if err != nil {
		return "", errors.New("없는 판입니다")
	}
	return string(b), nil
}

// Create makes a new skill folder with a starting SKILL.md.
func (s *Store) Create(name, description string) (Detail, error) {
	name = strings.TrimSpace(name)
	if err := CheckName(name); err != nil {
		return Detail{}, err
	}
	description = strings.Join(strings.Fields(description), " ")
	if description == "" {
		return Detail{}, errors.New("언제 쓰는 스킬인지 설명을 적어 주세요")
	}
	dir := filepath.Join(s.Dir, name)
	if _, err := os.Lstat(dir); err == nil {
		return Detail{}, fmt.Errorf("스킬 %s가 이미 있습니다", name)
	}
	content := fmt.Sprintf("---\nname: %s\ndescription: %s\n---\n\n# %s\n\n## 할 일\n\n1. \n", name, yamlLine(description), name)
	if err := Validate(content); err != nil {
		return Detail{}, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Detail{}, err
	}
	if err := writeFile(filepath.Join(dir, "SKILL.md"), []byte(content)); err != nil {
		return Detail{}, err
	}
	return s.Get(name)
}

// yamlLine quotes a one-line value when YAML would read it otherwise.
func yamlLine(v string) string {
	if strings.ContainsAny(v, ":#\"'{}[]|>&*!%@`") || strings.HasPrefix(v, "-") || strings.HasPrefix(v, "?") {
		return `"` + strings.ReplaceAll(strings.ReplaceAll(v, `\`, `\\`), `"`, `\"`) + `"`
	}
	return v
}

// Remove moves a skill to the trash; it can be put back from there by hand.
func (s *Store) Remove(name string) error {
	if err := CheckName(name); err != nil {
		return err
	}
	dir := filepath.Join(s.Dir, name)
	if _, err := os.Lstat(dir); err != nil {
		return fmt.Errorf("스킬 %s가 없습니다", name)
	}
	if err := os.MkdirAll(s.Trash, 0o700); err != nil {
		return err
	}
	to := filepath.Join(s.Trash, name+"-"+s.now().Format("20060102-150405"))
	if err := os.Rename(dir, to); err != nil {
		// another drive: copy, then remove
		if err := copyDir(dir, to); err != nil {
			return err
		}
		return os.RemoveAll(dir)
	}
	return nil
}

// Import brings in a skill from a folder holding SKILL.md, or a .skill /
// .zip file with SKILL.md at its top or inside one folder. replace moves a
// skill of the same name to the trash first; without it that is an error
// wrapping ErrExists.
func (s *Store) Import(src string, replace bool) (Detail, error) {
	fi, err := os.Stat(src)
	if err != nil {
		return Detail{}, fmt.Errorf("가져올 것을 찾을 수 없습니다: %s", src)
	}
	if err := os.MkdirAll(filepath.Dir(s.Trash), 0o700); err != nil {
		return Detail{}, err
	}
	stage, err := os.MkdirTemp(filepath.Dir(s.Trash), ".skill-import-")
	if err != nil {
		return Detail{}, err
	}
	defer os.RemoveAll(stage)
	root := stage
	if fi.IsDir() {
		if err := copyDir(src, filepath.Join(stage, "x")); err != nil {
			return Detail{}, err
		}
		root = filepath.Join(stage, "x")
	} else {
		if err := unzip(src, stage); err != nil {
			return Detail{}, err
		}
	}
	// SKILL.md at the top, or in the only folder
	if _, err := os.Stat(filepath.Join(root, "SKILL.md")); err != nil {
		ents, _ := os.ReadDir(root)
		var dirs []string
		for _, e := range ents {
			if e.IsDir() && !strings.HasPrefix(e.Name(), ".") && e.Name() != "__MACOSX" {
				dirs = append(dirs, e.Name())
			}
		}
		if len(dirs) != 1 {
			return Detail{}, errors.New("SKILL.md를 찾지 못했습니다. 맨 위나 폴더 하나 안에 있어야 합니다")
		}
		root = filepath.Join(root, dirs[0])
		if _, err := os.Stat(filepath.Join(root, "SKILL.md")); err != nil {
			return Detail{}, errors.New("SKILL.md를 찾지 못했습니다. 맨 위나 폴더 하나 안에 있어야 합니다")
		}
	}
	b, err := os.ReadFile(filepath.Join(root, "SKILL.md"))
	if err != nil {
		return Detail{}, err
	}
	if err := Validate(string(b)); err != nil {
		return Detail{}, fmt.Errorf("SKILL.md: %w", err)
	}
	meta, _ := Front(string(b))
	name := strings.TrimSpace(meta["name"])
	if CheckName(name) != nil {
		// the folder's own name, made acceptable
		name = strings.Trim(regexp.MustCompile(`[^a-z0-9-]+`).ReplaceAllString(strings.ToLower(filepath.Base(strings.TrimSuffix(src, filepath.Ext(src)))), "-"), "-")
	}
	if err := CheckName(name); err != nil {
		return Detail{}, err
	}
	dst := filepath.Join(s.Dir, name)
	if _, err := os.Lstat(dst); err == nil {
		if !replace {
			return Detail{}, fmt.Errorf("%w: %s", ErrExists, name)
		}
		if err := s.Remove(name); err != nil {
			return Detail{}, err
		}
	}
	if err := os.MkdirAll(s.Dir, 0o755); err != nil {
		return Detail{}, err
	}
	if err := os.Rename(root, dst); err != nil {
		if err := copyDir(root, dst); err != nil {
			return Detail{}, err
		}
	}
	return s.Get(name)
}

// ErrExists: a skill of that name is already there.
var ErrExists = errors.New("같은 이름의 스킬이 이미 있습니다")

func unzip(file, dst string) error {
	zr, err := zip.OpenReader(file)
	if err != nil {
		return errors.New("폴더나 .skill · .zip 파일만 가져올 수 있습니다")
	}
	defer zr.Close()
	if len(zr.File) > MaxFiles {
		return fmt.Errorf("파일이 %d개를 넘습니다", MaxFiles)
	}
	var total uint64
	for _, f := range zr.File {
		name := path.Clean(strings.ReplaceAll(f.Name, `\`, "/"))
		if strings.HasPrefix(name, "../") || name == ".." || path.IsAbs(name) || strings.Contains(name, ":") {
			return fmt.Errorf("안전하지 않은 경로가 있습니다: %s", f.Name)
		}
		if f.FileInfo().IsDir() || strings.HasPrefix(name, "__MACOSX/") || strings.HasPrefix(path.Base(name), "._") {
			continue // folders are made as needed; Finder's leftovers are dropped
		}
		if !f.Mode().IsRegular() {
			continue // links and the like are left out
		}
		total += f.UncompressedSize64
		if total > MaxImport {
			return errors.New("압축을 풀면 20MB가 넘습니다")
		}
		p := filepath.Join(dst, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err != nil {
			rc.Close()
			return err
		}
		n, err := io.Copy(out, io.LimitReader(rc, MaxImport+1))
		rc.Close()
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
		if uint64(n) > f.UncompressedSize64 {
			return errors.New("압축 파일이 손상되었습니다")
		}
	}
	return nil
}

// copyDir copies regular files only (links are left out), within the limits.
func copyDir(src, dst string) error {
	var total int64
	files := 0
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		to := filepath.Join(dst, rel)
		if d.IsDir() {
			if d.Name() == ".git" {
				return filepath.SkipDir
			}
			return os.MkdirAll(to, 0o755)
		}
		if !d.Type().IsRegular() {
			return nil
		}
		fi, err := d.Info()
		if err != nil {
			return err
		}
		total += fi.Size()
		files++
		if total > MaxImport || files > MaxFiles {
			return fmt.Errorf("스킬이 너무 큽니다 (20MB, 파일 %d개까지)", MaxFiles)
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		return os.WriteFile(to, b, 0o644)
	})
}

// writeFile replaces a file through a temporary one in the same folder.
func writeFile(p string, b []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(p), ".SKILL-*.md")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	_ = os.Chmod(tmp.Name(), 0o644)
	if err := os.Rename(tmp.Name(), p); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return nil
}

// Front reads the YAML front matter of SKILL.md: top-level "key: value"
// lines, with quoted values and folded (>) or literal (|) blocks. ok is
// false when the file does not start with one.
func Front(md string) (map[string]string, bool) {
	md = strings.TrimPrefix(md, "\uFEFF")
	md = strings.ReplaceAll(md, "\r\n", "\n")
	if !strings.HasPrefix(md, "---\n") {
		return map[string]string{}, false
	}
	end := strings.Index(md[4:], "\n---")
	if end < 0 {
		return map[string]string{}, false
	}
	lines := strings.Split(md[4:4+end], "\n")
	out := map[string]string{}
	for i := 0; i < len(lines); i++ {
		l := lines[i]
		if l == "" || l[0] == ' ' || l[0] == '\t' || l[0] == '#' {
			continue
		}
		k, v, ok := strings.Cut(l, ":")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if v == ">" || v == "|" || v == ">-" || v == "|-" {
			var parts []string
			for i+1 < len(lines) && (strings.HasPrefix(lines[i+1], " ") || strings.HasPrefix(lines[i+1], "\t") || lines[i+1] == "") {
				i++
				parts = append(parts, strings.TrimSpace(lines[i]))
			}
			sep := " "
			if v[0] == '|' {
				sep = "\n"
			}
			out[k] = strings.TrimSpace(strings.Join(parts, sep))
			continue
		}
		if len(v) >= 2 && (v[0] == '"' && v[len(v)-1] == '"') {
			v = strings.ReplaceAll(strings.ReplaceAll(v[1:len(v)-1], `\"`, `"`), `\\`, `\`)
		} else if len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'' {
			v = strings.ReplaceAll(v[1:len(v)-1], "''", "'")
		}
		out[k] = v
	}
	return out, true
}

// PluginName is the plugin a role's skills are handed over in; Claude
// shows them as "roof-skills:<name>".
const PluginName = "roof-skills"

// BuildPlugin makes dst a Claude Code plugin holding copies of the named
// skills (dst is replaced). Copies, so a skill edited while a project runs
// does not change under its agents, and the next run takes the new one.
func (s *Store) BuildPlugin(dst string, names []string) error {
	if err := os.RemoveAll(dst); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(dst, ".claude-plugin"), 0o700); err != nil {
		return err
	}
	manifest := fmt.Sprintf("{\n  \"name\": %q,\n  \"description\": \"옥상 정원이 역할에 고른 스킬\"\n}\n", PluginName)
	if err := os.WriteFile(filepath.Join(dst, ".claude-plugin", "plugin.json"), []byte(manifest), 0o600); err != nil {
		return err
	}
	for _, n := range names {
		if err := CheckName(n); err != nil {
			return err
		}
		src := filepath.Join(s.Dir, n)
		if _, err := os.Stat(filepath.Join(src, "SKILL.md")); err != nil {
			return fmt.Errorf("스킬 %s를 씨앗 보관함에서 찾을 수 없습니다", n)
		}
		if err := copyDir(src, filepath.Join(dst, "skills", n)); err != nil {
			return fmt.Errorf("스킬 %s: %w", n, err)
		}
	}
	return nil
}
