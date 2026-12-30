package main

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
	_ "modernc.org/sqlite"
)

const hostPrefix = "ADE CLI - "
const hubTimeout = 12 * time.Second

var deviceID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
var enrollmentCode = regexp.MustCompile(`^[A-Z0-9-]{8,12}$`)

func stateDirectory() (string, error) {
	if dir := os.Getenv("ADE_CLI_STATE_DIR"); dir != "" {
		return filepath.Abs(dir)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	switch runtime.GOOS {
	case "windows":
		return filepath.Join(first(os.Getenv("LOCALAPPDATA"), home), "MoonerADE CLI"), nil
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "MoonerADE CLI"), nil
	default:
		return filepath.Join(first(os.Getenv("XDG_STATE_HOME"), filepath.Join(home, ".local", "state")), "mooner-ade-cli"), nil
	}
}

func first(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}

func originOf(u *url.URL) string {
	host := strings.ToLower(u.Host)
	if u.Scheme == "https" && u.Port() == "443" || u.Scheme == "http" && u.Port() == "80" {
		host = strings.TrimSuffix(host, ":"+u.Port())
	}
	return u.Scheme + "://" + host
}

func hubOrigin() (string, error) {
	u, err := url.Parse(first(os.Getenv("ADE_HUB_URL"), "https://ade-hub.mooner510.kr"))
	if err == nil && u.Hostname() != "" && u.User == nil && (u.Path == "" || u.EscapedPath() == "/") &&
		u.RawQuery == "" && !u.ForceQuery && u.Fragment == "" {
		host := strings.ToLower(u.Hostname())
		if u.Scheme == "https" || u.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1") {
			return originOf(u), nil
		}
	}
	return "", errors.New("Hub must be an HTTPS origin (HTTP is supported on loopback for development)")
}

func openDB(dir, name, schema string, busyMS int) (*sql.DB, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	info, err := os.Stat(dir)
	if err != nil {
		return nil, err
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("the ADE CLI state directory must be private (mode 0700)")
	}
	path := filepath.Join(dir, name+".sqlite")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	if runtime.GOOS != "windows" {
		err = file.Chmod(0600)
	}
	closeErr := file.Close()
	if err = errors.Join(err, closeErr); err != nil {
		return nil, err
	}
	path, err = filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	uriPath := filepath.ToSlash(path)
	if !strings.HasPrefix(uriPath, "/") {
		uriPath = "/" + uriPath
	}
	u := url.URL{Scheme: "file", Path: uriPath, RawQuery: fmt.Sprintf("_txlock=immediate&_pragma=secure_delete(ON)&_pragma=busy_timeout(%d)", busyMS)}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

type sqlStore interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func transaction[T any](ctx context.Context, db *sql.DB, work func(*sql.Tx) (T, error)) (T, error) {
	var zero T
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return zero, err
	}
	defer tx.Rollback()
	value, err := work(tx)
	if err != nil {
		return zero, err
	}
	if err := tx.Commit(); err != nil {
		return zero, err
	}
	return value, nil
}

type session struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Account string `json:"account"`
	Key     []byte `json:"key"`
	Access  string `json:"access"`
	Refresh string `json:"refresh"`
	Expires int64  `json:"expires"`
}

type hub struct {
	db           *sql.DB
	origin, role string
}

type statusError struct {
	status  int
	message string
}

func (e statusError) Error() string { return e.message }
func statusOf(err error) int {
	var status statusError
	if errors.As(err, &status) {
		return status.status
	}
	return 0
}

func newHub(origin, dir, role string) (*hub, error) {
	db, err := openDB(dir, role, "CREATE TABLE IF NOT EXISTS login (origin TEXT PRIMARY KEY, session TEXT NOT NULL)", 24000)
	if err != nil {
		return nil, err
	}
	return &hub{db, origin, role}, nil
}

func (h *hub) signedOut() error {
	action := "ade login"
	if h.role == "host" {
		action += " --host"
	}
	return statusError{401, "sign in to the Hub with " + action}
}

func (h *hub) get(ctx context.Context, db sqlStore) (session, error) {
	var saved string
	err := db.QueryRowContext(ctx, "SELECT session FROM login WHERE origin = ?", h.origin).Scan(&saved)
	if errors.Is(err, sql.ErrNoRows) {
		return session{}, h.signedOut()
	}
	if err != nil {
		return session{}, err
	}
	var s session
	if json.Unmarshal([]byte(saved), &s) != nil || !deviceID.MatchString(s.ID) || len(s.Key) != 32 || s.Access == "" || s.Refresh == "" {
		return session{}, errors.New("invalid ADE CLI login state")
	}
	return s, nil
}

func (h *hub) save(ctx context.Context, db sqlStore, s session) error {
	data, err := json.Marshal(s)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, "INSERT OR REPLACE INTO login (origin, session) VALUES (?, ?)", h.origin, string(data))
	return err
}

func (h *hub) clear(ctx context.Context, db sqlStore) error {
	_, err := db.ExecContext(ctx, "DELETE FROM login WHERE origin = ?", h.origin)
	return err
}

var hubHTTP = &http.Client{
	Timeout:       hubTimeout,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (h *hub) http(ctx context.Context, method, path, token string, body, target any) error {
	var data io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		data = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, h.origin+path, data)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "MoonerADE-CLI")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := hubHTTP.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("could not reach the Hub")
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return statusError{res.StatusCode, fmt.Sprintf("Hub request failed (HTTP %d)", res.StatusCode)}
	}
	if target != nil && res.StatusCode != 204 {
		return json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(target)
	}
	return nil
}

type tokens struct {
	Access  string  `json:"accessToken"`
	Refresh string  `json:"refreshToken"`
	Expires float64 `json:"accessExpiresIn"`
}

func (t tokens) apply(s *session) error {
	if t.Access == "" || t.Refresh == "" || t.Expires <= 0 || t.Expires > 1e9 {
		return errors.New("the Hub returned an invalid login")
	}
	s.Access, s.Refresh, s.Expires = t.Access, t.Refresh, time.Now().UnixMilli()+int64(t.Expires*1000)
	return nil
}

func (h *hub) access(ctx context.Context, rejected string) (session, error) {
	s, err := h.get(ctx, h.db)
	if err != nil || s.Access != rejected && s.Expires-time.Now().UnixMilli() > 60000 {
		return s, err
	}
	ctx = context.WithoutCancel(ctx)
	s, err = transaction(ctx, h.db, func(tx *sql.Tx) (session, error) {
		s, err := h.get(ctx, tx)
		if err != nil || s.Access != rejected && s.Expires-time.Now().UnixMilli() > 60000 {
			return s, err
		}
		// The Hub rotates the refresh token. Finish persisting it even if the caller cancels.
		var t tokens
		err = h.http(ctx, "POST", "/v1/token/refresh", "", map[string]string{"refreshToken": s.Refresh}, &t)
		switch statusOf(err) {
		case 401, 403:
			return session{}, h.clear(ctx, tx)
		}
		if err != nil {
			return session{}, err
		}
		if err := t.apply(&s); err != nil {
			return session{}, err
		}
		return s, h.save(ctx, tx, s)
	})
	if err == nil && s.ID == "" {
		err = h.signedOut()
	}
	return s, err
}

func waitFor(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (h *hub) login(ctx context.Context, requested string) (session, error) {
	if s, err := h.get(ctx, h.db); statusOf(err) != 401 {
		if err != nil {
			return s, err
		}
		return h.access(ctx, "")
	}
	key, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return session{}, err
	}
	kind, prefix := "desktop", "ADE CLI client - "
	if h.role == "host" {
		kind, prefix = "host", hostPrefix
	}
	hostname, _ := os.Hostname()
	label := strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.In(r, unicode.Latin, unicode.Hangul, unicode.Number) || strings.ContainsRune(" ._-", r) {
			return r
		}
		return -1
	}, norm.NFKC.String(first(requested, hostname))))
	if chars := []rune(label); len(chars) > 42 {
		label = string(chars[:42])
	}
	name := prefix + first(label, "PC")
	var start struct {
		VerifyURL string
		UserCode  string
		EnrollID  string
		PollToken string
		Interval  float64
		ExpiresIn float64
	}
	err = h.http(ctx, "POST", "/v1/enroll/start", "", map[string]any{
		"kind": kind, "name": name, "platform": runtime.GOOS, "key": key.PublicKey().Bytes(),
	}, &start)
	if err != nil {
		return session{}, err
	}
	verify, err := url.Parse(start.VerifyURL)
	if err != nil || originOf(verify) != h.origin || verify.User != nil || verify.EscapedPath() != "/enroll" ||
		!enrollmentCode.MatchString(start.UserCode) || !deviceID.MatchString(start.EnrollID) || start.PollToken == "" ||
		start.ExpiresIn <= 0 || start.Interval > 900 {
		return session{}, errors.New("the Hub returned an invalid enrollment")
	}
	fmt.Fprintf(os.Stderr, "Open %s\nSign in to your Hub account and approve code %s.\n", verify, start.UserCode)
	expire, cancel := context.WithTimeout(ctx, time.Duration(min(900, start.ExpiresIn)*float64(time.Second)))
	defer cancel()
	for {
		if err := waitFor(expire, time.Duration(max(1, start.Interval)*float64(time.Second))); err != nil {
			return session{}, errors.New("Hub enrollment ended. Sign in again")
		}
		var response struct {
			tokens
			Status  string
			Device  struct{ ID string }
			Account struct{ Name *string }
		}
		err := h.http(expire, "POST", "/v1/enroll/poll", "", map[string]string{
			"enrollId": start.EnrollID, "pollToken": start.PollToken,
		}, &response)
		if statusOf(err) == 429 {
			if err := waitFor(expire, 5*time.Second); err != nil {
				return session{}, err
			}
			continue
		}
		if err != nil {
			return session{}, err
		}
		if response.Status == "pending" {
			continue
		}
		if response.Status != "approved" || !deviceID.MatchString(response.Device.ID) || response.Account.Name == nil {
			return session{}, errors.New("the Hub returned an invalid device registration")
		}
		s := session{ID: response.Device.ID, Name: name, Account: *response.Account.Name, Key: key.Bytes()}
		if err := response.tokens.apply(&s); err != nil {
			return session{}, err
		}
		saved, err := transaction(ctx, h.db, func(tx *sql.Tx) (session, error) {
			existing, err := h.get(ctx, tx)
			if statusOf(err) != 401 {
				return existing, err
			}
			return s, h.save(ctx, tx, s)
		})
		if err != nil || saved.ID != s.ID {
			revokeErr := h.http(context.WithoutCancel(ctx), "DELETE", "/v1/me", s.Access, nil, nil)
			return saved, errors.Join(err, revokeErr)
		}
		return saved, nil
	}
}

func (h *hub) logout(ctx context.Context) error {
	if _, err := h.access(ctx, ""); err != nil && statusOf(err) != 401 {
		return err
	}
	_, err := transaction(ctx, h.db, func(tx *sql.Tx) (bool, error) {
		s, err := h.get(ctx, tx)
		if statusOf(err) == 401 {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		err = h.http(ctx, "DELETE", "/v1/me", s.Access, nil, nil)
		if err != nil && statusOf(err) != 401 {
			return false, err
		}
		return true, h.clear(ctx, tx)
	})
	return err
}
