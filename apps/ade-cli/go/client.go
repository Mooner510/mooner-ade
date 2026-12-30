package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"
	"time"

	"golang.org/x/term"
)

type hostDevice struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
	key    []byte
}

func (h *hub) hosts(ctx context.Context) ([]hostDevice, error) {
	var response struct {
		Hosts []struct {
			ID, Name, Version string
			Online            bool
			Key               json.RawMessage
		}
	}
	s, err := h.access(ctx, "")
	if err != nil {
		return nil, err
	}
	err = h.http(ctx, "GET", "/v1/hosts", s.Access, nil, &response)
	if statusOf(err) == 401 {
		s, err = h.access(ctx, s.Access)
		if err != nil {
			return nil, err
		}
		err = h.http(ctx, "GET", "/v1/hosts", s.Access, nil, &response)
	}
	if err != nil {
		return nil, err
	}
	if response.Hosts == nil {
		return nil, errors.New("the Hub returned an invalid host list")
	}
	hosts := []hostDevice{}
	for _, item := range response.Hosts {
		var key []byte
		if !deviceID.MatchString(item.ID) || !strings.HasPrefix(item.Name, hostPrefix) || (item.Online && item.Version != wireVersion) ||
			json.Unmarshal(item.Key, &key) != nil || len(key) != 32 {
			continue
		}
		hosts = append(hosts, hostDevice{item.ID, cleanLabel(strings.TrimPrefix(item.Name, hostPrefix)), item.Online, key})
	}
	return hosts, nil
}

func (h *hub) findHost(ctx context.Context, name string) (hostDevice, error) {
	hosts, err := h.hosts(ctx)
	if err != nil {
		return hostDevice{}, err
	}
	for _, host := range hosts {
		if host.ID == name {
			return host, nil
		}
	}
	var found hostDevice
	for _, host := range hosts {
		if host.Name != name {
			continue
		}
		if found.ID != "" {
			return hostDevice{}, errors.New("several hosts have that name. Use the host ID")
		}
		found = host
	}
	if found.ID == "" {
		return found, errors.New("no CLI host matched. List the hosts on this Hub account")
	}
	return found, nil
}

func openHost(ctx context.Context, h *hub, host hostDevice) (*channel, error) {
	if !host.Online {
		return nil, errors.New("the CLI host is offline")
	}
	l, s, err := h.dial(ctx, "/v1/connect/"+host.ID+"?mode=session")
	if err != nil {
		return nil, err
	}
	c, err := secure(l, true, s, host.ID, s.ID, host.key)
	if err != nil {
		l.close()
	}
	return c, err
}

func remoteError(data []byte) error {
	var failure errorMessage
	if json.Unmarshal(data, &failure) != nil || failure.Message == "" {
		return errors.New("the host returned an invalid error")
	}
	return errors.New(cleanLabel(failure.Message))
}

func callHost(ctx context.Context, h *hub, host hostDevice, request any) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	c, err := openHost(ctx, h, host)
	if err != nil {
		return nil, err
	}
	defer c.l.close()
	if err := c.send(requestRecord, request); err != nil {
		return nil, err
	}
	kind, data, err := c.receive()
	if err != nil {
		return nil, err
	}
	if kind == errorRecord {
		return nil, remoteError(data)
	}
	if kind != resultRecord || !json.Valid(data) {
		return nil, errors.New("the host sent an invalid response")
	}
	return json.RawMessage(data), nil
}

func terminalSize() dimensions {
	cols, rows, err := term.GetSize(int(os.Stdout.Fd()))
	if err == nil && (dimensions{cols, rows}).valid() {
		return dimensions{cols, rows}
	}
	return dimensions{80, 24}
}

func sendStdin(c *channel, tty bool) error {
	if !tty && term.IsTerminal(int(os.Stdin.Fd())) {
		return c.send(eofRecord, nil)
	}
	buf := make([]byte, chunk)
	for {
		n, err := os.Stdin.Read(buf)
		if n != 0 {
			if sendErr := c.send(inputRecord, buf[:n]); sendErr != nil {
				return sendErr
			}
		}
		if errors.Is(err, io.EOF) {
			return c.send(eofRecord, nil)
		}
		if err != nil {
			return err
		}
	}
}

func runRemote(ctx context.Context, h *hub, host hostDevice, input commandOptions) (int, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	input.dimensions = terminalSize()
	c, err := openHost(ctx, h, host)
	if err != nil {
		return 1, err
	}
	defer c.l.close()
	restore, err := prepareClientTerminal(input.TTY)
	if err != nil {
		return 1, err
	}
	defer restore()
	if err := c.send(runRecord, input); err != nil {
		return 1, err
	}
	go func() {
		if err := sendStdin(c, input.TTY); err != nil {
			c.l.Close()
		}
	}()
	go maintainRun(ctx, c, input)
	for {
		kind, data, err := c.receive()
		if err != nil {
			return 1, err
		}
		switch kind {
		case stdoutRecord:
			_, err = os.Stdout.Write(data)
		case stderrRecord:
			_, err = os.Stderr.Write(data)
		case pongRecord:
		case exitRecord:
			var result struct{ Code *int }
			if json.Unmarshal(data, &result) != nil || result.Code == nil {
				return 1, errors.New("the host returned an invalid exit status")
			}
			return *result.Code, nil
		case errorRecord:
			return 1, remoteError(data)
		default:
			return 1, errors.New("the host sent an invalid command result")
		}
		if err != nil {
			return 1, err
		}
	}
}

func maintainRun(ctx context.Context, c *channel, input commandOptions) {
	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	var resize <-chan time.Time
	if input.TTY && term.IsTerminal(int(os.Stdout.Fd())) {
		ticker := time.NewTicker(200 * time.Millisecond)
		defer ticker.Stop()
		resize = ticker.C
	}
	size := input.dimensions
	for {
		var err error
		select {
		case <-ctx.Done():
			return
		case <-heartbeat.C:
			err = c.send(pingRecord, nil)
		case <-resize:
			next := terminalSize()
			if next != size {
				err = c.send(resizeRecord, next)
				size = next
			}
		}
		if err != nil {
			c.l.Close()
			return
		}
	}
}
