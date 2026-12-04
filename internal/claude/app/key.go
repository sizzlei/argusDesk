package app

import (
	"errors"
	"fmt"
	"os"
	"os/user"

	"github.com/sizzlei/argusDesk/internal/claude/config"
	"github.com/sizzlei/argusDesk/internal/claude/crypto"
	"github.com/sizzlei/argusDesk/internal/claude/keychain"
)

// KeychainService is the keychain item that holds the master key.
const KeychainService = "argusdesk-claude-data-key"

// KeySource says where the master key came from.
type KeySource string

const (
	KeyFromEnv      KeySource = "env"      // ARGUSDESK_CLAUDE_DATA_KEY
	KeyFromKeychain KeySource = "keychain" // existing keychain item
	KeyCreated      KeySource = "created"  // first run: generated and stored
)

func keychainAccount() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	return "argusdesk"
}

// ResolveMasterKey finds the master key: the environment variable wins,
// then the keychain. On a first run (no database yet) it creates a key and
// stores it in the keychain. With an existing database and no key it stops
// with instructions instead of creating a key that cannot open the data.
func ResolveMasterKey(cfg config.Config, kc keychain.Store) (crypto.Key, KeySource, error) {
	if os.Getenv(crypto.EnvMasterKey) != "" {
		k, err := crypto.MasterKeyFromEnv()
		return k, KeyFromEnv, err
	}
	acct := keychainAccount()
	v, err := kc.Get(KeychainService, acct)
	switch {
	case err == nil:
		k, err := crypto.KeyFromBase64(v)
		if err != nil {
			return crypto.Key{}, KeyFromKeychain, fmt.Errorf("키체인의 %s 값이 올바른 키가 아닙니다: %w", KeychainService, err)
		}
		return k, KeyFromKeychain, nil
	case errors.Is(err, keychain.ErrNotFound):
	default:
		return crypto.Key{}, "", fmt.Errorf("키체인을 읽지 못했습니다 (%v). %s를 직접 설정해도 됩니다", err, crypto.EnvMasterKey)
	}

	if _, err := os.Stat(cfg.DBPath); err == nil {
		return crypto.Key{}, "", fmt.Errorf("기존 DB(%s)를 열 키가 키체인에 없습니다. 예전 키를 %s로 설정하거나 키체인 %q 항목에 넣어 주세요. 키를 잃어버렸다면 DB를 옮겨 두고 새로 시작해야 합니다", cfg.DBPath, crypto.EnvMasterKey, KeychainService)
	}
	k, err := crypto.NewKey()
	if err != nil {
		return crypto.Key{}, "", err
	}
	if err := kc.Set(KeychainService, acct, k.Base64()); err != nil {
		return crypto.Key{}, "", fmt.Errorf("새 키를 키체인에 저장하지 못했습니다: %w", err)
	}
	return k, KeyCreated, nil
}
