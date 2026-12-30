package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

type hostRequest struct {
	Op       string          `json:"op"`
	Provider string          `json:"provider"`
	ID       string          `json:"id"`
	Text     string          `json:"text"`
	Before   json.RawMessage `json:"before"`
	profileEdit
}

type hostAccess struct {
	commands bool
	code     atomic.Bool
}

type remoteProfile struct {
	profile
	Commands bool `json:"commands"`
	Code     bool `json:"code"`
}

func handleRequest(ctx context.Context, store *conversations, access *hostAccess, data []byte) (any, error) {
	var request hostRequest
	if json.Unmarshal(data, &request) != nil {
		return nil, errors.New("invalid CLI host request")
	}
	switch request.Op {
	case "alias":
		p, err := getProfile(ctx, store.db)
		return map[string]string{"alias": p.Alias}, err
	case "profile", "profile/save":
		var p profile
		var err error
		if request.Op == "profile" {
			p, err = getProfile(ctx, store.db)
		} else {
			p, err = store.setProfile(ctx, request.profileEdit)
		}
		return remoteProfile{p, access.commands, access.code.Load()}, err
	case "messages":
		before := int64(1<<53 - 1)
		if request.Before != nil && (json.Unmarshal(request.Before, &before) != nil || string(request.Before) == "null" || before < 1 || before > 1<<53-1) {
			return nil, errors.New("invalid message cursor")
		}
		return store.list(ctx, request.Provider, before)
	case "send":
		if request.Provider == "code" && !access.code.Load() {
			return nil, errors.New("Claude Code is disabled on this host")
		}
		return store.send(ctx, request.Provider, request.ID, request.Text)
	default:
		return nil, errors.New("invalid CLI host request")
	}
}

type relayNotice struct {
	Type     string `json:"type"`
	RelayID  string `json:"relayId"`
	Mode     string `json:"mode"`
	DeviceID string `json:"deviceId"`
	Device   struct {
		ID   string `json:"id"`
		Kind string `json:"kind"`
		Key  []byte `json:"key"`
	} `json:"device"`
}

func acceptRelay(ctx context.Context, h *hub, notice relayNotice, store *conversations, access *hostAccess) {
	l, s, err := h.dial(ctx, "/v1/relay/"+notice.RelayID)
	if err != nil {
		return
	}
	defer l.close()
	if store.scope != h.origin+"|"+s.ID {
		return
	}
	c, err := secure(l, false, s, s.ID, notice.Device.ID, notice.Device.Key)
	if err != nil {
		return
	}
	if l.SetReadDeadline(time.Now().Add(15*time.Second)) != nil {
		return
	}
	kind, data, err := c.receive()
	if err != nil || l.SetReadDeadline(time.Time{}) != nil {
		return
	}
	if kind == requestRecord {
		result, err := handleRequest(ctx, store, access, data)
		if err != nil {
			// SQLite errors can contain local database details.
			var sqliteErr interface{ Code() int }
			msg := err.Error()
			if errors.As(err, &sqliteErr) {
				msg = "the host could not complete the request"
			}
			_ = c.send(errorRecord, errorMessage{msg})
		} else {
			_ = c.send(resultRecord, result)
		}
		return
	}
	if !access.commands {
		_ = c.send(errorRecord, errorMessage{"This host accepts messages only."})
		return
	}
	input, err := readCommand(data)
	if err != nil || kind != runRecord {
		_ = c.send(errorRecord, errorMessage{"Invalid command options."})
		return
	}
	runOnHost(ctx, c, input)
}

func relayInput(c *channel, child *childProcess) error {
	eof := false
	for {
		kind, data, err := c.receive()
		if err != nil {
			return err
		}
		switch kind {
		case inputRecord:
			if eof || len(data) > chunk {
				return errors.New("invalid command input")
			}
			// A process may close its input early and continue writing output.
			_, _ = child.input.Write(data)
		case eofRecord:
			if !eof {
				eof = true
				child.eof()
			}
		case resizeRecord:
			var d dimensions
			if json.Unmarshal(data, &d) != nil {
				return errors.New("invalid terminal dimensions")
			}
			if child.resize != nil && d.valid() {
				_ = child.resize(d)
			}
		case pingRecord:
			if err := c.send(pongRecord, nil); err != nil {
				return err
			}
		default:
			return errors.New("invalid command record")
		}
	}
}

type exitStatus struct {
	Code int `json:"code"`
}

func runOnHost(parent context.Context, c *channel, input commandOptions) {
	ctx, cancel := context.WithTimeout(parent, 12*time.Hour)
	defer cancel()
	child, err := launch(input)
	if err != nil {
		log.Printf("Could not start command: %v", err)
		_ = c.send(errorRecord, errorMessage{"The host could not start the command. Check the command and working directory."})
		return
	}
	if child.release != nil {
		defer child.release()
	}
	defer child.input.Close()
	for _, out := range child.output {
		defer out.file.Close()
	}

	streams := make(chan error, len(child.output))
	for _, out := range child.output {
		go func() { streams <- streamOutput(c, out) }()
	}
	inputDone := make(chan error, 1)
	go func() { inputDone <- relayInput(c, child) }()
	exited := make(chan int, 1)
	go func() { exited <- child.wait() }()

	var code int
	remaining := len(child.output)
	for exited != nil || remaining != 0 {
		select {
		case <-ctx.Done():
			child.stop()
			c.l.Close()
			return
		case err := <-inputDone:
			child.stop()
			if ctx.Err() == nil && !errors.Is(err, io.EOF) {
				_ = c.send(errorRecord, errorMessage{"The command was interrupted."})
			}
			return
		case err := <-streams:
			remaining--
			if err != nil {
				child.stop()
				c.l.Close()
				return
			}
		case code = <-exited:
			exited = nil
		}
	}
	_ = c.send(exitRecord, exitStatus{code})
}

func hostControl(ctx context.Context, h *hub, store *conversations, access *hostAccess) error {
	l, s, err := h.dial(ctx, "/v1/host")
	if err != nil {
		return err
	}
	defer l.close()
	if store.scope != h.origin+"|"+s.ID {
		return h.signedOut()
	}
	type job struct {
		device string
		cancel context.CancelFunc
	}
	jobs := make(map[string]job)
	var mu sync.Mutex
	var wg sync.WaitGroup
	life, stop := context.WithCancel(ctx)
	defer func() { stop(); wg.Wait() }()
	var controlMu sync.Mutex
	control := func(data any) error {
		controlMu.Lock()
		defer controlMu.Unlock()
		frame, err := marshal(data)
		if err != nil {
			return err
		}
		return l.write(websocket.TextMessage, frame)
	}
	if err := control(map[string]any{"type": "presence", "gate": "bus", "host": map[string]string{
		"name": s.Name, "platform": runtime.GOOS, "version": wireVersion,
	}}); err != nil {
		return err
	}
	log.Printf("%s is online (%s).", cleanLabel(s.Name), s.ID)
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-life.Done():
				return
			case <-ticker.C:
				if control(map[string]string{"type": "ping"}) != nil {
					l.Close()
					return
				}
			}
		}
	}()
	for {
		if err := l.SetReadDeadline(time.Now().Add(45 * time.Second)); err != nil {
			return err
		}
		kind, data, err := l.ReadMessage()
		if err != nil {
			switch {
			case websocket.IsCloseError(err, 4003):
				return statusError{401, "the Hub revoked this host. Sign in again"}
			case websocket.IsCloseError(err, 4009):
				return statusError{409, "another ade host process connected with this registration"}
			}
			return errors.New("Hub connection closed")
		}
		var notice relayNotice
		if kind != websocket.TextMessage || json.Unmarshal(data, &notice) != nil {
			continue
		}
		if notice.Type == "revoke" {
			mu.Lock()
			for _, job := range jobs {
				if job.device == notice.DeviceID {
					job.cancel()
				}
			}
			mu.Unlock()
			continue
		}
		if notice.Type != "relay/open" || !deviceID.MatchString(notice.RelayID) {
			continue
		}
		mu.Lock()
		_, duplicate := jobs[notice.RelayID]
		reason := ""
		switch {
		case duplicate:
		case notice.Mode != "session" || notice.Device.Kind != "desktop" || !deviceID.MatchString(notice.Device.ID):
			reason = "bad-mode"
		case len(jobs) >= 4:
			reason = "busy"
		default:
			relayCtx, cancel := context.WithCancel(life)
			jobs[notice.RelayID] = job{notice.Device.ID, cancel}
			wg.Go(func() {
				defer cancel()
				defer func() {
					mu.Lock()
					delete(jobs, notice.RelayID)
					mu.Unlock()
				}()
				acceptRelay(relayCtx, h, notice, store, access)
			})
		}
		mu.Unlock()
		if reason != "" {
			// A single writer must serialize presence, heartbeat and rejections.
			if err := control(map[string]string{"type": "relay/reject", "relayId": notice.RelayID, "reason": reason}); err != nil {
				return err
			}
		}
	}
}

func serveHost(ctx context.Context, h *hub, dir string, commands, code bool) error {
	s, err := h.get(ctx, h.db)
	if err != nil {
		return err
	}
	store, err := openConversations(dir, h.origin+"|"+s.ID)
	if err != nil {
		return err
	}
	defer store.db.Close()
	access := &hostAccess{commands: commands}
	access.code.Store(code)
	worker, stop := context.WithCancel(ctx)
	defer stop()
	var wg sync.WaitGroup
	if code {
		wg.Go(func() {
			if err := runClaudeCode(worker, store); err != nil && worker.Err() == nil {
				access.code.Store(false)
				log.Printf("Claude Code worker stopped: %v", err)
			}
		})
	}
	defer func() { stop(); wg.Wait() }()
	for ctx.Err() == nil {
		err := hostControl(ctx, h, store, access)
		if ctx.Err() != nil {
			break
		}
		switch statusOf(err) {
		case 401, 403, 409:
			return err
		}
		log.Printf("%v. Reconnecting…", err)
		if waitFor(ctx, 3*time.Second) != nil {
			break
		}
	}
	return ctx.Err()
}
