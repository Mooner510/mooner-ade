package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
)

type outputStream struct {
	record byte
	file   *os.File
}

type childProcess struct {
	input   *os.File
	output  []outputStream
	eof     func()
	resize  func(dimensions) error
	wait    func() int
	stop    func()
	release func()
}

func childEnvironment(tty bool) []string {
	env := make([]string, 0, len(os.Environ())+1)
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if strings.EqualFold(key, "ADE_CLI_STATE_DIR") || tty && strings.EqualFold(key, "TERM") {
			continue
		}
		env = append(env, entry)
	}
	if tty {
		env = append(env, "TERM=xterm-256color")
	}
	return env
}

func launch(input commandOptions) (*childProcess, error) {
	shell, args := shellCommand(input)
	// The host selects the shell locally. acceptRelay authenticates the relay and
	// checks the host's command policy before passing a validated command here.
	// nosemgrep: go.lang.security.audit.dangerous-exec-command.dangerous-exec-command
	cmd := exec.Command(shell, args...)
	cmd.Dir = input.Cwd
	cmd.Env = childEnvironment(input.TTY)
	if input.TTY {
		return startTerminal(cmd, input.dimensions)
	}
	return startPiped(cmd)
}

func startPiped(cmd *exec.Cmd) (*childProcess, error) {
	stdinR, stdinW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer stdinR.Close()
	stdoutR, stdoutW, err := os.Pipe()
	if err != nil {
		stdinW.Close()
		return nil, err
	}
	defer stdoutW.Close()
	stderrR, stderrW, err := os.Pipe()
	if err != nil {
		stdinW.Close()
		stdoutR.Close()
		return nil, err
	}
	defer stderrW.Close()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = stdinR, stdoutW, stderrW
	stop, release, err := startBackground(cmd)
	if err != nil {
		stdinW.Close()
		stdoutR.Close()
		stderrR.Close()
		return nil, err
	}
	return &childProcess{
		input: stdinW, output: []outputStream{{stdoutRecord, stdoutR}, {stderrRecord, stderrR}},
		eof: func() { stdinW.Close() }, stop: stop, release: release,
		wait: func() int {
			return processExitCode(cmd.Wait())
		},
	}, nil
}

type channelWriter struct {
	channel *channel
	record  byte
}

func (w channelWriter) Write(data []byte) (int, error) {
	if err := w.channel.send(w.record, data); err != nil {
		return 0, err
	}
	return len(data), nil
}

func streamOutput(c *channel, output outputStream) error {
	_, err := io.CopyBuffer(channelWriter{c, output.record}, output.file, make([]byte, chunk))
	if errors.Is(err, os.ErrClosed) || isTerminalEOF(err) {
		return nil
	}
	return err
}
