//go:build darwin || linux

package main

import (
	"golang.org/x/term"
	"os"
)

func prepareClientTerminal(tty bool) (func(), error) {
	fd := int(os.Stdin.Fd())
	if !tty || !term.IsTerminal(fd) {
		return func() {}, nil
	}
	state, err := term.MakeRaw(fd)
	if err != nil {
		return nil, err
	}
	return func() { _ = term.Restore(fd, state) }, nil
}
