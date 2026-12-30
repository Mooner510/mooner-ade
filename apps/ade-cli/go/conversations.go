package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

const textLimit = 4000
const schema = `
CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, provider TEXT NOT NULL, id TEXT NOT NULL,
  direction TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL,
  replyTo TEXT, UNIQUE(scope, provider, id), UNIQUE(scope, provider, replyTo)
);
CREATE INDEX IF NOT EXISTS conversation_log ON messages(scope, provider, seq);
CREATE TABLE IF NOT EXISTS code_sessions (scope TEXT PRIMARY KEY, id TEXT NOT NULL);
`

var messageID = regexp.MustCompile(`(?i)^[0-9a-f-]{36}$`)

type conversations struct {
	db    *sql.DB
	scope string
}

func openConversations(dir, scope string) (*conversations, error) {
	db, err := openDB(dir, "conversations", schema, 1000)
	if err != nil {
		return nil, err
	}
	return &conversations{db, scope}, nil
}

func validateText(value string, limit int, empty bool) (string, error) {
	value = strings.TrimSpace(strings.ReplaceAll(value, "\r\n", "\n"))
	if (!empty && value == "") || len(value) > limit || strings.ContainsFunc(value, func(r rune) bool {
		return r < 32 && r != '\n' && r != '\t' || r == 127
	}) {
		return "", errors.New("text is empty, too long, or contains unsupported control characters")
	}
	return value, nil
}

func validateProvider(kind string) error {
	if kind != "desktop" && kind != "code" {
		return errors.New("choose Claude Desktop or Claude Code")
	}
	return nil
}

type profile struct {
	Alias  string `json:"alias"`
	Note   string `json:"note"`
	Memory string `json:"memory"`
}

type profileEdit struct {
	Alias  json.RawMessage `json:"alias"`
	Note   json.RawMessage `json:"note"`
	Memory json.RawMessage `json:"memory"`
}

func getProfile(ctx context.Context, db sqlStore) (profile, error) {
	var p profile
	err := db.QueryRowContext(ctx, `
SELECT COALESCE((SELECT value FROM profile WHERE key = 'alias'), ''),
       COALESCE((SELECT value FROM profile WHERE key = 'note'), ''),
       COALESCE((SELECT value FROM profile WHERE key = 'memory'), '')`).Scan(&p.Alias, &p.Note, &p.Memory)
	return p, err
}

func (c *conversations) setProfile(ctx context.Context, edit profileEdit) (profile, error) {
	fields := []struct {
		key   string
		value json.RawMessage
		limit int
	}{
		{"alias", edit.Alias, 120}, {"note", edit.Note, 2000}, {"memory", edit.Memory, 4000},
	}
	return transaction(ctx, c.db, func(tx *sql.Tx) (profile, error) {
		for _, field := range fields {
			if field.value == nil {
				continue
			}
			var value *string
			if err := json.Unmarshal(field.value, &value); err != nil || value == nil {
				return profile{}, errors.New("expected text")
			}
			text, err := validateText(*value, field.limit, true)
			if err != nil {
				return profile{}, err
			}
			if field.key == "alias" && strings.ContainsAny(text, "\t\n") {
				return profile{}, errors.New("alias must be one line")
			}
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO profile (key, value) VALUES (?, ?)", field.key, text); err != nil {
				return profile{}, err
			}
		}
		return getProfile(ctx, tx)
	})
}

type message struct {
	Seq       int64   `json:"seq"`
	ID        string  `json:"id"`
	Direction string  `json:"direction"`
	Text      string  `json:"text"`
	State     string  `json:"state"`
	ReplyTo   *string `json:"replyTo"`
}

const messageSelect = "SELECT seq, id, direction, text, state, replyTo FROM messages WHERE scope = ? AND provider = ?"

func scanMessage(row interface{ Scan(...any) error }) (message, error) {
	var m message
	err := row.Scan(&m.Seq, &m.ID, &m.Direction, &m.Text, &m.State, &m.ReplyTo)
	return m, err
}

func (c *conversations) row(ctx context.Context, db sqlStore, kind, id string) (message, error) {
	return scanMessage(db.QueryRowContext(ctx, messageSelect+" AND id = ?", c.scope, kind, id))
}

func (c *conversations) insert(ctx context.Context, db sqlStore, kind, id, direction, text, state string, replyTo any) error {
	_, err := db.ExecContext(ctx, `
INSERT INTO messages (scope, provider, id, direction, text, state, updated, replyTo)
VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(scope, provider, id) DO NOTHING`,
		c.scope, kind, id, direction, text, state, time.Now().UnixMilli(), replyTo)
	return err
}

func (c *conversations) setState(ctx context.Context, db sqlStore, kind, id, state string) error {
	_, err := db.ExecContext(ctx, "UPDATE messages SET state = ?, updated = ? WHERE scope = ? AND provider = ? AND id = ?",
		state, time.Now().UnixMilli(), c.scope, kind, id)
	return err
}

type conversationPage struct {
	More     bool      `json:"more"`
	Messages []message `json:"messages"`
}

func (c *conversations) list(ctx context.Context, kind string, before int64) (conversationPage, error) {
	if err := validateProvider(kind); err != nil {
		return conversationPage{}, err
	}
	rows, err := c.db.QueryContext(ctx, messageSelect+" AND seq < ? ORDER BY seq DESC LIMIT 5", c.scope, kind, before)
	if err != nil {
		return conversationPage{}, err
	}
	defer rows.Close()
	items := make([]message, 0, 5)
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return conversationPage{}, err
		}
		items = append(items, m)
	}
	more := len(items) > 4
	if more {
		items = items[:4]
	}
	slices.Reverse(items)
	return conversationPage{more, items}, rows.Err()
}

func (c *conversations) send(ctx context.Context, kind, id, body string) (message, error) {
	if err := validateProvider(kind); err != nil {
		return message{}, err
	}
	if !messageID.MatchString(id) {
		return message{}, errors.New("invalid message ID")
	}
	text, err := validateText(body, textLimit, false)
	if err != nil {
		return message{}, err
	}
	return transaction(ctx, c.db, func(tx *sql.Tx) (message, error) {
		if err := c.insert(ctx, tx, kind, id, "in", text, "pending", nil); err != nil {
			return message{}, err
		}
		m, err := c.row(ctx, tx, kind, id)
		if err == nil && (m.Direction != "in" || m.Text != text) {
			err = errors.New("this message ID is already in use")
		}
		return m, err
	})
}

func (c *conversations) reply(ctx context.Context, kind, id, body, codeSession string) (message, error) {
	if !messageID.MatchString(id) {
		return message{}, errors.New("invalid message ID")
	}
	text, err := validateText(body, textLimit, false)
	if err != nil {
		return message{}, err
	}
	return transaction(ctx, c.db, func(tx *sql.Tx) (message, error) {
		target, err := c.row(ctx, tx, kind, id)
		if errors.Is(err, sql.ErrNoRows) || err == nil && target.Direction != "in" {
			return message{}, errors.New("this message is no longer available")
		}
		if err != nil {
			return message{}, err
		}
		m, err := scanMessage(tx.QueryRowContext(ctx, messageSelect+" AND replyTo = ?", c.scope, kind, id))
		if !errors.Is(err, sql.ErrNoRows) {
			return m, err
		}
		if kind == "code" && target.State != "running" {
			return message{}, errors.New("Claude Code is no longer processing this message")
		}
		replyID := uuid.NewString()
		if err := c.insert(ctx, tx, kind, replyID, "out", text, "done", id); err != nil {
			return message{}, err
		}
		if codeSession != "" {
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO code_sessions (scope, id) VALUES (?, ?)", c.scope, codeSession); err != nil {
				return message{}, err
			}
		}
		if err := c.setState(ctx, tx, kind, id, "done"); err != nil {
			return message{}, err
		}
		return c.row(ctx, tx, kind, replyID)
	})
}

type inboxMessage struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

func (c *conversations) inbox(ctx context.Context) ([]inboxMessage, error) {
	rows, err := c.db.QueryContext(ctx, `SELECT id, text FROM messages WHERE scope = ? AND provider = 'desktop'
AND direction = 'in' AND state = 'pending' ORDER BY seq LIMIT 4`, c.scope)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]inboxMessage, 0, 4)
	for rows.Next() {
		var item inboxMessage
		if err := rows.Scan(&item.ID, &item.Text); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (c *conversations) desktopSend(ctx context.Context, body string) (message, error) {
	text, err := validateText(body, textLimit, false)
	if err != nil {
		return message{}, err
	}
	id := uuid.NewString()
	if err := c.insert(ctx, c.db, "desktop", id, "out", text, "done", nil); err != nil {
		return message{}, err
	}
	return c.row(ctx, c.db, "desktop", id)
}

type codeTask struct {
	ID, Text, Session string
}

func (c *conversations) claimCode(ctx context.Context) (codeTask, error) {
	return transaction(ctx, c.db, func(tx *sql.Tx) (codeTask, error) {
		now := time.Now()
		_, err := tx.ExecContext(ctx, `UPDATE messages SET state = 'failed', updated = ? WHERE scope = ? AND provider = 'code'
AND state = 'running' AND updated < ?`, now.UnixMilli(), c.scope, now.Add(-6*time.Minute).UnixMilli())
		if err != nil {
			return codeTask{}, err
		}
		var task codeTask
		err = tx.QueryRowContext(ctx, `SELECT id, text, COALESCE((SELECT id FROM code_sessions WHERE scope = ?), '')
FROM messages WHERE scope = ? AND provider = 'code' AND state = 'pending'
AND NOT EXISTS (SELECT 1 FROM messages WHERE scope = ? AND provider = 'code' AND state = 'running')
ORDER BY seq LIMIT 1`, c.scope, c.scope, c.scope).Scan(&task.ID, &task.Text, &task.Session)
		if errors.Is(err, sql.ErrNoRows) {
			return codeTask{}, nil
		}
		if err != nil {
			return codeTask{}, err
		}
		return task, c.setState(ctx, tx, "code", task.ID, "running")
	})
}
