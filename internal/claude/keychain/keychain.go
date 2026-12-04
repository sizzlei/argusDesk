// Package keychain stores secrets in the OS credential store (the macOS
// keychain, the Windows credential manager), through the same keyring
// library the rest of ArgusDesk uses.
package keychain

import (
	"errors"

	"github.com/zalando/go-keyring"
)

// ErrNotFound means no secret is stored under the name.
var ErrNotFound = errors.New("keychain: not found")

// ErrUnsupported means this OS has no keychain backend.
var ErrUnsupported = errors.New("keychain: not supported on this OS")

// Store reads and writes one secret by service and account.
type Store interface {
	Get(service, account string) (string, error)
	Set(service, account, secret string) error
}

// Mem is an in-memory Store for tests.
type Mem struct{ m map[string]string }

func (s *Mem) Get(service, account string) (string, error) {
	v, ok := s.m[service+"\x00"+account]
	if !ok {
		return "", ErrNotFound
	}
	return v, nil
}

func (s *Mem) Set(service, account, secret string) error {
	if s.m == nil {
		s.m = map[string]string{}
	}
	s.m[service+"\x00"+account] = secret
	return nil
}

// System returns the OS credential store.
func System() Store { return osStore{} }

type osStore struct{}

func (osStore) Get(service, account string) (string, error) {
	v, err := keyring.Get(service, account)
	if errors.Is(err, keyring.ErrNotFound) {
		return "", ErrNotFound
	}
	return v, err
}

func (osStore) Set(service, account, secret string) error {
	return keyring.Set(service, account, secret)
}
