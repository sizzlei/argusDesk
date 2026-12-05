package desk

import (
	"errors"

	"github.com/sizzlei/argusDesk/internal/claude/config"
	"github.com/sizzlei/argusDesk/internal/claude/skills"
)

// The roof's seed cabinet: my personal Claude Code skills (~/.claude/skills).
// They are the ones Claude Code loads everywhere on this computer; the
// cabinet only lists, edits, makes and brings them in. Opened only from the
// roof, so only while it is on.

func skillStore() (*skills.Store, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, err
	}
	return skills.Default(cfg.DataDir)
}

// RoofSkills lists my skills, by name.
func (a *App) RoofSkills() ([]skills.Skill, error) {
	s, err := skillStore()
	if err != nil {
		return nil, err
	}
	return s.List()
}

// RoofSkillsDir is where the skills are (shown in the window).
func (a *App) RoofSkillsDir() (string, error) {
	s, err := skillStore()
	if err != nil {
		return "", err
	}
	return s.Dir, nil
}

// RoofSkill opens one skill: SKILL.md and the names of its other files.
func (a *App) RoofSkill(name string) (skills.Detail, error) {
	s, err := skillStore()
	if err != nil {
		return skills.Detail{}, err
	}
	return s.Get(name)
}

// RoofSaveSkill writes a skill's SKILL.md (it must keep name and description).
func (a *App) RoofSaveSkill(name, content string) (skills.Detail, error) {
	s, err := skillStore()
	if err != nil {
		return skills.Detail{}, err
	}
	return s.Save(name, content)
}

// RoofNewSkill makes a skill folder with a starting SKILL.md.
func (a *App) RoofNewSkill(name, description string) (skills.Detail, error) {
	s, err := skillStore()
	if err != nil {
		return skills.Detail{}, err
	}
	return s.Create(name, description)
}

// RoofImportSkill brings in a skill from a folder or a .skill/.zip file.
// replace=false fails with "exists:" + name when one of that name is there.
func (a *App) RoofImportSkill(path string, replace bool) (skills.Detail, error) {
	s, err := skillStore()
	if err != nil {
		return skills.Detail{}, err
	}
	d, err := s.Import(path, replace)
	if errors.Is(err, skills.ErrExists) {
		return d, errors.New("exists: " + err.Error())
	}
	return d, err
}

// RoofRemoveSkill moves a skill to the roof's trash (~/.argusdesk/roof/skills-trash).
func (a *App) RoofRemoveSkill(name string) error {
	s, err := skillStore()
	if err != nil {
		return err
	}
	return s.Remove(name)
}

// RoofRevealSkill shows a skill's folder in Finder or Explorer.
func (a *App) RoofRevealSkill(name string) error {
	s, err := skillStore()
	if err != nil {
		return err
	}
	d, err := s.Get(name)
	if err != nil {
		return err
	}
	return reveal(d.Dir)
}

// RoofSkillVersions lists the earlier versions of a skill's SKILL.md, newest first.
func (a *App) RoofSkillVersions(name string) ([]skills.Version, error) {
	s, err := skillStore()
	if err != nil {
		return nil, err
	}
	return s.Versions(name)
}

// RoofSkillVersion reads one earlier SKILL.md.
func (a *App) RoofSkillVersion(name, id string) (string, error) {
	s, err := skillStore()
	if err != nil {
		return "", err
	}
	return s.Version(name, id)
}
