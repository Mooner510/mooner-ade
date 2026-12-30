package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/google/uuid"
)

const usage = `ADE CLI

  ade login [--host] [--name NAME]
  ade logout [--host]
  ade host [--messages-only] [--claude-code]
  ade hosts [--json]
  ade run HOST [-t|--tty] [--cwd DIR] -- "COMMAND"
  ade profile [--alias TEXT] [--note TEXT] [--memory TEXT]
  ade message HOST [--provider desktop|code] [--text TEXT]
  ade desktop-config

HOST is the ID or name from ade hosts. COMMAND uses the host's shell.`

type flagSpec struct {
	text    []string
	boolean []string
	target  bool
}

var specs = map[string]flagSpec{
	"login":          {text: []string{"name"}, boolean: []string{"host"}},
	"logout":         {boolean: []string{"host"}},
	"host":           {boolean: []string{"messages-only", "claude-code"}},
	"hosts":          {boolean: []string{"json"}},
	"run":            {text: []string{"cwd"}, boolean: []string{"tty"}, target: true},
	"profile":        {text: []string{"alias", "note", "memory"}},
	"message":        {text: []string{"provider", "text"}, target: true},
	"desktop-config": {},
	"desktop-mcp":    {},
}

func parseFlags(action string, spec flagSpec, args []string) (map[string]string, string, error) {
	flags := map[string]string{}
	var positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		if arg == "-t" && action == "run" {
			arg = "--tty"
		}
		if !strings.HasPrefix(arg, "-") {
			positional = append(positional, arg)
			continue
		}
		name, value, hasValue := strings.Cut(strings.TrimPrefix(arg, "--"), "=")
		switch {
		case slices.Contains(spec.boolean, name) && !hasValue:
			flags[name] = "true"
		case slices.Contains(spec.text, name):
			if !hasValue {
				if i+1 >= len(args) || strings.HasPrefix(args[i+1], "-") {
					return nil, "", fmt.Errorf("--%s needs a value", name)
				}
				i++
				value = args[i]
			}
			flags[name] = value
		default:
			return nil, "", fmt.Errorf("unknown option %q", arg)
		}
	}
	if spec.target && len(positional) == 1 && positional[0] != "" {
		return flags, positional[0], nil
	}
	if spec.target || len(positional) != 0 {
		return nil, "", errors.New("provide the arguments shown in ade --help")
	}
	return flags, "", nil
}

func printJSON(value any, pretty bool) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if pretty {
		enc.SetIndent("", "  ")
	}
	return enc.Encode(value)
}

func configuration(dir, origin string) error {
	path, err := os.Executable()
	if err != nil {
		return err
	}
	if actual, err := filepath.EvalSymlinks(path); err == nil {
		path = actual
	}
	return printJSON(map[string]any{"mcpServers": map[string]any{"ade_cli": map[string]any{
		"command": path, "args": []string{"desktop-mcp"}, "env": map[string]string{"ADE_CLI_STATE_DIR": dir, "ADE_HUB_URL": origin},
	}}}, true)
}

func cli(ctx context.Context, args []string) (int, error) {
	if len(args) == 0 || slices.Contains([]string{"--help", "-h", "help"}, args[0]) {
		_, err := fmt.Fprintln(os.Stdout, usage)
		return 0, err
	}
	action, args := args[0], args[1:]
	spec, ok := specs[action]
	if !ok {
		return 1, errors.New("unknown command. See ade --help")
	}
	var command string
	if action == "run" {
		index := -1
		for i, arg := range args {
			if arg == "--" {
				index = i
				break
			}
		}
		if index < 0 || index != len(args)-2 {
			return 1, errors.New("pass one host-shell command string after --")
		}
		command, args = args[index+1], args[:index]
	}
	flags, target, err := parseFlags(action, spec, args)
	if err != nil {
		return 1, err
	}
	dir, err := stateDirectory()
	if err != nil {
		return 1, err
	}
	if action == "profile" {
		store, err := openConversations(dir, "")
		if err != nil {
			return 1, err
		}
		defer store.db.Close()
		edit, err := json.Marshal(flags)
		if err != nil {
			return 1, err
		}
		var input profileEdit
		if err := json.Unmarshal(edit, &input); err != nil {
			return 1, err
		}
		p, err := store.setProfile(ctx, input)
		if err != nil {
			return 1, err
		}
		return 0, printJSON(p, true)
	}
	origin, err := hubOrigin()
	if err != nil {
		return 1, err
	}
	if action == "desktop-config" {
		return 0, configuration(dir, origin)
	}
	role := "client"
	if action == "host" || action == "desktop-mcp" || flags["host"] == "true" {
		role = "host"
	}
	hub, err := newHub(origin, dir, role)
	if err != nil {
		return 1, err
	}
	defer hub.db.Close()
	switch action {
	case "desktop-mcp":
		return 0, serveMCP(ctx, hub, dir, os.Stdin, os.Stdout)
	case "login":
		s, err := hub.login(ctx, flags["name"])
		if err == nil {
			fmt.Fprintf(os.Stderr, "Signed in as %s (%s).\n", cleanLabel(s.Account), role)
		}
		return 0, err
	case "logout":
		err := hub.logout(ctx)
		if err == nil {
			fmt.Fprintf(os.Stderr, "Signed out (%s).\n", role)
		}
		return 0, err
	case "host":
		return 0, serveHost(ctx, hub, dir, flags["messages-only"] == "", flags["claude-code"] == "true")
	case "hosts":
		hosts, err := hub.hosts(ctx)
		if err != nil {
			return 1, err
		}
		if flags["json"] == "true" {
			return 0, printJSON(hosts, false)
		}
		for _, h := range hosts {
			status := "offline"
			if h.Online {
				status = "online"
			}
			fmt.Fprintf(os.Stdout, "%s\t%s\t%s\n", h.ID, status, h.Name)
		}
		return 0, nil
	case "run":
		input := commandOptions{Command: command, Cwd: flags["cwd"], TTY: flags["tty"] == "true", dimensions: terminalSize()}
		data, err := marshal(input)
		if err != nil {
			return 1, err
		}
		if _, err := readCommand(data); err != nil {
			return 1, err
		}
		if cwd, ok := flags["cwd"]; ok && cwd == "" {
			return 1, errors.New("provide a working directory")
		}
		host, err := hub.findHost(ctx, target)
		if err != nil {
			return 1, err
		}
		return runRemote(ctx, hub, host, input)
	case "message":
		provider, ok := flags["provider"]
		if !ok {
			provider = "desktop"
		}
		if err := validateProvider(provider); err != nil {
			return 1, err
		}
		host, err := hub.findHost(ctx, target)
		if err != nil {
			return 1, err
		}
		request := map[string]string{"op": "messages", "provider": provider}
		if text, ok := flags["text"]; ok {
			request["op"], request["id"], request["text"] = "send", uuid.NewString(), text
		}
		result, err := callHost(ctx, hub, host, request)
		if err != nil {
			return 1, err
		}
		return 0, printJSON(result, true)
	}
	return 1, errors.New("unknown command")
}

func main() {
	log.SetFlags(0)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	interrupted := make(chan os.Signal, 1)
	go func() {
		select {
		case sig := <-signals:
			interrupted <- sig
			cancel()
		case <-ctx.Done():
		}
	}()
	code, err := cli(ctx, os.Args[1:])
	select {
	case sig := <-interrupted:
		if sig == syscall.SIGTERM {
			os.Exit(143)
		}
		os.Exit(130)
	default:
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, cleanLabel(err.Error()))
		os.Exit(1)
	}
	os.Exit(code)
}
