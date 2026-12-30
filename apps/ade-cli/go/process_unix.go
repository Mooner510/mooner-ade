//go:build darwin || linux

package main

import (
	"errors"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"

	"github.com/creack/pty"
)

func shellCommand(input commandOptions) (string, []string) {
	shell := os.Getenv("SHELL")
	if info, err := os.Stat(shell); err != nil || !info.Mode().IsRegular() {
		shell = "/bin/sh"
		if data, err := os.ReadFile("/etc/shells"); err == nil {
			for _, line := range strings.Split(string(data), "\n") {
				path := strings.TrimSpace(line)
				if info, err := os.Stat(path); strings.HasPrefix(path, "/") && err == nil && info.Mode().IsRegular() {
					shell = path
					break
				}
			}
		}
	}
	if input.Shell {
		return shell, []string{"-l"}
	}
	return shell, []string{"-lc", input.Command}
}

func stopGroup(cmd *exec.Cmd) func() {
	return sync.OnceFunc(func() {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	})
}

func startBackground(cmd *exec.Cmd) (func(), func(), error) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		return nil, nil, err
	}
	return stopGroup(cmd), func() {}, nil
}

func startTerminal(cmd *exec.Cmd, size dimensions) (*childProcess, error) {
	master, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(size.Cols), Rows: uint16(size.Rows)})
	if err != nil {
		return nil, err
	}
	stop := stopGroup(cmd)
	return &childProcess{
		input: master, output: []outputStream{{stdoutRecord, master}},
		eof: func() { _, _ = master.Write([]byte{4}) },
		resize: func(size dimensions) error {
			return pty.Setsize(master, &pty.Winsize{Cols: uint16(size.Cols), Rows: uint16(size.Rows)})
		},
		stop: stop,
		wait: func() int {
			err := cmd.Wait()
			stop()
			return processExitCode(err)
		},
	}, nil
}

func processExitCode(err error) int {
	if err == nil {
		return 0
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		if status, ok := exit.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			return 128 + int(status.Signal())
		}
		return exit.ExitCode()
	}
	return 1
}

func isTerminalEOF(err error) bool { return errors.Is(err, syscall.EIO) }

func hideWindow(cmd *exec.Cmd) {}
