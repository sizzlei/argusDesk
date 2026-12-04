package app

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/config"
	"github.com/sizzlei/argusDesk/internal/claude/crypto"
	"github.com/sizzlei/argusDesk/internal/claude/keychain"
)

func TestResolveMasterKey(t *testing.T) {
	t.Setenv(crypto.EnvMasterKey, "")
	os.Unsetenv(crypto.EnvMasterKey)
	cfg := config.Default(t.TempDir())
	kc := &keychain.Mem{}

	// First run: no DB, no key -> created and stored.
	k1, src, err := ResolveMasterKey(cfg, kc)
	if err != nil || src != KeyCreated {
		t.Fatalf("first run: %v %v", src, err)
	}
	// Next run: read back from the keychain.
	k2, src, err := ResolveMasterKey(cfg, kc)
	if err != nil || src != KeyFromKeychain || k1 != k2 {
		t.Fatalf("second run: %v %v same=%v", src, err, k1 == k2)
	}

	// Existing DB but empty keychain -> refuse to invent a key.
	os.MkdirAll(filepath.Dir(cfg.DBPath), 0o700)
	os.WriteFile(cfg.DBPath, []byte("x"), 0o600)
	if _, _, err := ResolveMasterKey(cfg, &keychain.Mem{}); err == nil {
		t.Fatal("an existing DB without its key must not get a new key")
	}

	// Garbage in the keychain is reported, not used.
	bad := &keychain.Mem{}
	bad.Set(KeychainService, keychainAccount(), "not-a-key")
	if _, _, err := ResolveMasterKey(cfg, bad); err == nil {
		t.Fatal("an invalid keychain value must fail")
	}

	// The environment wins.
	t.Setenv(crypto.EnvMasterKey, k1.Base64())
	k3, src, err := ResolveMasterKey(cfg, &keychain.Mem{})
	if err != nil || src != KeyFromEnv || k3 != k1 {
		t.Fatalf("env: %v %v", src, err)
	}
}
