package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/dpshde/interleaf/cli/leaf"
)

const (
	gitMergeDriverName = "Interleaf semantic 3-way merge"
	gitMergeDriverCmd  = "interleaf merge --git-driver %O %A %B"
	gitDiffXFuncName   = "^(@.+|chain .+|rule .+)$"
	gitAttributesRule  = "*.leaf merge=interleaf diff=interleaf"
)

func hasLeafSyntaxError(source string) bool {
	if strings.TrimSpace(source) == "" {
		return false
	}
	doc := leaf.Parse(source)
	for _, d := range doc.Diagnostics {
		if d.Severity == "error" {
			return true
		}
	}
	return false
}

func runGitMergeFileFallback(oursPath, basePath, theirsPath string) error {
	cmd := exec.Command("git", "merge-file", "-L", "ours", "-L", "base", "-L", "theirs", oursPath, basePath, theirsPath)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err == nil {
		return nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) && exitErr.ExitCode() > 0 {
		return fmt.Errorf("fell back to git merge-file due to .leaf syntax error (%d conflict(s))", exitErr.ExitCode())
	}
	msg := strings.TrimSpace(stderr.String())
	if msg != "" {
		return fmt.Errorf("cannot semantically merge invalid .leaf input and git merge-file failed: %s", msg)
	}
	return fmt.Errorf("cannot semantically merge invalid .leaf input and git merge-file failed: %w", err)
}

// runGitMergeDriver implements Git's custom 3-way merge driver contract (%O %A %B):
// merges at the .leaf artifact level via Rust's single-source MergeLeafForSync, writes
// the result back to oursPath (%A), and exits 0. If any input is invalid UTF-8 or has
// hard .leaf syntax errors, it delegates safely to `git merge-file` so unparsed lines
// are never silently dropped.
func runGitMergeDriver(basePath, oursPath, theirsPath string) error {
	baseBytes, err := os.ReadFile(basePath)
	if err != nil {
		return fmt.Errorf("read base %q: %w", basePath, err)
	}
	oursBytes, err := os.ReadFile(oursPath)
	if err != nil {
		return fmt.Errorf("read ours %q: %w", oursPath, err)
	}
	theirsBytes, err := os.ReadFile(theirsPath)
	if err != nil {
		return fmt.Errorf("read theirs %q: %w", theirsPath, err)
	}

	if !utf8.Valid(baseBytes) || !utf8.Valid(oursBytes) || !utf8.Valid(theirsBytes) {
		return runGitMergeFileFallback(oursPath, basePath, theirsPath)
	}

	baseStr := string(baseBytes)
	oursStr := string(oursBytes)
	theirsStr := string(theirsBytes)

	if hasLeafSyntaxError(baseStr) || hasLeafSyntaxError(oursStr) || hasLeafSyntaxError(theirsStr) {
		return runGitMergeFileFallback(oursPath, basePath, theirsPath)
	}

	baseForSync := baseStr
	if strings.TrimSpace(baseForSync) == "" {
		baseForSync = ""
	}
	res, err := leaf.MergeLeafForSync(oursStr, theirsStr, baseForSync)
	if err != nil {
		return fmt.Errorf("semantic .leaf merge: %w", err)
	}
	if res.Strategy == "local-parse-error-deferred" {
		return runGitMergeFileFallback(oursPath, basePath, theirsPath)
	}

	merged := res.Merged
	if merged != "" && !strings.HasSuffix(merged, "\n") {
		merged += "\n"
	}

	mode := os.FileMode(0o644)
	if info, statErr := os.Stat(oursPath); statErr == nil {
		mode = info.Mode().Perm()
	}
	if err := os.WriteFile(oursPath, []byte(merged), mode); err != nil {
		return fmt.Errorf("write merged %q: %w", oursPath, err)
	}
	return nil
}

func cmdGit(args []string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		printGitUsage()
		return nil
	}
	switch args[0] {
	case "setup":
		return cmdGitSetup(args[1:])
	default:
		return fmt.Errorf("unknown git subcommand %q (expected: setup)", args[0])
	}
}

func printGitUsage() {
	fmt.Print(`Usage:
  interleaf git setup [--global] [--no-attributes] [--print]

Configures Git's semantic 3-way merge driver and passage-aware diff headers for *.leaf files:
  - merge.interleaf.driver  -> interleaf merge --git-driver %O %A %B
  - diff.interleaf.xfuncname -> ^(@.+|chain .+|rule .+)$
  - .gitattributes          -> *.leaf merge=interleaf diff=interleaf
`)
}

func cmdGitSetup(args []string) error {
	fs := flag.NewFlagSet("git setup", flag.ContinueOnError)
	global := fs.Bool("global", false, "Configure global ~/.gitconfig and global git attributes instead of the current repository")
	noAttrs := fs.Bool("no-attributes", false, "Only set git config entries; do not update .gitattributes")
	printOnly := fs.Bool("print", false, "Print the .gitattributes and .gitconfig snippets without modifying any files")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if *printOnly {
		fmt.Printf("# .gitattributes\n%s\n\n# .gitconfig\n[merge \"interleaf\"]\n\tname = %s\n\tdriver = %s\n[diff \"interleaf\"]\n\txfuncname = %s\n",
			gitAttributesRule, gitMergeDriverName, gitMergeDriverCmd, gitDiffXFuncName)
		return nil
	}

	scopeArgs := []string{"config"}
	if *global {
		scopeArgs = append(scopeArgs, "--global")
	}

	entries := [][2]string{
		{"merge.interleaf.name", gitMergeDriverName},
		{"merge.interleaf.driver", gitMergeDriverCmd},
		{"diff.interleaf.xfuncname", gitDiffXFuncName},
	}
	for _, kv := range entries {
		cmdArgs := append(append([]string{}, scopeArgs...), kv[0], kv[1])
		if err := runGitCommand(cmdArgs...); err != nil {
			return err
		}
	}

	var attrPath string
	var attrChanged bool
	if !*noAttrs {
		var err error
		if *global {
			attrPath, err = resolveGlobalGitAttributesPath()
		} else {
			var top string
			top, err = gitOutput("rev-parse", "--show-toplevel")
			if err == nil {
				attrPath = filepath.Join(top, ".gitattributes")
			}
		}
		if err != nil {
			return err
		}
		attrChanged, err = ensureGitAttributesRule(attrPath)
		if err != nil {
			return err
		}
	}

	scopeLabel := "repository"
	if *global {
		scopeLabel = "global"
	}
	fmt.Printf("Configured %s Git merge + diff driver for *.leaf.\n", scopeLabel)
	if attrPath != "" {
		if attrChanged {
			fmt.Printf("Updated %s (%s)\n", attrPath, gitAttributesRule)
		} else {
			fmt.Printf("Verified %s (%s)\n", attrPath, gitAttributesRule)
		}
	}
	return nil
}

func runGitCommand(args ...string) error {
	cmd := exec.Command("git", args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return fmt.Errorf("git %s: %s", strings.Join(args, " "), msg)
		}
		return fmt.Errorf("git %s: %w", strings.Join(args, " "), err)
	}
	return nil
}

func gitOutput(args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return "", fmt.Errorf("git %s: %s", strings.Join(args, " "), msg)
		}
		return "", fmt.Errorf("git %s: %w", strings.Join(args, " "), err)
	}
	return strings.TrimSpace(stdout.String()), nil
}

func resolveGlobalGitAttributesPath() (string, error) {
	if configured, err := gitOutput("config", "--global", "--path", "--get", "core.attributesFile"); err == nil && configured != "" {
		return configured, nil
	}
	if xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); xdg != "" {
		return filepath.Join(xdg, "git", "attributes"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home directory for global git attributes: %w", err)
	}
	return filepath.Join(home, ".config", "git", "attributes"), nil
}

// ensureGitAttributesRule idempotently adds `merge=interleaf` and `diff=interleaf` for `*.leaf`
// while preserving any existing rules and custom attributes in the file.
func ensureGitAttributesRule(path string) (bool, error) {
	var existing string
	if raw, err := os.ReadFile(path); err == nil {
		existing = string(raw)
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, fmt.Errorf("read %q: %w", path, err)
	}

	if existing != "" {
		lines := strings.Split(strings.ReplaceAll(existing, "\r\n", "\n"), "\n")
		hadTrailingNL := strings.HasSuffix(existing, "\n")
		if hadTrailingNL && len(lines) > 0 && lines[len(lines)-1] == "" {
			lines = lines[:len(lines)-1]
		}
		for i, line := range lines {
			trimmed := strings.TrimSpace(line)
			if trimmed == "" || strings.HasPrefix(trimmed, "#") {
				continue
			}
			fields := strings.Fields(trimmed)
			if len(fields) == 0 || fields[0] != "*.leaf" {
				continue
			}
			hasMerge, hasDiff := false, false
			for _, tok := range fields[1:] {
				if tok == "merge=interleaf" {
					hasMerge = true
				}
				if tok == "diff=interleaf" {
					hasDiff = true
				}
			}
			if hasMerge && hasDiff {
				return false, nil
			}
			updated := strings.TrimRight(line, " \t")
			if !hasMerge {
				updated += " merge=interleaf"
			}
			if !hasDiff {
				updated += " diff=interleaf"
			}
			lines[i] = updated
			out := strings.Join(lines, "\n") + "\n"
			if err := writeGitAttributesFile(path, out); err != nil {
				return false, err
			}
			return true, nil
		}
	}

	var out strings.Builder
	out.WriteString(existing)
	if existing != "" && !strings.HasSuffix(existing, "\n") {
		out.WriteByte('\n')
	}
	out.WriteString(gitAttributesRule)
	out.WriteByte('\n')
	if err := writeGitAttributesFile(path, out.String()); err != nil {
		return false, err
	}
	return true, nil
}

func writeGitAttributesFile(path, content string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("create directory for %q: %w", path, err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return fmt.Errorf("write %q: %w", path, err)
	}
	return nil
}
