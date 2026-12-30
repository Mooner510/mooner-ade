package main

import (
	"os"

	"golang.org/x/sys/windows"
	"golang.org/x/term"
)

func prepareClientTerminal(tty bool) (func(), error) {
	restore := func() {}
	if !tty {
		return restore, nil
	}
	fd := int(os.Stdin.Fd())
	if term.IsTerminal(fd) {
		state, err := term.MakeRaw(fd)
		if err != nil {
			return nil, err
		}
		restore = func() { _ = term.Restore(fd, state) }
	}
	var mode uint32
	out := windows.Handle(os.Stdout.Fd())
	if windows.GetConsoleMode(out, &mode) == nil {
		if err := windows.SetConsoleMode(out, mode|windows.ENABLE_VIRTUAL_TERMINAL_PROCESSING|windows.ENABLE_PROCESSED_OUTPUT); err != nil {
			restore()
			return nil, err
		}
		inputRestore := restore
		restore = func() {
			_ = windows.SetConsoleMode(out, mode)
			inputRestore()
		}
	}
	return restore, nil
}
