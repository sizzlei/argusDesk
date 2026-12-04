package crypto

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"testing"
)

func mustKey(t *testing.T) Key {
	t.Helper()
	k, err := NewKey()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestSealOpenRoundTrip(t *testing.T) {
	k := mustKey(t)
	msg := []byte("payment는 idx_created_at만 탑니다")
	ct, err := Seal(k, msg, []byte("msg_01"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(ct, msg) {
		t.Fatal("ciphertext contains plaintext")
	}
	pt, err := Open(k, ct, []byte("msg_01"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(pt, msg) {
		t.Fatalf("got %q", pt)
	}
}

func TestOpenRejectsTamperWrongAADWrongKey(t *testing.T) {
	k := mustKey(t)
	ct, _ := Seal(k, []byte("secret"), []byte("a"))

	tampered := append([]byte(nil), ct...)
	tampered[len(tampered)-1] ^= 1
	if _, err := Open(k, tampered, []byte("a")); !errors.Is(err, ErrCiphertext) {
		t.Fatalf("tamper: err = %v", err)
	}
	if _, err := Open(k, ct, []byte("b")); !errors.Is(err, ErrCiphertext) {
		t.Fatalf("aad: err = %v", err)
	}
	if _, err := Open(mustKey(t), ct, []byte("a")); !errors.Is(err, ErrCiphertext) {
		t.Fatalf("key: err = %v", err)
	}
	if _, err := Open(k, []byte{1, 2, 3}, nil); !errors.Is(err, ErrCiphertext) {
		t.Fatalf("short: err = %v", err)
	}
}

func TestNonceIsRandom(t *testing.T) {
	k := mustKey(t)
	a, _ := Seal(k, []byte("same"), nil)
	b, _ := Seal(k, []byte("same"), nil)
	if bytes.Equal(a, b) {
		t.Fatal("two seals of the same plaintext must differ")
	}
}

func TestWrapUnwrap(t *testing.T) {
	master, data := mustKey(t), mustKey(t)
	w, err := WrapKey(master, data, []byte("dk_1"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := UnwrapKey(master, w, []byte("dk_1"))
	if err != nil || got != data {
		t.Fatalf("unwrap failed: %v", err)
	}
	if _, err := UnwrapKey(master, w, []byte("dk_2")); err == nil {
		t.Fatal("wrapped key moved to another id must fail")
	}
}

func TestKeyFromBase64(t *testing.T) {
	k := mustKey(t)
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawURLEncoding} {
		got, err := KeyFromBase64(enc.EncodeToString(k[:]))
		if err != nil || got != k {
			t.Fatalf("decode failed: %v", err)
		}
	}
	if _, err := KeyFromBase64(base64.StdEncoding.EncodeToString([]byte("short"))); !errors.Is(err, ErrKeySize) {
		t.Fatalf("err = %v, want ErrKeySize", err)
	}
}

func TestKeyNeverPrints(t *testing.T) {
	k := mustKey(t)
	if s := fmt.Sprint(k); s != "crypto.Key(redacted)" {
		t.Fatalf("key printed as %q", s)
	}
}

func TestMasterKeyFromEnv(t *testing.T) {
	t.Setenv(EnvMasterKey, "")
	if _, err := MasterKeyFromEnv(); err == nil {
		t.Fatal("expected error when unset")
	}
	k := mustKey(t)
	t.Setenv(EnvMasterKey, base64.StdEncoding.EncodeToString(k[:]))
	got, err := MasterKeyFromEnv()
	if err != nil || got != k {
		t.Fatalf("env key: %v", err)
	}
}
