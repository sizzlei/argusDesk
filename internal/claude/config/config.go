// Package config holds settings defaults (기획서 "설정" 표). Values the
// user changes in the settings screen override these; secrets never live
// here.
package config

import (
	"errors"
	"os"
	"path/filepath"
)

type Config struct {
	DataDir string // ~/.argusdesk/roof
	DBPath  string // DataDir/roof.db

	BusyTimeoutMS   int
	RetentionDays   int
	MaxDBBytes      int64
	StoreRawMessage bool // 원문 저장 + 본문 암호화 (결정: true)

	MaxProjects        int
	MaxAgents          int
	ProjectTokenBudget int64
	DailyTokenLimit    int64

	CompressAt        float64 // context ratio that triggers summarisation
	MessageMaxChars   int
	LeadOnlyBroadcast bool

	CommMCPAddr string // localhost only

	GateReminderMinutes int
	ClaudeBin           string
}

// Default returns the decided defaults. home is the user's home directory.
func Default(home string) Config {
	dir := filepath.Join(home, ".argusdesk", "roof")
	return Config{
		DataDir:             dir,
		DBPath:              filepath.Join(dir, "roof.db"),
		BusyTimeoutMS:       5000,
		RetentionDays:       30,
		MaxDBBytes:          2 << 30,
		StoreRawMessage:     true,
		MaxProjects:         4,
		MaxAgents:           16,
		ProjectTokenBudget:  300_000,
		DailyTokenLimit:     1_500_000,
		CompressAt:          0.70,
		MessageMaxChars:     4000,
		LeadOnlyBroadcast:   true,
		CommMCPAddr:         "127.0.0.1:7341",
		GateReminderMinutes: 10,
		ClaudeBin:           "claude",
	}
}

// Load returns defaults with environment overrides applied.
func Load() (Config, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Config{}, err
	}
	c := Default(home)
	if v := os.Getenv("ARGUSDESK_CLAUDE_DATA_DIR"); v != "" {
		c.DataDir = v
		c.DBPath = filepath.Join(v, "roof.db")
	}
	if v := os.Getenv("ARGUSDESK_CLAUDE_CLAUDE_BIN"); v != "" {
		c.ClaudeBin = v
	}
	return c, c.Validate()
}

// Validate rejects settings that would break safety rules.
func (c Config) Validate() error {
	switch {
	case c.DataDir == "":
		return errors.New("config: DataDir is empty")
	case c.MaxAgents < 1 || c.MaxProjects < 1:
		return errors.New("config: limits must be at least 1")
	case c.CompressAt <= 0 || c.CompressAt >= 1:
		return errors.New("config: CompressAt must be between 0 and 1")
	}
	host, _, ok := cutHost(c.CommMCPAddr)
	if !ok || (host != "127.0.0.1" && host != "localhost" && host != "::1") {
		return errors.New("config: Comm MCP must listen on localhost only")
	}
	return nil
}

func cutHost(addr string) (host, port string, ok bool) {
	if len(addr) > 0 && addr[0] == '[' { // [::1]:7341
		for i := 1; i < len(addr); i++ {
			if addr[i] == ']' && i+1 < len(addr) && addr[i+1] == ':' {
				return addr[1:i], addr[i+2:], true
			}
		}
		return "", "", false
	}
	for i := len(addr) - 1; i >= 0; i-- {
		if addr[i] == ':' {
			return addr[:i], addr[i+1:], i > 0
		}
	}
	return "", "", false
}
