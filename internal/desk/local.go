package desk

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/secret"
)

// Without Argus the centre works from a settings file the user picks and a
// Jira token typed into the app (kept in the system's credential store).
// What Argus shares with the team (holidays, the team calendar, avatars and
// where one is, its notices) is left out until Argus is connected.

// localCopy is where the picked settings are kept, so the centre still opens
// when the original file is moved.
func localCopy() (string, error) {
	dir, err := secret.Dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "local-config.yaml"), nil
}

// restoreLocal opens with the settings kept from last time.
func (a *App) restoreLocal() {
	a.mu.Lock()
	path := a.prefs.ConfigPath
	a.mu.Unlock()
	var cfg *config.Config
	var err error
	if kept, kerr := localCopy(); kerr == nil {
		cfg, err = config.Load(kept)
	}
	if cfg == nil {
		cfg, err = config.Load(path)
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err != nil {
		a.cfgError = fmt.Sprintf("설정 파일을 읽지 못했습니다: %v", err)
		a.note("설정 파일 읽기 실패: %v", err)
		return
	}
	a.cfg, a.cfgError = cfg, ""
}

// UseConfigFile reads a settings file for working without Argus, and keeps
// a copy of it. With a Jira sign-in already, the centre is read again.
func (a *App) UseConfigFile(path string) (*AppState, error) {
	a.mu.Lock()
	server := a.prefs.Server
	a.mu.Unlock()
	if server != "" {
		return nil, errors.New("Argus에 연결되어 있어 설정은 Argus에서 받습니다. Argus 연결을 끊은 뒤 파일을 고르세요")
	}
	path = strings.TrimSpace(path)
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("설정 파일을 열 수 없습니다: %w", err)
	}
	cfg, err := config.Parse(b)
	if err != nil {
		return nil, fmt.Errorf("설정 파일을 쓸 수 없습니다: %w", err)
	}
	if kept, err := localCopy(); err == nil {
		_ = os.WriteFile(kept, b, 0o600)
	}
	a.mu.Lock()
	a.cfg, a.cfgError, a.cfgFallback = cfg, "", false
	a.prefs.ConfigPath = path
	_ = secret.SavePrefs(a.prefs)
	signedIn := a.client != nil && a.me != nil
	a.mu.Unlock()
	a.note("설정 파일 사용: %s (버전 %s)", filepath.Base(path), cfg.Version)
	if signedIn {
		a.startPolling()
	}
	return a.State(), nil
}

// SignInJira signs in to Jira with a token typed into the app, for working
// without Argus. site "" is the settings' site.
func (a *App) SignInJira(site, email, token string) (*AppState, error) {
	a.mu.Lock()
	cfg, server := a.cfg, a.prefs.Server
	a.mu.Unlock()
	if server != "" {
		return nil, errors.New("Argus에 연결되어 있어 Jira 연결은 Argus에 등록한 것을 씁니다")
	}
	if cfg == nil {
		return nil, errors.New("먼저 설정 파일을 고르세요")
	}
	site, email, token = strings.TrimSpace(site), strings.TrimSpace(email), strings.TrimSpace(token)
	if site == "" {
		site = cfg.Site
	}
	if site == "" || email == "" || token == "" {
		return nil, errors.New("Jira 주소, 이메일, API 토큰을 모두 입력하세요")
	}
	if err := a.signIn(site, email, token); err != nil {
		return nil, err
	}
	if err := secret.SaveToken(site, email, token); err != nil {
		a.note("Jira 토큰을 자격 증명 저장소에 보관하지 못함: %v", err)
	}
	a.mu.Lock()
	a.prefs.Site, a.prefs.Email = site, email
	_ = secret.SavePrefs(a.prefs)
	a.mu.Unlock()
	return a.State(), nil
}

// logoutLocal forgets the Jira token typed in; the settings file stays, so
// the first page asks for the token only.
func (a *App) logoutLocal() {
	a.mu.Lock()
	if a.stopPolling != nil {
		a.stopPolling()
		a.stopPolling = nil
	}
	site, email := a.prefs.Site, a.prefs.Email
	a.client, a.me, a.engine, a.authError = nil, nil, nil, ""
	a.prefs.Site, a.prefs.Email = "", ""
	_ = secret.SavePrefs(a.prefs)
	a.mu.Unlock()
	_ = secret.DeleteToken(site, email)
}

// ForgetConfigFile leaves the settings file: the first page asks again how to start.
func (a *App) ForgetConfigFile() (*AppState, error) {
	a.logoutLocal()
	a.mu.Lock()
	a.cfg, a.cfgError, a.cfgFallback = nil, "", false
	a.prefs.ConfigPath = ""
	_ = secret.SavePrefs(a.prefs)
	a.mu.Unlock()
	if kept, err := localCopy(); err == nil {
		_ = os.Remove(kept)
	}
	return a.State(), nil
}
