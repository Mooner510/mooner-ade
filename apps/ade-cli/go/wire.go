package main

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/flynn/noise"
	"github.com/gorilla/websocket"
)

const (
	subprotocol  = "mooner-ade.v1"
	wireVersion  = "cli-1"
	frameLimit   = 64 * 1024
	messageLimit = 48 * 1024
	chunk        = 16 * 1024
	commandLimit = 8 * 1024
)

const (
	runRecord byte = iota + 1
	inputRecord
	eofRecord
	resizeRecord
	pingRecord
	stdoutRecord
	stderrRecord
	exitRecord
	errorRecord
	pongRecord
	requestRecord
	resultRecord
)

func marshal(value any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte{'\n'}), nil
}

type link struct {
	*websocket.Conn
	stop func() bool
}

func (l *link) close() {
	l.stop()
	l.Close()
}

func (h *hub) dial(ctx context.Context, path string) (*link, session, error) {
	dialer := websocket.Dialer{
		Proxy: http.ProxyFromEnvironment, HandshakeTimeout: hubTimeout, Subprotocols: []string{subprotocol},
	}
	var rejected string
	for attempt := 0; attempt < 2; attempt++ {
		s, err := h.access(ctx, rejected)
		if err != nil {
			return nil, session{}, err
		}
		headers := http.Header{"Authorization": {"Bearer " + s.Access}}
		conn, response, err := dialer.DialContext(ctx, "ws"+strings.TrimPrefix(h.origin, "http")+path, headers)
		if err == nil {
			if conn.Subprotocol() != subprotocol {
				conn.Close()
				return nil, session{}, errors.New("the Hub selected an invalid relay protocol")
			}
			conn.SetReadLimit(frameLimit)
			return &link{conn, context.AfterFunc(ctx, func() { conn.Close() })}, s, nil
		}
		if response == nil {
			return nil, session{}, errors.New("could not open the Hub relay")
		}
		response.Body.Close()
		if response.StatusCode != 401 || attempt != 0 {
			return nil, session{}, statusError{response.StatusCode, fmt.Sprintf("Hub relay refused the connection (HTTP %d)", response.StatusCode)}
		}
		rejected = s.Access
	}
	return nil, session{}, h.signedOut()
}

func (l *link) binary() ([]byte, error) {
	kind, data, err := l.ReadMessage()
	if err == nil && (kind != websocket.BinaryMessage || len(data) > noise.MaxMsgLen) {
		return nil, errors.New("invalid CLI relay frame")
	}
	return data, err
}

func (l *link) write(kind int, data []byte) error {
	if err := l.SetWriteDeadline(time.Now().Add(hubTimeout)); err != nil {
		return err
	}
	return l.WriteMessage(kind, data)
}

type channel struct {
	l       *link
	out, in *noise.CipherState
	writeMu sync.Mutex
	rekeyAt time.Time
	sent    int
}

func secure(l *link, initiator bool, s session, hostID, clientID string, peerKey []byte) (*channel, error) {
	priv, err := ecdh.X25519().NewPrivateKey(s.Key)
	if err != nil {
		return nil, err
	}
	cfg := noise.Config{
		CipherSuite: noise.NewCipherSuite(noise.DH25519, noise.CipherAESGCM, noise.HashSHA256),
		Pattern:     noise.HandshakeIK, Initiator: initiator,
		Prologue:      []byte("mooner-ade.cli.v1|" + hostID + "|" + clientID),
		StaticKeypair: noise.DHKey{Private: s.Key, Public: priv.PublicKey().Bytes()},
	}
	if initiator {
		cfg.PeerStatic = peerKey
	}
	hs, err := noise.NewHandshakeState(cfg)
	if err != nil {
		return nil, err
	}
	if err := l.SetReadDeadline(time.Now().Add(15 * time.Second)); err != nil {
		return nil, err
	}
	var out, in *noise.CipherState
	if initiator {
		hello, _, _, err := hs.WriteMessage(nil, nil)
		if err != nil {
			return nil, err
		}
		if err := l.write(websocket.BinaryMessage, hello); err != nil {
			return nil, err
		}
	}
	frame, err := l.binary()
	if err != nil {
		return nil, err
	}
	payload, out, in, err := hs.ReadMessage(nil, frame)
	if err != nil || len(payload) != 0 {
		return nil, errors.New("invalid CLI handshake")
	}
	if !initiator {
		// Hub versions that supply the requesting device key let us bind it to the relay.
		if len(peerKey) != 0 && subtle.ConstantTimeCompare(peerKey, hs.PeerStatic()) != 1 {
			return nil, errors.New("the CLI peer key does not match the Hub device")
		}
		reply, sendToHost, sendToClient, err := hs.WriteMessage(nil, nil)
		if err != nil {
			return nil, err
		}
		out, in = sendToClient, sendToHost
		if err := l.write(websocket.BinaryMessage, reply); err != nil {
			return nil, err
		}
	}
	if err := l.SetReadDeadline(time.Time{}); err != nil {
		return nil, err
	}
	return &channel{l: l, out: out, in: in, rekeyAt: time.Now()}, nil
}

func (c *channel) send(kind byte, payload any) error {
	var data []byte
	switch value := payload.(type) {
	case nil:
	case []byte:
		data = value
	default:
		var err error
		data, err = marshal(payload)
		if err != nil {
			return err
		}
	}
	if len(data)+1 > messageLimit {
		return errors.New("CLI message exceeds relay limit")
	}

	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	flags := byte(1) // FINAL: CLI records always fit in one Noise frame.
	c.sent++
	rekey := c.sent >= 1<<20 || time.Since(c.rekeyAt) >= time.Hour
	if rekey {
		flags |= 2
	}
	frame, err := c.out.Encrypt(nil, nil, append([]byte{flags, kind}, data...))
	if err != nil {
		return err
	}
	if err := c.l.write(websocket.BinaryMessage, frame); err != nil {
		c.l.Close()
		return err
	}
	if rekey {
		c.out.Rekey()
		c.sent, c.rekeyAt = 0, time.Now()
	}
	return nil
}

func (c *channel) receive() (byte, []byte, error) {
	frame, err := c.l.binary()
	if err != nil {
		return 0, nil, err
	}
	data, err := c.in.Decrypt(nil, nil, frame)
	if err != nil || len(data) < 2 || len(data) > messageLimit+1 || (data[0] != 1 && data[0] != 3) {
		return 0, nil, errors.New("invalid CLI record")
	}
	if data[0]&2 != 0 {
		c.in.Rekey()
	}
	return data[1], data[2:], nil
}

type errorMessage struct {
	Message string `json:"message"`
}

type dimensions struct {
	Cols int `json:"cols"`
	Rows int `json:"rows"`
}

func (d dimensions) valid() bool {
	return d.Cols >= 1 && d.Cols <= 1000 && d.Rows >= 1 && d.Rows <= 1000
}

type commandOptions struct {
	Command string `json:"command,omitempty"`
	Cwd     string `json:"cwd,omitempty"`
	TTY     bool   `json:"tty"`
	Shell   bool   `json:"shell,omitempty"`
	dimensions
}

func readCommand(data []byte) (commandOptions, error) {
	var cmd commandOptions
	var shape map[string]json.RawMessage
	invalid := errors.New("invalid command options")
	if json.Unmarshal(data, &cmd) != nil || json.Unmarshal(data, &shape) != nil {
		return cmd, invalid
	}
	if cmd.Shell && cmd.TTY && cmd.dimensions.valid() {
		cmd.Cwd = ""
		return cmd, nil
	}
	tty := string(shape["tty"])
	if tty != "true" && tty != "false" || strings.TrimSpace(cmd.Command) == "" ||
		len(cmd.Command) > commandLimit || strings.ContainsRune(cmd.Command, 0) ||
		(shape["cwd"] != nil && cmd.Cwd == "") || len(cmd.Cwd) > 4096 || strings.ContainsRune(cmd.Cwd, 0) ||
		(cmd.TTY && !cmd.dimensions.valid()) {
		return cmd, invalid
	}
	cmd.Shell = false
	return cmd, nil
}
