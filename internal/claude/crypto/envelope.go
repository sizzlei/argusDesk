// Package crypto implements envelope encryption for message bodies and
// event payloads.
//
// A master key (32 bytes, from the OS keychain; Phase 0 reads it from the
// ARGUSDESK_CLAUDE_DATA_KEY environment variable) wraps one data key per project.
// Data keys encrypt bodies with AES-256-GCM. The record ID is bound as
// additional authenticated data so a ciphertext cannot be moved to another
// row without failing to decrypt.
package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"strings"
)

// KeySize is the size of master and data keys (AES-256).
const KeySize = 32

const formatV1 byte = 1

// EnvMasterKey is the Phase 0 source of the master key.
const EnvMasterKey = "ARGUSDESK_CLAUDE_DATA_KEY"

var (
	ErrKeySize    = errors.New("crypto: key must be 32 bytes")
	ErrCiphertext = errors.New("crypto: ciphertext is malformed or was tampered with")
)

// Key is a 32-byte AES key. Do not log it.
type Key [KeySize]byte

// String hides the key material if a Key is ever formatted.
func (Key) String() string { return "crypto.Key(redacted)" }

// NewKey returns a random key.
func NewKey() (Key, error) {
	var k Key
	_, err := rand.Read(k[:])
	return k, err
}

// Base64 encodes the key for storage in the OS keychain. Never log it.
func (k Key) Base64() string { return base64.StdEncoding.EncodeToString(k[:]) }

// KeyFromBase64 parses a base64 (std or URL, padded or not) 32-byte key.
func KeyFromBase64(s string) (Key, error) {
	s = strings.TrimSpace(s)
	var k Key
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		b, err := enc.DecodeString(s)
		if err == nil {
			if len(b) != KeySize {
				return k, ErrKeySize
			}
			copy(k[:], b)
			return k, nil
		}
	}
	return k, errors.New("crypto: key is not valid base64")
}

// MasterKeyFromEnv reads the master key from ARGUSDESK_CLAUDE_DATA_KEY.
func MasterKeyFromEnv() (Key, error) {
	v := os.Getenv(EnvMasterKey)
	if v == "" {
		return Key{}, fmt.Errorf("crypto: %s is not set (generate one with: openssl rand -base64 32)", EnvMasterKey)
	}
	return KeyFromBase64(v)
}

// Seal encrypts plaintext with key, binding aad (use the record ID).
// Output layout: version(1) | nonce(12) | ciphertext+tag.
func Seal(key Key, plaintext, aad []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	out := make([]byte, 1+gcm.NonceSize(), 1+gcm.NonceSize()+len(plaintext)+gcm.Overhead())
	out[0] = formatV1
	if _, err := rand.Read(out[1 : 1+gcm.NonceSize()]); err != nil {
		return nil, err
	}
	return gcm.Seal(out, out[1:1+gcm.NonceSize()], plaintext, aad), nil
}

// Open decrypts data produced by Seal with the same key and aad.
func Open(key Key, data, aad []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	ns := gcm.NonceSize()
	if len(data) < 1+ns+gcm.Overhead() || data[0] != formatV1 {
		return nil, ErrCiphertext
	}
	pt, err := gcm.Open(nil, data[1:1+ns], data[1+ns:], aad)
	if err != nil {
		return nil, ErrCiphertext
	}
	return pt, nil
}

// WrapKey encrypts a data key with the master key. aad should be the
// data key's ID so wrapped keys cannot be swapped between rows.
func WrapKey(master, data Key, aad []byte) ([]byte, error) {
	return Seal(master, data[:], aad)
}

// UnwrapKey reverses WrapKey.
func UnwrapKey(master Key, wrapped, aad []byte) (Key, error) {
	var k Key
	b, err := Open(master, wrapped, aad)
	if err != nil {
		return k, err
	}
	if len(b) != KeySize {
		return k, ErrKeySize
	}
	copy(k[:], b)
	return k, nil
}

func newGCM(key Key) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
