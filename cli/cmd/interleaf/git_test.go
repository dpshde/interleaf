package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dpshde/interleaf/cli/leaf"
)

func TestEnsureGitAttributesRule(t *testing.T) {
	dir := t.TempDir()

	// 1. Fresh file creation + idempotency
	p1 := filepath.Join(dir, ".gitattributes")
	changed, err := ensureGitAttributesRule(p1)
	if err != nil {
		t.Fatalf("create .gitattributes: %v", err)
	}
	if !changed {
		t.Fatalf("expected changed=true on first write")
	}
	raw, _ := os.ReadFile(p1)
	if string(raw) != "*.leaf merge=interleaf diff=interleaf\n" {
		t.Fatalf("unexpected content: %q", string(raw))
	}
	changed, err = ensureGitAttributesRule(p1)
	if err != nil || changed {
		t.Fatalf("expected idempotent second run (changed=false, err=nil), got changed=%v err=%v", changed, err)
	}

	// 2. Existing file without trailing newline + commented *.leaf line
	p2 := filepath.Join(dir, "existing.gitattributes")
	if err := os.WriteFile(p2, []byte("# *.leaf merge=other\n*.md text"), 0o644); err != nil {
		t.Fatal(err)
	}
	changed, err = ensureGitAttributesRule(p2)
	if err != nil || !changed {
		t.Fatalf("expected append to existing file, got changed=%v err=%v", changed, err)
	}
	raw, _ = os.ReadFile(p2)
	want2 := "# *.leaf merge=other\n*.md text\n*.leaf merge=interleaf diff=interleaf\n"
	if string(raw) != want2 {
		t.Fatalf("got:\n%q\nwant:\n%q", string(raw), want2)
	}

	// 3. Existing *.leaf line preserves custom attributes and only appends missing tokens
	p3 := filepath.Join(dir, "custom.gitattributes")
	if err := os.WriteFile(p3, []byte("*.leaf text eol=lf\n*.txt text\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	changed, err = ensureGitAttributesRule(p3)
	if err != nil || !changed {
		t.Fatalf("expected augment of *.leaf line, got changed=%v err=%v", changed, err)
	}
	raw, _ = os.ReadFile(p3)
	want3 := "*.leaf text eol=lf merge=interleaf diff=interleaf\n*.txt text\n"
	if string(raw) != want3 {
		t.Fatalf("got:\n%q\nwant:\n%q", string(raw), want3)
	}
	changed, err = ensureGitAttributesRule(p3)
	if err != nil || changed {
		t.Fatalf("expected idempotent re-run on augmented file, got changed=%v err=%v", changed, err)
	}
}

func TestMergeGitDriverSemanticCases(t *testing.T) {
	dir := t.TempDir()
	writeFile := func(name, body string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}

	// Case 1: Concurrent additions under the same @REF + intentional deletion + draft fence (W007 warning)
	base := writeFile("base1.leaf", `title "Romans"
v11n eng
by human:dylan

@ROM.8.1
  mark gold "no condemnation" #grace
  mark green "in Christ Jesus" #old

:::
Keep this rough note
:::
`)
	ours := writeFile("ours1.leaf", `title "Romans"
v11n eng
by human:dylan

@ROM.8.1
  mark gold "no condemnation" #grace
  note: #justification
    Forensic acquittal shifts Paul out of ch. 7.

:::
Keep this rough note
:::
`)
	theirs := writeFile("theirs1.leaf", `title "Romans"
v11n eng
by human:dylan

@ROM.8.1
  mark gold "no condemnation" #grace
  mark green "in Christ Jesus" #old
  xref -> ROM.5.1 [rel parallel]

:::
Keep this rough note
:::
`)

	if err := run([]string{"merge", "--git-driver", base, ours, theirs}); err != nil {
		t.Fatalf("merge --git-driver failed: %v", err)
	}
	mergedBytes, err := os.ReadFile(ours)
	if err != nil {
		t.Fatal(err)
	}
	merged := string(mergedBytes)
	if strings.Contains(merged, "<<<<<<<") {
		t.Fatalf("unexpected conflict marker:\n%s", merged)
	}
	if !strings.Contains(merged, "Forensic acquittal") || !strings.Contains(merged, "xref -> ROM.5.1") {
		t.Fatalf("expected both concurrent additions in merged output:\n%s", merged)
	}
	if strings.Contains(merged, "in Christ Jesus") {
		t.Fatalf("expected ours' deletion of 'in Christ Jesus' to be respected:\n%s", merged)
	}
	if !strings.Contains(merged, "Keep this rough note") {
		t.Fatalf("expected draft block (W007) to be preserved:\n%s", merged)
	}
	doc := leaf.Parse(merged)
	for _, d := range doc.Diagnostics {
		if d.Severity == "error" {
			t.Fatalf("merged output has parse error: %+v\n%s", d, merged)
		}
	}

	// Case 2: Empty ancestor (add/add conflict -> semantic union)
	emptyBase := writeFile("base2.leaf", "")
	ours2 := writeFile("ours2.leaf", "title \"Study\"\nv11n eng\nby human:dylan\n\n@GEN.1.1\n  mark gold\n")
	theirs2 := writeFile("theirs2.leaf", "title \"Study\"\nv11n eng\nby human:dylan\n\n@JHN.1.1\n  mark blue\n")
	if err := run([]string{"merge", "--git-driver", emptyBase, ours2, theirs2}); err != nil {
		t.Fatalf("add/add union merge failed: %v", err)
	}
	merged2Bytes, _ := os.ReadFile(ours2)
	merged2 := string(merged2Bytes)
	if !strings.Contains(merged2, "@GEN.1.1") || !strings.Contains(merged2, "@JHN.1.1") {
		t.Fatalf("expected both add/add files unioned:\n%s", merged2)
	}

	// Case 3: Hard syntax error falls back safely to git merge-file (never drops broken lines)
	if _, lookErr := exec.LookPath("git"); lookErr == nil {
		badBase := writeFile("base3.leaf", "by human:dylan\n\n@ROM.8.1\n  mark gold \"line\"\n")
		badOurs := writeFile("ours3.leaf", "by human:dylan\n\n@FAKE.99.99\n  mark gold \"ours broken\"\n")
		badTheirs := writeFile("theirs3.leaf", "by human:dylan\n\n@FAKE.99.99\n  mark blue \"theirs broken\"\n")
		err := run([]string{"merge", "--git-driver", badBase, badOurs, badTheirs})
		if err == nil {
			t.Fatalf("expected non-nil conflict error when broken .leaf lines collide")
		}
		badMergedBytes, _ := os.ReadFile(badOurs)
		badMerged := string(badMergedBytes)
		if !strings.Contains(badMerged, "<<<<<<<") || !strings.Contains(badMerged, "ours broken") || !strings.Contains(badMerged, "theirs broken") {
			t.Fatalf("expected standard conflict markers preserving both broken lines:\n%s", badMerged)
		}
	}
}

func TestGitSetupAndRealGitMergeAndDiff(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}

	binDir := t.TempDir()
	binPath := filepath.Join(binDir, "interleaf")
	buildCmd := exec.Command("go", "build", "-o", binPath, ".")
	buildCmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("go build interleaf failed: %v\n%s", err, string(out))
	}

	// 1. --print works without touching anything
	printCmd := exec.Command(binPath, "git", "setup", "--print")
	printOut, err := printCmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git setup --print failed: %v\n%s", err, string(printOut))
	}
	if !strings.Contains(string(printOut), gitMergeDriverCmd) || !strings.Contains(string(printOut), gitDiffXFuncName) {
		t.Fatalf("unexpected --print output:\n%s", string(printOut))
	}

	// 2. --global writes to isolated GIT_CONFIG_GLOBAL + XDG_CONFIG_HOME/git/attributes
	fakeHome := t.TempDir()
	globalCfg := filepath.Join(fakeHome, "gitconfig")
	xdgDir := filepath.Join(fakeHome, "xdg")
	globalCmd := exec.Command(binPath, "git", "setup", "--global")
	globalCmd.Env = append(os.Environ(),
		"HOME="+fakeHome,
		"XDG_CONFIG_HOME="+xdgDir,
		"GIT_CONFIG_GLOBAL="+globalCfg,
	)
	if out, err := globalCmd.CombinedOutput(); err != nil {
		t.Fatalf("git setup --global failed: %v\n%s", err, string(out))
	}
	globalAttrs, err := os.ReadFile(filepath.Join(xdgDir, "git", "attributes"))
	if err != nil {
		t.Fatalf("expected global attributes file: %v", err)
	}
	if !strings.Contains(string(globalAttrs), gitAttributesRule) {
		t.Fatalf("unexpected global attributes:\n%s", string(globalAttrs))
	}

	// 3. Real end-to-end Git repo merge + diff hunk header test
	repoDir := t.TempDir()
	env := append(os.Environ(),
		"PATH="+binDir+string(os.PathListSeparator)+os.Getenv("PATH"),
		"HOME="+fakeHome,
		"GIT_CONFIG_GLOBAL="+filepath.Join(fakeHome, "empty-global-config"),
		"GIT_CONFIG_NOSYSTEM=1",
	)
	runInRepo := func(name string, args ...string) string {
		t.Helper()
		c := exec.Command(name, args...)
		c.Dir = repoDir
		c.Env = env
		var stdout, stderr bytes.Buffer
		c.Stdout = &stdout
		c.Stderr = &stderr
		if err := c.Run(); err != nil {
			t.Fatalf("%s %s failed: %v\nstdout:\n%s\nstderr:\n%s",
				name, strings.Join(args, " "), err, stdout.String(), stderr.String())
		}
		return stdout.String()
	}

	runInRepo("git", "init", "-b", "main")
	runInRepo("git", "config", "user.name", "Test Reader")
	runInRepo("git", "config", "user.email", "reader@example.com")

	// Configure repo via `interleaf git setup` (and confirm idempotency)
	runInRepo(binPath, "git", "setup")
	runInRepo(binPath, "git", "setup")

	baseStudy := `title "Romans 8"
v11n eng
by human:dylan

@PSA.23.1
  mark green "The LORD is my shepherd"

@ROM.8.1-2
  mark gold "no condemnation" #justification
  note: #justification
    - Line one of a long passage note.
    - Line two gives context so edits below are well past diff context lines.
    - Line three of the passage note.
    - Line four of the passage note.
    - Line five of the passage note.
`
	studyPath := filepath.Join(repoDir, "study.leaf")
	if err := os.WriteFile(studyPath, []byte(baseStudy), 0o644); err != nil {
		t.Fatal(err)
	}
	runInRepo("git", "add", ".gitattributes", "study.leaf")
	runInRepo("git", "commit", "-m", "base study")

	// Branch B: edits @ROM.8.1-2 AND deletes @PSA.23.1 mark
	runInRepo("git", "checkout", "-b", "phone-sync")
	branchStudy := `title "Romans 8"
v11n eng
by human:dylan

@ROM.8.1-2
  mark gold "no condemnation" #justification
  mark blue "law of the Spirit of life" #spirit
  note: #justification
    - Line one of a long passage note.
    - Line two gives context so edits below are well past diff context lines.
    - Line three of the passage note.
    - Line four of the passage note.
    - Line five of the passage note.
`
	if err := os.WriteFile(studyPath, []byte(branchStudy), 0o644); err != nil {
		t.Fatal(err)
	}
	runInRepo("git", "commit", "-am", "phone edits")

	// Back on main: first commit edits deep inside @ROM.8.1-2 to verify passage hunk header
	runInRepo("git", "checkout", "main")
	mainStudyDeep := `title "Romans 8"
v11n eng
by human:dylan

@PSA.23.1
  mark green "The LORD is my shepherd"

@ROM.8.1-2
  mark gold "no condemnation" #justification
  note: #justification
    - Line one of a long passage note.
    - Line two gives context so edits below are well past diff context lines.
    - Line three of the passage note.
    - Line four of the passage note.
    - Line five of the passage note.
    - Line six added on laptop.
`
	if err := os.WriteFile(studyPath, []byte(mainStudyDeep), 0o644); err != nil {
		t.Fatal(err)
	}
	runInRepo("git", "commit", "-am", "laptop note line")

	// Verify passage-aware `git diff` hunk header shows `@ROM.8.1-2`
	diffOut := runInRepo("git", "diff", "HEAD~1", "HEAD", "--", "study.leaf")
	hasPassageHunk := false
	for _, line := range strings.Split(diffOut, "\n") {
		if strings.HasPrefix(line, "@@ ") && strings.Contains(line, "@ROM.8.1-2") {
			hasPassageHunk = true
			break
		}
	}
	if !hasPassageHunk {
		t.Fatalf("expected @@ ... @@ @ROM.8.1-2 hunk header in git diff:\n%s", diffOut)
	}

	// Second commit on main edits the exact same lines under @ROM.8.1-2 as phone-sync
	mainStudy := `title "Romans 8"
v11n eng
by human:dylan

@PSA.23.1
  mark green "The LORD is my shepherd"

@ROM.8.1-2
  mark gold "no condemnation" #justification
  xref -> ROM.5.1 [rel parallel]
  note: #justification
    - Line one of a long passage note.
    - Line two gives context so edits below are well past diff context lines.
    - Line three of the passage note.
    - Line four of the passage note.
    - Line five of the passage note.
    - Line six added on laptop.
`
	if err := os.WriteFile(studyPath, []byte(mainStudy), 0o644); err != nil {
		t.Fatal(err)
	}
	runInRepo("git", "commit", "-am", "laptop xref on same block")

	// Verify real `git merge` succeeds cleanly with zero conflict markers
	runInRepo("git", "merge", "--no-edit", "phone-sync")
	finalBytes, err := os.ReadFile(studyPath)
	if err != nil {
		t.Fatal(err)
	}
	finalStudy := string(finalBytes)
	if strings.Contains(finalStudy, "<<<<<<<") {
		t.Fatalf("unexpected conflict markers after semantic git merge:\n%s", finalStudy)
	}
	if !strings.Contains(finalStudy, "law of the Spirit of life") ||
		!strings.Contains(finalStudy, "xref -> ROM.5.1") ||
		!strings.Contains(finalStudy, "Line six added on laptop.") {
		t.Fatalf("expected edits from both branches after semantic git merge:\n%s", finalStudy)
	}
	if strings.Contains(finalStudy, "The LORD is my shepherd") {
		t.Fatalf("expected phone-sync deletion of @PSA.23.1 mark to be respected:\n%s", finalStudy)
	}

	// Verify top-level hinted draft fence (`::: Prov 16 #sermon`) shows in `git diff` hunk header
	// AND a bare closing `:::` never hijacks the hunk header of a subsequent block.
	draftBase := `title "Draft Diff"
v11n eng
by human:dylan

# Old header comment

::: Prov 16 #sermon
Line 1 of rough sermon notes.
Line 2 of rough sermon notes.
Line 3 of rough sermon notes.
Line 4 of rough sermon notes.
Line 5 of rough sermon notes.
:::

@JHN.1.1
  note:
    - First line in John 1.
    - Second line in John 1.
    - Third line in John 1.
    - Fourth line in John 1.
    - Fifth line in John 1.
`
	draftPath := filepath.Join(repoDir, "draft.leaf")
	if err := os.WriteFile(draftPath, []byte(draftBase), 0o644); err != nil {
		t.Fatal(err)
	}
	runInRepo("git", "add", "draft.leaf")
	runInRepo("git", "commit", "-m", "add draft and John 1")

	draftEdited := strings.Replace(
		strings.Replace(
			draftBase,
			"Line 5 of rough sermon notes.",
			"Line 5 of rough sermon notes.\nLine 6 added inside hinted draft.",
			1,
		),
		"- Fifth line in John 1.",
		"- Fifth line in John 1.\n    - Sixth line in John 1.",
		1,
	)
	if err := os.WriteFile(draftPath, []byte(draftEdited), 0o644); err != nil {
		t.Fatal(err)
	}
	draftDiff := runInRepo("git", "diff", "--", "draft.leaf")
	hasHintedDraftHunk := false
	hasJohnHunk := false
	for _, line := range strings.Split(draftDiff, "\n") {
		if strings.HasPrefix(line, "@@ ") && strings.Contains(line, "::: Prov 16 #sermon") {
			hasHintedDraftHunk = true
		}
		if strings.HasPrefix(line, "@@ ") && strings.Contains(line, "@JHN.1.1") {
			hasJohnHunk = true
		}
		if strings.HasPrefix(line, "@@ ") && strings.HasSuffix(strings.TrimSpace(line), ":::") {
			t.Fatalf("bare closing ::: must never become a hunk header:\n%s", draftDiff)
		}
	}
	if !hasHintedDraftHunk || !hasJohnHunk {
		t.Fatalf("expected both ::: Prov 16 #sermon and @JHN.1.1 hunk headers in diff:\n%s", draftDiff)
	}

	// Verify 3-way comment deletion via real `git merge` (deleting `# Old header comment` stays deleted)
	runInRepo("git", "checkout", "--", "draft.leaf")
	runInRepo("git", "checkout", "-b", "delete-comment")
	noComment := strings.Replace(draftBase, "# Old header comment\n\n", "", 1)
	if err := os.WriteFile(draftPath, []byte(noComment), 0o644); err != nil {
		t.Fatal(err)
	}
	runInRepo("git", "commit", "-am", "delete old header comment")

	runInRepo("git", "checkout", "main")
	withExtraMark := draftBase + "\n@JHN.1.14\n  mark gold \"dwelt among us\"\n"
	if err := os.WriteFile(draftPath, []byte(withExtraMark), 0o644); err != nil {
		t.Fatal(err)
	}
	runInRepo("git", "commit", "-am", "add JHN.1.14 mark")
	runInRepo("git", "merge", "--no-edit", "delete-comment")

	mergedDraftBytes, err := os.ReadFile(draftPath)
	if err != nil {
		t.Fatal(err)
	}
	mergedDraft := string(mergedDraftBytes)
	if strings.Contains(mergedDraft, "# Old header comment") {
		t.Fatalf("deleted header comment resurrected during git merge:\n%s", mergedDraft)
	}
	if !strings.Contains(mergedDraft, "dwelt among us") {
		t.Fatalf("expected main's @JHN.1.14 mark preserved:\n%s", mergedDraft)
	}
}
