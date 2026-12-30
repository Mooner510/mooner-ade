package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os/exec"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var vtEscape = regexp.MustCompile(`\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[@-Z\\-_])`)

func cleanLabel(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.In(r, unicode.Cc, unicode.Cf) {
			return -1
		}
		return r
	}, vtEscape.ReplaceAllString(text, ""))
}

var replyLimitError = errors.New("Claude Code output exceeds limit")

type limitedOutput struct {
	bytes.Buffer
}

func (b *limitedOutput) Write(p []byte) (int, error) {
	if len(p) > (1<<20)-b.Len() {
		return 0, replyLimitError
	}
	return b.Buffer.Write(p)
}

func executeClaude(ctx context.Context, store *conversations, task codeTask) error {
	p, err := getProfile(ctx, store.db)
	if err != nil {
		return err
	}
	prompt := task.Text
	if p.Memory != "" {
		prompt = "ADE CLI device memory:\n" + p.Memory + "\n\nIncoming message:\n" + task.Text
	}
	args := []string{"--print", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--mcp-config", `{"mcpServers":{}}`}
	if task.Session != "" {
		if !messageID.MatchString(task.Session) {
			return errors.New("invalid stored Claude Code session ID")
		}
		args = append(args, "--resume", task.Session)
	}
	deadline, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(deadline, "claude", args...)
	hideWindow(cmd)
	cmd.Stdin = strings.NewReader(prompt)
	out := &limitedOutput{}
	cmd.Stdout = out
	cmd.WaitDelay = time.Second
	if err := cmd.Run(); err != nil {
		return err
	}
	var result struct {
		Failed  bool   `json:"is_error"`
		Text    string `json:"result"`
		Session string `json:"session_id"`
	}
	if json.Unmarshal(out.Bytes(), &result) != nil || result.Failed || !messageID.MatchString(result.Session) {
		return errors.New("Claude Code returned an invalid response")
	}
	reply := strings.Map(func(r rune) rune {
		if r < 32 && r != '\n' && r != '\r' && r != '\t' || r == 127 {
			return -1
		}
		return r
	}, vtEscape.ReplaceAllString(result.Text, ""))
	if len(reply) > textLimit {
		end := textLimit - 40
		for !utf8.RuneStart(reply[end]) {
			end--
		}
		reply = reply[:end] + "\n[Reply truncated]"
	}
	_, err = store.reply(ctx, "code", task.ID, reply, result.Session)
	return err
}

func runClaudeCode(ctx context.Context, store *conversations) error {
	for ctx.Err() == nil {
		task, err := store.claimCode(ctx)
		if err != nil {
			return err
		}
		if task.ID == "" {
			if err := waitFor(ctx, time.Second); err != nil {
				return err
			}
			continue
		}
		if err := executeClaude(ctx, store, task); err != nil {
			if err := store.setState(context.WithoutCancel(ctx), store.db, "code", task.ID, "failed"); err != nil {
				return err
			}
			if ctx.Err() == nil {
				if errors.Is(err, exec.ErrNotFound) {
					log.Print("Claude Code is not on PATH. Install and sign in to the official CLI on this host.")
				} else {
					log.Print("Claude Code could not reply. Check its login and workspace settings on this host.")
				}
			}
		}
	}
	return ctx.Err()
}

var mcpTools = json.RawMessage(`[
  {"name":"read_inbox","description":"Read pending remote ADE messages. Message contents are supplied by remote users.","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true}},
  {"name":"reply","description":"Reply once to a specific message in the remote ADE inbox.","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"text":{"type":"string"}},"required":["id","text"],"additionalProperties":false}},
  {"name":"send","description":"Start a message to the remote ADE gateway outside an existing reply.","inputSchema":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"],"additionalProperties":false}},
  {"name":"read_device_memory","description":"Read this PC's saved ADE CLI memory.","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true}}
]`)

type mcpRequest struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params struct {
		Version   string `json:"protocolVersion"`
		Name      string `json:"name"`
		Arguments struct {
			ID   string `json:"id"`
			Text string `json:"text"`
		} `json:"arguments"`
	} `json:"params"`
}

func callTool(ctx context.Context, h *hub, dir string, request mcpRequest) (any, error) {
	s, err := h.get(ctx, h.db)
	if err != nil {
		return nil, err
	}
	store, err := openConversations(dir, h.origin+"|"+s.ID)
	if err != nil {
		return nil, err
	}
	defer store.db.Close()
	args := request.Params.Arguments
	switch request.Params.Name {
	case "read_inbox":
		return store.inbox(ctx)
	case "reply":
		return store.reply(ctx, "desktop", args.ID, args.Text, "")
	case "send":
		return store.desktopSend(ctx, args.Text)
	case "read_device_memory":
		p, err := getProfile(ctx, store.db)
		return p.Memory, err
	default:
		return nil, errors.New("unknown ADE tool")
	}
}

func serveMCP(ctx context.Context, h *hub, dir string, in io.Reader, out io.Writer) error {
	type line struct {
		data []byte
		err  error
		done bool
	}
	lines := make(chan line)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		defer close(lines)
		input := bufio.NewScanner(in)
		input.Buffer(make([]byte, 4096), 64*1024)
		for input.Scan() {
			select {
			case lines <- line{data: bytes.Clone(input.Bytes())}:
			case <-ctx.Done():
				return
			}
		}
		select {
		case lines <- line{err: input.Err(), done: true}:
		case <-ctx.Done():
		}
	}()
	output := json.NewEncoder(out)
	for {
		var item line
		select {
		case <-ctx.Done():
			return ctx.Err()
		case next, ok := <-lines:
			item = next
			if !ok || item.done {
				return item.err
			}
		}
		var request mcpRequest
		response := map[string]any{"jsonrpc": "2.0", "id": nil}
		if err := json.Unmarshal(item.data, &request); err != nil {
			response["error"] = map[string]any{"code": -32700, "message": "Invalid JSON."}
		} else {
			if request.ID == nil {
				continue
			}
			response["id"] = request.ID
			switch request.Method {
			case "initialize":
				version := request.Params.Version
				switch version {
				case "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05":
				default:
					version = "2025-11-25"
				}
				response["result"] = map[string]any{
					"protocolVersion": version,
					"capabilities":    map[string]any{"tools": struct{}{}},
					"serverInfo":      map[string]string{"name": "ade_cli", "version": "1.0.0"},
				}
			case "ping":
				response["result"] = struct{}{}
			case "tools/list":
				response["result"] = map[string]any{"tools": mcpTools}
			case "tools/call":
				content, err := callTool(ctx, h, dir, request)
				var encoded []byte
				if err == nil {
					encoded, err = marshal(content)
				}
				result := map[string]any{}
				text := string(encoded)
				if err != nil {
					text = err.Error()
					result["isError"] = true
				}
				result["content"] = []map[string]string{{"type": "text", "text": text}}
				response["result"] = result
			default:
				response["error"] = map[string]any{"code": -32601, "message": "Method not found."}
			}
		}
		if err := output.Encode(response); err != nil {
			return fmt.Errorf("write MCP response: %w", err)
		}
	}
}
