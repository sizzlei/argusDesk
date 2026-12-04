package config

import (
	"path/filepath"
	"testing"
)

func TestDefaultsMatchDecisions(t *testing.T) {
	c := Default("/home/me")
	if c.DBPath != filepath.Join("/home/me", ".argusdesk", "roof", "roof.db") {
		t.Fatalf("db path = %s", c.DBPath)
	}
	if !c.StoreRawMessage || c.MaxProjects != 4 || c.MaxAgents != 16 || c.MessageMaxChars != 4000 {
		t.Fatalf("unexpected defaults: %+v", c)
	}
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestCommMCPMustBeLocal(t *testing.T) {
	for _, addr := range []string{"0.0.0.0:7341", "10.0.0.5:7341", ":7341", "nonsense"} {
		c := Default("/h")
		c.CommMCPAddr = addr
		if err := c.Validate(); err == nil {
			t.Errorf("%s should be rejected", addr)
		}
	}
	for _, addr := range []string{"127.0.0.1:7341", "localhost:9000", "[::1]:7341"} {
		c := Default("/h")
		c.CommMCPAddr = addr
		if err := c.Validate(); err != nil {
			t.Errorf("%s: %v", addr, err)
		}
	}
}

func TestLoadEnvOverride(t *testing.T) {
	t.Setenv("ARGUSDESK_CLAUDE_DATA_DIR", "/tmp/ac")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.DBPath != filepath.Join("/tmp/ac", "roof.db") {
		t.Fatalf("db path = %s", c.DBPath)
	}
}
