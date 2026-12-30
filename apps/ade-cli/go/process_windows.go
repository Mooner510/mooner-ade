package main

import (
	"encoding/base64"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

func shellCommand(input commandOptions) (string, []string) {
	shell, err := exec.LookPath("pwsh.exe")
	if err != nil {
		shell = ""
		for _, env := range []string{"ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"} {
			root := os.Getenv(env)
			if root == "" {
				continue
			}
			path := filepath.Join(root, "PowerShell", "7", "pwsh.exe")
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				shell = path
				break
			}
		}
	}
	if shell == "" {
		shell = filepath.Join(first(os.Getenv("SystemRoot"), `C:\Windows`), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
		if info, err := os.Stat(shell); err != nil || !info.Mode().IsRegular() {
			shell = "powershell.exe"
		}
	}
	args := []string{"-NoLogo"}
	if input.Shell {
		return shell, args
	}
	script := `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$global:LASTEXITCODE = 0
` + input.Command + `
$adeSuccess = $?
if ($adeSuccess) { exit 0 }
if ($LASTEXITCODE) { exit $LASTEXITCODE }
exit 1
`
	units := utf16.Encode([]rune(script))
	encoded := make([]byte, 0, 2*len(units))
	for _, unit := range units {
		encoded = append(encoded, byte(unit), byte(unit>>8))
	}
	return shell, append(args, "-EncodedCommand", base64.StdEncoding.EncodeToString(encoded))
}

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}

func startBackground(cmd *exec.Cmd) (func(), func(), error) {
	hideWindow(cmd)
	if err := cmd.Start(); err != nil {
		return nil, nil, err
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err == nil {
		process, openErr := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
		if openErr == nil {
			err = windows.AssignProcessToJobObject(job, process)
			windows.CloseHandle(process)
		} else {
			err = openErr
		}
		if err == nil {
			return func() { _ = windows.TerminateJobObject(job, 1) }, func() { _ = windows.CloseHandle(job) }, nil
		}
		windows.CloseHandle(job)
	}
	return func() { _ = cmd.Process.Kill() }, func() {}, nil
}

func startTerminal(cmd *exec.Cmd, size dimensions) (_ *childProcess, err error) {
	// Check for ConPTY before invoking x/sys wrappers on older Windows builds.
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	for _, name := range []string{"CreatePseudoConsole", "ResizePseudoConsole", "ClosePseudoConsole"} {
		if err := kernel.NewProc(name).Find(); err != nil {
			return nil, errors.New("ConPTY requires Windows 10 version 1809 or later")
		}
	}
	inputR, inputW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer inputR.Close()
	defer func() {
		if err != nil {
			inputW.Close()
		}
	}()
	outputR, outputW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer outputW.Close()
	defer func() {
		if err != nil {
			outputR.Close()
		}
	}()

	var console windows.Handle
	coord := func(d dimensions) windows.Coord { return windows.Coord{X: int16(d.Cols), Y: int16(d.Rows)} }
	err = windows.CreatePseudoConsole(coord(size), windows.Handle(inputR.Fd()), windows.Handle(outputW.Fd()), 0, &console)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			outputR.Close()
			windows.ClosePseudoConsole(console)
		}
	}()

	process, job, err := startInConsole(cmd, console)
	if err != nil {
		return nil, err
	}
	var mu sync.Mutex
	open := true
	stop := sync.OnceFunc(func() {
		_ = windows.TerminateJobObject(job, 1)
		windows.CloseHandle(job)
	})
	return &childProcess{
		input: inputW, output: []outputStream{{stdoutRecord, outputR}},
		eof: func() { _, _ = inputW.Write([]byte{26, '\r'}) },
		resize: func(d dimensions) error {
			mu.Lock()
			defer mu.Unlock()
			if !open {
				return nil
			}
			return windows.ResizePseudoConsole(console, coord(d))
		},
		stop: stop,
		wait: func() int {
			defer windows.CloseHandle(process)
			_, _ = windows.WaitForSingleObject(process, windows.INFINITE)
			var code uint32
			if windows.GetExitCodeProcess(process, &code) != nil {
				code = 1
			}
			stop()
			mu.Lock()
			open = false
			mu.Unlock()
			// The output goroutine keeps draining until the console closes its pipe.
			windows.ClosePseudoConsole(console)
			return int(code)
		},
	}, nil
}

func startInConsole(cmd *exec.Cmd, console windows.Handle) (windows.Handle, windows.Handle, error) {
	attributes, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return 0, 0, err
	}
	defer attributes.Delete()
	if err := attachConsole(attributes, console); err != nil {
		return 0, 0, err
	}
	if cmd.Err != nil {
		return 0, 0, cmd.Err
	}
	path, err := windows.UTF16PtrFromString(cmd.Path)
	if err != nil {
		return 0, 0, err
	}
	args, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(cmd.Args))
	if err != nil {
		return 0, 0, err
	}
	var cwd *uint16
	if cmd.Dir != "" {
		cwd, err = windows.UTF16PtrFromString(cmd.Dir)
		if err != nil {
			return 0, 0, err
		}
	}
	env := utf16.Encode([]rune(strings.Join(cmd.Env, "\x00") + "\x00\x00"))
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, 0, err
	}
	si := windows.StartupInfoEx{ProcThreadAttributeList: attributes.List()}
	si.Cb = uint32(unsafe.Sizeof(si))
	// Null standard handles let ConPTY supply the child's console streams.
	si.Flags = windows.STARTF_USESTDHANDLES
	var pi windows.ProcessInformation
	err = windows.CreateProcess(path, args, nil, nil, false,
		windows.EXTENDED_STARTUPINFO_PRESENT|windows.CREATE_UNICODE_ENVIRONMENT|windows.CREATE_SUSPENDED,
		&env[0], cwd, &si.StartupInfo, &pi)
	runtime.KeepAlive(attributes)
	if err != nil {
		windows.CloseHandle(job)
		return 0, 0, err
	}
	defer windows.CloseHandle(pi.Thread)
	if err = windows.AssignProcessToJobObject(job, pi.Process); err == nil {
		_, err = windows.ResumeThread(pi.Thread)
	}
	if err != nil {
		windows.TerminateProcess(pi.Process, 1)
		windows.CloseHandle(pi.Process)
		windows.CloseHandle(job)
		return 0, 0, err
	}
	return pi.Process, job, nil
}

// UpdateProcThreadAttribute expects the HPCON value itself as lpValue.
var updateProcessAttribute = windows.NewLazySystemDLL("kernel32.dll").NewProc("UpdateProcThreadAttribute")

func attachConsole(list *windows.ProcThreadAttributeListContainer, console windows.Handle) error {
	ok, _, err := updateProcessAttribute.Call(uintptr(unsafe.Pointer(list.List())), 0,
		windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, uintptr(console), unsafe.Sizeof(console), 0, 0)
	runtime.KeepAlive(list)
	if ok == 0 {
		return err
	}
	return nil
}

func processExitCode(err error) int {
	if err == nil {
		return 0
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode()
	}
	return 1
}

func isTerminalEOF(err error) bool { return errors.Is(err, windows.ERROR_BROKEN_PIPE) }
