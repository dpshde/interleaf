// Command interleaf is the Interleaf CLI and Bubbletea TUI.
//
// It works seamlessly with local `.leaf` files (100% offline, no account required)
// AND remote Interleaf accounts over the minimal `/v1/leaf` API (`GET`/`PATCH`/`PUT`
// + `interleaf-poke-v1` WebSocket pokes + PAT / OAuth 2.1 PKCE).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/dpshde/interleaf/cli/internal/auth"
	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/internal/client"
	"github.com/dpshde/interleaf/cli/internal/editor"
	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/dpshde/interleaf/cli/internal/mcp"
	"github.com/dpshde/interleaf/cli/internal/pretty"
	"github.com/dpshde/interleaf/cli/internal/sshserve"
	"github.com/dpshde/interleaf/cli/internal/store"
	"github.com/dpshde/interleaf/cli/internal/tui"
	"github.com/dpshde/interleaf/cli/internal/webedit"
)

var version = "0.20.5"

type globalOpts struct {
	file   string
	remote bool
	origin string
	token  string
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "interleaf: %v\n", err)
		os.Exit(1)
	}
}

func run(argv []string) error {
	var g globalOpts
	// Parse leading global flags before subcommand
	i := 0
	for i < len(argv) {
		arg := argv[i]
		switch {
		case arg == "-f" || arg == "--file":
			if i+1 >= len(argv) {
				return errors.New("missing path after --file")
			}
			g.file = argv[i+1]
			i += 2
		case strings.HasPrefix(arg, "--file="):
			g.file = strings.TrimPrefix(arg, "--file=")
			i++
		case arg == "--remote":
			g.remote = true
			i++
		case arg == "--origin":
			if i+1 >= len(argv) {
				return errors.New("missing URL after --origin")
			}
			g.origin = argv[i+1]
			i += 2
		case strings.HasPrefix(arg, "--origin="):
			g.origin = strings.TrimPrefix(arg, "--origin=")
			i++
		case arg == "--token":
			if i+1 >= len(argv) {
				return errors.New("missing token after --token")
			}
			g.token = argv[i+1]
			i += 2
		case strings.HasPrefix(arg, "--token="):
			g.token = strings.TrimPrefix(arg, "--token=")
			i++
		case arg == "-h" || arg == "--help":
			printUsage()
			return nil
		case arg == "-v" || arg == "--version":
			fmt.Printf("interleaf %s (Interleaf CLI/TUI)\n", version)
			return nil
		default:
			goto doneGlobal
		}
	}
doneGlobal:
	rest := argv[i:]

	// Default invocation: `interleaf` or `interleaf study.leaf` opens the Bubbletea TUI.
	if len(rest) == 0 {
		return cmdTUI(g, nil)
	}
	if strings.HasSuffix(strings.ToLower(rest[0]), ".leaf") {
		g.file = rest[0]
		return cmdTUI(g, rest[1:])
	}

	cmd := rest[0]
	args := rest[1:]
	switch cmd {
	case "tui", "open":
		return cmdTUI(g, args)
	case "passage", "verse", "text":
		return cmdPassage(args)
	case "read", "cat":
		return cmdRead(g, args)
	case "query", "q":
		return cmdQuery(g, args)
	case "info", "check":
		return cmdInfo(g, cmd == "check", args)
	case "fmt":
		return cmdFmt(g, args)
	case "convert":
		return cmdConvert(g, args)
	case "merge":
		return cmdMerge(args)
	case "git":
		return cmdGit(args)
	case "import":
		return cmdImport(args)
	case "stamp":
		return cmdStamp(g, args)
	case "export":
		return cmdExport(g, args)
	case "sync":
		return cmdSync(args)
	case "bench":
		return cmdBench()
	case "mark":
		return cmdMark(g, args)
	case "note":
		return cmdNote(g, args)
	case "log":
		return cmdLog(g, args)
	case "xref":
		return cmdXref(g, args)
	case "verify":
		return cmdVerify(g, args)
	case "edit":
		return cmdEdit(g, args)
	case "pull":
		return cmdPull(g, args)
	case "push":
		return cmdPush(g, args)
	case "login", "auth":
		return cmdLogin(g, args)
	case "token", "tokens":
		return cmdToken(g, args)
	case "logout":
		return cmdLogout()
	case "status":
		return cmdStatus(g)
	case "mcp":
		return cmdMCP(g, args)
	case "connect":
		return cmdConnect(g, args)
	case "ssh-serve":
		return cmdSSHServe(g, args)
	case "help":
		printUsage()
		return nil
	default:
		if _, ok := bible.LookupPassage(strings.Join(rest, " ")); ok {
			return cmdTUI(g, rest)
		}
		return fmt.Errorf("unknown command %q (run 'interleaf --help')", cmd)
	}
}

// parseFlexFlags parses flags regardless of whether they appear before or after positional arguments.
func parseFlexFlags(fs *flag.FlagSet, args []string) error {
	var flags, pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if strings.HasPrefix(a, "-") && len(a) > 1 {
			flags = append(flags, a)
			name := strings.TrimLeft(a, "-")
			if !strings.Contains(name, "=") {
				if f := fs.Lookup(name); f != nil {
					if bf, ok := f.Value.(interface{ IsBoolFlag() bool }); !ok || !bf.IsBoolFlag() {
						if i+1 >= len(args) {
							return fmt.Errorf("flag needs an argument: %s", a)
						}
						i++
						flags = append(flags, args[i])
					}
				}
			}
		} else {
			pos = append(pos, a)
		}
	}
	return fs.Parse(append(flags, pos...))
}

func openStore(g globalOpts, positionalFile string) (store.Store, error) {
	file := g.file
	if file == "" && positionalFile != "" && strings.HasSuffix(strings.ToLower(positionalFile), ".leaf") {
		file = positionalFile
	}
	return store.Open(store.OpenOptions{
		File:   file,
		Remote: g.remote,
		Origin: g.origin,
		Token:  g.token,
	})
}

func cmdTUI(g globalOpts, args []string) error {
	posFile := ""
	rest := args
	if len(rest) > 0 && strings.HasSuffix(strings.ToLower(rest[0]), ".leaf") {
		posFile = rest[0]
		rest = rest[1:]
	}
	st, err := openStore(g, posFile)
	if err != nil {
		return err
	}
	m := tui.New(st)
	if len(rest) > 0 {
		if pt, ok := bible.ParsePassage(strings.Join(rest, " ")); ok {
			m.SetInitialPassage(pt)
		}
	}
	p := tea.NewProgram(m, tea.WithAltScreen())
	_, err = p.Run()
	return err
}

func cmdRead(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("read", flag.ContinueOnError)
	canonical := fs.Bool("canonical", false, "Format canonically")
	asJSON := fs.Bool("json", false, "Output SPEC.md ParsedDocument JSON")
	asMD := fs.Bool("md", false, "Export clean Markdown")
	asPretty := fs.Bool("pretty", false, "Render calm terminal preview with expanded offline BSB verses")
	width := fs.Int("width", 78, "Target column width for --pretty (default 78)")
	theme := fs.String("theme", os.Getenv("INTERLEAF_THEME"), "Color theme for --pretty: ink (default) or paper")
	noColor := fs.Bool("no-color", os.Getenv("NO_COLOR") != "", "Disable ANSI colors in --pretty output")
	wikilinks := fs.Bool("wikilinks", false, "Use Obsidian [[REF]] wikilinks in Markdown")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	posFile := ""
	if fs.NArg() > 0 {
		posFile = fs.Arg(0)
	}
	st, err := openStore(g, posFile)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	if *asPretty {
		doc, _, err := st.Load(ctx)
		if err != nil {
			return err
		}
		fmt.Print(pretty.Render(doc, pretty.Options{
			Width: *width,
			Theme: *theme,
			Color: !*noColor,
		}))
		return nil
	}
	if *asMD {
		md, err := st.ExportMarkdown(ctx, *wikilinks)
		if err != nil {
			return err
		}
		fmt.Print(md)
		return nil
	}
	if *asJSON {
		doc, _, err := st.Load(ctx)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(doc)
	}
	if rs, ok := st.(*store.RemoteStore); ok {
		txt, _, _, err := rs.Client().GetText(ctx, *canonical, "")
		if err != nil {
			return err
		}
		fmt.Print(txt)
		return nil
	}
	doc, raw, err := st.Load(ctx)
	if err != nil {
		return err
	}
	if *canonical {
		fmt.Print(leaf.Format(doc))
		return nil
	}
	fmt.Print(raw)
	return nil
}

func cmdQuery(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("query", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "Print raw JSON query result")
	countOnly := fs.Bool("count", false, "Print match count only")
	queryFlag := fs.String("query", "", "Explicit query expression")
	queryShort := fs.String("q", "", "Shorthand for --query")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	posArgs := fs.Args()
	expr := strings.TrimSpace(*queryFlag)
	if expr == "" {
		expr = strings.TrimSpace(*queryShort)
	}

	// Support `interleaf query <path...> "<expr>"` for local files or directories
	var pathArgs []string
	if expr != "" {
		pathArgs = posArgs
	} else if len(posArgs) >= 2 {
		split := 0
		for split < len(posArgs)-1 && isExistingLeafOrDir(posArgs[split]) {
			split++
		}
		if split > 0 {
			pathArgs = posArgs[:split]
			expr = strings.Join(posArgs[split:], " ")
		} else {
			expr = strings.Join(posArgs, " ")
		}
	} else if len(posArgs) == 1 {
		expr = posArgs[0]
	}

	if strings.TrimSpace(expr) == "" {
		return errors.New(`usage: interleaf query [path...] "<expr>" [--json|--count] (e.g. interleaf query "notes where ref in ROM.8")`)
	}

	if len(pathArgs) > 0 {
		files, err := loadLeafSources(pathArgs)
		if err != nil {
			return err
		}
		rawRes, rawJSON, err := leaf.EvaluateQueryRaw("", files, expr)
		if err != nil {
			return err
		}
		if !rawRes.OK {
			return formatQueryErrorWithGuide(expr, rawRes.Error)
		}
		if *countOnly {
			fmt.Println(rawRes.Count)
			return nil
		}
		if *asJSON {
			fmt.Println(rawJSON)
			return nil
		}
		printRawQueryItems(rawRes)
		if len(rawRes.Items) == 0 && rawRes.Hint != "" {
			if rawRes.HintQuery != "" {
				fmt.Fprintf(os.Stderr, "hint: %s (try: %s)\n", rawRes.Hint, rawRes.HintQuery)
			} else {
				fmt.Fprintf(os.Stderr, "hint: %s\n", rawRes.Hint)
			}
		}
		return nil
	}

	st, err := openStore(g, "")
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	res, err := st.Query(ctx, expr)
	if err != nil {
		return formatQueryErrorWithGuide(expr, err.Error())
	}
	if *countOnly {
		fmt.Println(res.Count)
		return nil
	}
	if *asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(res)
	}
	if (res.GroupBy != nil || res.Target == "verses" || res.Target == "chapters" || res.Target == "chains") && len(res.Raw) > 0 {
		printRawQueryItems(leaf.RawQueryResult{
			OK:      true,
			Target:  res.Target,
			GroupBy: res.GroupBy,
			Total:   res.Total,
			Count:   res.Count,
			Items:   res.Raw,
		})
		return nil
	}
	if len(res.Items) == 0 && len(res.Raw) == 0 && res.Hint != "" {
		if res.HintQuery != "" {
			fmt.Fprintf(os.Stderr, "hint: %s (try: %s)\n", res.Hint, res.HintQuery)
		} else {
			fmt.Fprintf(os.Stderr, "hint: %s\n", res.Hint)
		}
	}
	for _, a := range res.Items {
		prov := ""
		if a.IsProposed() {
			prov = fmt.Sprintf(" [proposed by %s]", a.Blame.By)
		}
		switch a.Kind {
		case "mark":
			q := ""
			if a.Quote != nil && *a.Quote != "" {
				q = fmt.Sprintf(" %q", *a.Quote)
			}
			fmt.Printf("@%-12s mark %-9s%s%s\n", a.Ref, a.Style, q, prov)
		case "note":
			first := strings.SplitN(strings.ReplaceAll(a.Text, "\r\n", "\n"), "\n", 2)[0]
			fmt.Printf("@%-12s note %s%s\n", a.Ref, first, prov)
		case "xref":
			arrow := "->"
			if a.Bidirectional {
				arrow = "<->"
			}
			fmt.Printf("@%-12s xref %s @%s (%s)%s\n", a.From, arrow, a.To, a.Rel, prov)
		case "read":
			plan := ""
			if a.Plan != nil && *a.Plan != "" {
				plan = " [" + *a.Plan + "]"
			}
			fmt.Printf("@%-12s read %s%s\n", a.Ref, a.Date, plan)
		}
	}
	return nil
}

func formatQueryErrorWithGuide(expr, errMsg string) error {
	guide := leaf.GuideQuery(expr, errMsg, "")
	if guide.Message == "" && len(guide.Chips) == 0 {
		return errors.New(errMsg)
	}
	if len(guide.Chips) > 0 && guide.Chips[0].Query != "" {
		return fmt.Errorf("%s\n  hint: %s (try: %s)", errMsg, guide.Message, guide.Chips[0].Query)
	}
	return fmt.Errorf("%s\n  hint: %s", errMsg, guide.Message)
}

func printRawQueryItems(res leaf.RawQueryResult) {
	lastGroup := "\x00"
	for _, it := range res.Items {
		if res.GroupBy != nil && *res.GroupBy != "" && it.GroupKey != lastGroup {
			if lastGroup != "\x00" {
				fmt.Println()
			}
			fmt.Printf("[%s]\n", it.GroupKey)
			lastGroup = it.GroupKey
		}
		fileTag := ""
		if it.File != "" {
			fileTag = fmt.Sprintf(" (%s)", it.File)
		}
		prov := ""
		if it.Blame != nil && it.Blame.Status == "proposed" {
			prov = fmt.Sprintf(" [proposed by %s]", it.Blame.By)
		}
		fmt.Printf("@%-12s %-5s %s%s%s\n", it.Ref, it.Kind, it.Snippet, prov, fileTag)
	}
}

func cmdInfo(g globalOpts, strictCheck bool, args []string) error {
	fs := flag.NewFlagSet("check", flag.ContinueOnError)
	strictWarnings := fs.Bool("strict", false, "Fail on warnings such as unrecognized [meta] (W004)")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	posArgs := fs.Args()

	// Multi-file or directory validation/summary when 1+ paths include a directory or multiple paths
	if len(posArgs) > 1 || (len(posArgs) == 1 && func() bool { fi, err := os.Stat(posArgs[0]); return err == nil && fi.IsDir() }()) {
		files, err := loadLeafSources(posArgs)
		if err != nil {
			return err
		}
		doc := leaf.MergeDocuments(files)
		s := doc.Summary()
		fmt.Printf("Files:     %d\n", len(files))
		fmt.Printf("Artifacts: %d marks, %d notes, %d xrefs, %d reads, %d chains, %d rules\n",
			s.Marks, s.Notes, s.Xrefs, s.Reads, s.Chains, s.Rules)
		fmt.Printf("Blame:     %d proposed (AI awaiting verification), %d human-verified\n", s.Proposed, s.Verified)
		warnings := 0
		for _, d := range doc.Diagnostics {
			if d.Severity == "warning" {
				warnings++
			}
			prefix := ""
			if d.SourceFile != "" {
				prefix = d.SourceFile + ":"
			}
			fmt.Printf("  %sline %d [%s %s]: %s\n", prefix, d.Line, d.Severity, d.Code, d.Message)
		}
		if strictCheck && s.Errors > 0 {
			return fmt.Errorf("%d validation error(s) found", s.Errors)
		}
		if *strictWarnings && warnings > 0 {
			return fmt.Errorf("%d validation warning(s) found (--strict)", warnings)
		}
		return nil
	}

	posFile := ""
	if len(posArgs) > 0 {
		posFile = posArgs[0]
	}
	st, err := openStore(g, posFile)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	doc, _, err := st.Load(ctx)
	if err != nil {
		return err
	}
	info := st.Info()
	s := doc.Summary()
	title := ""
	if doc.Header.Title != nil {
		title = *doc.Header.Title
	}
	actor := ""
	if doc.Header.By != nil {
		actor = *doc.Header.By
	}
	fmt.Printf("Source:    %s (%s)\n", info.Target, info.Kind)
	if title != "" {
		fmt.Printf("Title:     %s\n", title)
	}
	if actor != "" {
		fmt.Printf("Author:    %s\n", actor)
	}
	if info.Kind == store.KindRemote {
		fmt.Printf("Revision:  %d (%s)\n", info.Rev, info.ETag)
	}
	fmt.Printf("Artifacts: %d marks, %d notes, %d xrefs, %d reads, %d chains, %d rules\n",
		s.Marks, s.Notes, s.Xrefs, s.Reads, s.Chains, s.Rules)
	fmt.Printf("Blame:     %d proposed (AI awaiting verification), %d human-verified\n", s.Proposed, s.Verified)
	warnings := 0
	for _, d := range doc.Diagnostics {
		if d.Severity == "warning" {
			warnings++
		}
		fmt.Printf("  line %d [%s %s]: %s\n", d.Line, d.Severity, d.Code, d.Message)
	}
	if strictCheck && s.Errors > 0 {
		return fmt.Errorf("%d validation error(s) found", s.Errors)
	}
	if *strictWarnings && warnings > 0 {
		return fmt.Errorf("%d validation warning(s) found (--strict)", warnings)
	}
	return nil
}

func cmdMark(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("mark", flag.ContinueOnError)
	tagFlag := fs.String("tag", "", "Comma- or space-separated tags (e.g. #grace)")
	trFlag := fs.String("tr", "", "Translation code (e.g. BSB, ESV)")
	byFlag := fs.String("by", "", "Optional actor override (e.g. ai:helper)")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 2 {
		return errors.New(`usage: interleaf mark <REF> <style> ["quote"] [--tag #grace] [--tr BSB]`)
	}
	ref := leaf.NormalizeRef(fs.Arg(0))
	style := strings.ToLower(fs.Arg(1))
	if !leaf.ValidStyles[style] {
		return fmt.Errorf("unknown style %q (use gold, blue, green, pink, purple, orange, or underline)", style)
	}
	quote := ""
	if fs.NArg() >= 3 {
		quote = strings.Join(fs.Args()[2:], " ")
	}
	var stmt strings.Builder
	stmt.WriteString("  mark " + style)
	if quote != "" {
		stmt.WriteString(fmt.Sprintf(" %q", quote))
	}
	for _, t := range splitTags(*tagFlag) {
		stmt.WriteString(" " + t)
	}
	if tr := strings.ToUpper(strings.TrimSpace(*trFlag)); tr != "" {
		stmt.WriteString(fmt.Sprintf(" [tr %s]", tr))
	}
	stmt.WriteByte('\n')

	st, err := openStore(g, "")
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := st.PatchFragment(ctx, leaf.BuildFragment(*byFlag, ref, stmt.String())); err != nil {
		return err
	}
	fmt.Printf("Marked @%s (%s)\n", ref, style)
	return nil
}

func cmdNote(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("note", flag.ContinueOnError)
	tagFlag := fs.String("tag", "", "Tags (e.g. #study)")
	byFlag := fs.String("by", "", "Actor override (e.g. ai:study-agent for leaf:propose)")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 2 {
		return errors.New(`usage: interleaf note <REF> "<text>" (or '-' to read stdin) [--tag #study] [--by ai:...]`)
	}
	ref := leaf.NormalizeRef(fs.Arg(0))
	text := strings.Join(fs.Args()[1:], " ")
	if text == "-" {
		raw, err := io.ReadAll(os.Stdin)
		if err != nil {
			return err
		}
		text = strings.TrimSpace(string(raw))
	}
	if strings.TrimSpace(text) == "" {
		return errors.New("note text cannot be empty")
	}
	tags := splitTags(*tagFlag)
	tagPart := ""
	if len(tags) > 0 {
		tagPart = " " + strings.Join(tags, " ")
	}
	var b strings.Builder
	b.WriteString("  note:" + tagPart + "\n")
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			b.WriteByte('\n')
		} else {
			b.WriteString("    " + line + "\n")
		}
	}
	stmt := b.String()

	st, err := openStore(g, "")
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := st.PatchFragment(ctx, leaf.BuildFragment(*byFlag, ref, stmt)); err != nil {
		return err
	}
	fmt.Printf("Saved margin note on @%s\n", ref)
	return nil
}

func cmdLog(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("log", flag.ContinueOnError)
	dateFlag := fs.String("date", time.Now().Format("2006-01-02"), "ISO date YYYY-MM-DD")
	planFlag := fs.String("plan", "", "Reading plan name")
	trFlag := fs.String("tr", "", "Translation code")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() == 0 {
		return errors.New(`usage: interleaf log <REF...> [--plan "Bible in a Year"] [--date YYYY-MM-DD]`)
	}
	var meta []string
	if p := strings.TrimSpace(*planFlag); p != "" {
		meta = append(meta, fmt.Sprintf("plan %q", p))
	}
	if tr := strings.ToUpper(strings.TrimSpace(*trFlag)); tr != "" {
		meta = append(meta, "tr "+tr)
	}
	metaStr := ""
	if len(meta) > 0 {
		metaStr = " [" + strings.Join(meta, ", ") + "]"
	}
	var frag strings.Builder
	for i, rawRef := range fs.Args() {
		if i > 0 {
			frag.WriteByte('\n')
		}
		fmt.Fprintf(&frag, "@%s\n  read %s%s\n", leaf.NormalizeRef(rawRef), *dateFlag, metaStr)
	}
	st, err := openStore(g, "")
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := st.PatchFragment(ctx, frag.String()); err != nil {
		return err
	}
	fmt.Printf("Logged read on %s (%s)\n", strings.Join(fs.Args(), ", "), *dateFlag)
	return nil
}

func cmdXref(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("xref", flag.ContinueOnError)
	relFlag := fs.String("rel", "see", "Relation: quotes|alludes|fulfills|parallel|contrasts|see")
	bidir := fs.Bool("bidir", false, "Bidirectional (<->)")
	byFlag := fs.String("by", "", "Optional actor override")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 2 {
		return errors.New(`usage: interleaf xref <FROM> <TO> [--rel fulfills] [--bidir]`)
	}
	from := leaf.NormalizeRef(fs.Arg(0))
	to := leaf.NormalizeRef(fs.Arg(1))
	rel := strings.ToLower(strings.TrimSpace(*relFlag))
	if !leaf.ValidRels[rel] {
		return fmt.Errorf("unknown relation %q", rel)
	}
	arrow := "->"
	if *bidir {
		arrow = "<->"
	}
	meta := ""
	if rel != "see" {
		meta = fmt.Sprintf(" [rel %s]", rel)
	}
	stmt := fmt.Sprintf("  xref %s %s%s\n", arrow, to, meta)
	st, err := openStore(g, "")
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := st.PatchFragment(ctx, leaf.BuildFragment(*byFlag, from, stmt)); err != nil {
		return err
	}
	fmt.Printf("Linked @%s %s @%s (%s)\n", from, arrow, to, rel)
	return nil
}

func cmdVerify(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("verify", flag.ContinueOnError)
	byFlag := fs.String("by", "", "Verifying human actor (defaults to document header by)")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() == 0 {
		return errors.New("usage: interleaf verify <REF|artifact-id>")
	}
	target := strings.TrimSpace(fs.Arg(0))
	st, err := openStore(g, "")
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	doc, _, err := st.Load(ctx)
	if err != nil {
		return err
	}
	actor := strings.TrimSpace(*byFlag)
	if actor == "" && doc.Header.By != nil && strings.HasPrefix(*doc.Header.By, "human:") {
		actor = *doc.Header.By
	}
	if actor == "" {
		actor = "human:reader"
	}
	today := time.Now().Format("2006-01-02")
	normRef := leaf.NormalizeRef(strings.TrimPrefix(target, "@"))

	updated := leaf.Clone(doc)
	count := 0
	for _, a := range doc.VisibleArtifacts() {
		if !a.IsProposed() {
			continue
		}
		if a.ID == target || leaf.RefInScope(a.PrimaryRef(), normRef) {
			var ok bool
			updated, ok = leaf.VerifyArtifact(updated, a.ID, actor, today)
			if ok {
				count++
			}
		}
	}
	if count == 0 {
		return fmt.Errorf("no proposed AI artifacts matched %q", target)
	}
	if _, _, err := st.SaveDocument(ctx, updated); err != nil {
		return err
	}
	fmt.Printf("Verified %d proposed artifact(s) as %s (%s)\n", count, actor, today)
	return nil
}

func cmdEdit(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("edit", flag.ContinueOnError)
	useWeb := fs.Bool("web", false, "Open native WebKit overlay (`leaf browser --overlay`) or local web editor")
	useTUI := fs.Bool("tui", false, "Use terminal single-pane .leaf editor")
	noOpen := fs.Bool("no-open", false, "With --web: print loopback URL without launching a browser/overlay")
	addr := fs.String("addr", "127.0.0.1:0", "With --web: loopback bind address")
	external := fs.Bool("external", false, "Open in external $VISUAL / $EDITOR instead of built-in editor")
	startPretty := fs.Bool("pretty", false, "Start in Pretty view (Cmd+E in web, Ctrl+P in TUI)")
	theme := fs.String("theme", os.Getenv("INTERLEAF_THEME"), "Pretty view color theme: ink or paper")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	posFile := ""
	if fs.NArg() > 0 {
		posFile = fs.Arg(0)
	}
	st, err := openStore(g, posFile)
	if err != nil {
		return err
	}
	if *useWeb || (!*useTUI && !*external && webedit.HasOverlayBrowser()) {
		return webedit.Run(st, webedit.Options{
			StartPretty: *startPretty,
			NoOpen:      *noOpen,
			Addr:        *addr,
		})
	}
	if !*external {
		opts := editor.Options{
			StartPretty: *startPretty,
			Theme:       *theme,
		}
		if rs, ok := st.(*store.RemoteStore); ok {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			opts.Spaces = buildRemoteSpaces(ctx, rs.Client(), rs)
			cancel()
		}
		return editor.Run(st, opts)
	}

	ed := strings.TrimSpace(os.Getenv("VISUAL"))
	if ed == "" {
		ed = strings.TrimSpace(os.Getenv("EDITOR"))
	}
	if ed == "" {
		ed = "vi"
	}
	parts := strings.Fields(ed)

	if ls, ok := st.(*store.LocalStore); ok {
		ctx := context.Background()
		if _, err := os.Stat(ls.Path()); os.IsNotExist(err) {
			_, raw, _ := ls.Load(ctx)
			_ = os.WriteFile(ls.Path(), []byte(raw), 0o644)
		}
		c := exec.Command(parts[0], append(parts[1:], ls.Path())...)
		c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
		return c.Run()
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, raw, err := st.Load(ctx)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp("", "interleaf-*.leaf")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, _ = tmp.WriteString(raw)
	_ = tmp.Close()

	c := exec.Command(parts[0], append(parts[1:], tmp.Name())...)
	c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := c.Run(); err != nil {
		return err
	}
	after, err := os.ReadFile(tmp.Name())
	if err != nil {
		return err
	}
	if string(after) == raw {
		fmt.Println("No changes.")
		return nil
	}
	saveCtx, saveCancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer saveCancel()
	if _, _, err := st.SaveRaw(saveCtx, string(after)); err != nil {
		return err
	}
	fmt.Println("Saved to remote /v1/leaf.")
	return nil
}

func cmdPull(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("pull", flag.ContinueOnError)
	canonical := fs.Bool("canonical", false, "Pull canonical formatted .leaf")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	outPath := "study.leaf"
	if fs.NArg() > 0 {
		outPath = fs.Arg(0)
	}
	cfg, err := auth.Resolve(g.origin, g.token)
	if err != nil {
		return err
	}
	if cfg == nil {
		return errors.New("not signed in; run 'interleaf login' first")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	txt, etag, _, err := client.New(cfg.Origin, cfg.Token).GetText(ctx, *canonical, "")
	if err != nil {
		return err
	}
	ls := store.NewLocalStore(outPath)
	if _, _, err := ls.SaveRaw(ctx, txt); err != nil {
		return err
	}
	fmt.Printf("Pulled %s (%s) -> %s\n", cfg.Origin+"/v1/leaf", etag, outPath)
	return nil
}

func cmdPush(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("push", flag.ContinueOnError)
	patchMode := fs.Bool("patch", false, "Additive union merge via PATCH /v1/leaf instead of PUT")
	forceShrink := fs.Bool("force", false, "Allow catastrophic shrink (>=20 entries & >=25% drop) via X-Leaf-Allow-Shrink: true")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	inPath := "study.leaf"
	if fs.NArg() > 0 {
		inPath = fs.Arg(0)
	}
	raw, err := os.ReadFile(inPath)
	if err != nil {
		return err
	}
	cfg, err := auth.Resolve(g.origin, g.token)
	if err != nil {
		return err
	}
	if cfg == nil {
		return errors.New("not signed in; run 'interleaf login' first")
	}
	cli := client.New(cfg.Origin, cfg.Token)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	if *patchMode {
		res, err := cli.Patch(ctx, string(raw), "")
		if err != nil {
			return err
		}
		fmt.Printf("Merged %s -> %s (rev %d, +%d artifacts)\n", inPath, cfg.Origin+"/v1/leaf", res.Rev, res.Added)
		return nil
	}
	etag, err := cli.Head(ctx)
	if err != nil {
		return err
	}
	res, err := cli.PutWithShrink(ctx, string(raw), etag, "", *forceShrink)
	if err != nil {
		return err
	}
	fmt.Printf("Pushed %s -> %s (rev %d, %s)\n", inPath, cfg.Origin+"/v1/leaf", res.Rev, res.Strategy)
	return nil
}

func cmdLogin(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("login", flag.ContinueOnError)
	tokenFlag := fs.String("token", g.token, "Save a Personal Access Token (sv2.*) directly without opening a browser")
	originFlag := fs.String("origin", g.origin, "Interleaf API origin (default https://account.route.bible)")
	scopeFlag := fs.String("scope", auth.DefaultScope, "OAuth scope (e.g. 'leaf:read leaf:write' or 'leaf:propose')")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	origin := strings.TrimSpace(*originFlag)
	if origin == "" {
		origin = auth.DefaultOrigin
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	if tok := strings.TrimSpace(*tokenFlag); tok != "" {
		cli := client.New(origin, tok)
		if _, err := cli.Head(ctx); err != nil {
			return fmt.Errorf("token check failed: %w", err)
		}
		cfg := &auth.Config{Origin: origin, Token: tok, Scope: *scopeFlag}
		if err := auth.Save(cfg); err != nil {
			return err
		}
		p, _ := auth.ConfigPath()
		fmt.Printf("Saved token for %s (%s)\n", origin, p)
		return nil
	}

	cfg, err := auth.LoginBrowser(ctx, origin, *scopeFlag, func(authURL string) {
		fmt.Printf("Opening browser to sign in:\n  %s\nWaiting for callback...\n", authURL)
	})
	if err != nil {
		return err
	}
	if err := auth.Save(cfg); err != nil {
		return err
	}
	who := cfg.UserName
	if who == "" {
		who = cfg.UserID
	}
	fmt.Printf("Signed in as %s on %s.\n", who, cfg.Origin)
	return nil
}

func cmdLogout() error {
	if err := auth.Clear(); err != nil {
		return err
	}
	fmt.Println("Removed saved Interleaf credentials.")
	return nil
}

func cmdToken(g globalOpts, args []string) error {
	sub := "list"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub = strings.ToLower(strings.TrimSpace(args[0]))
		rest = args[1:]
	}
	cfg, err := auth.Resolve(g.origin, g.token)
	if err != nil {
		return err
	}
	if cfg == nil {
		return errors.New("not signed in; run 'interleaf login' first")
	}
	cli := client.New(cfg.Origin, cfg.Token)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	switch sub {
	case "list", "ls":
		fs := flag.NewFlagSet("token list", flag.ContinueOnError)
		asJSON := fs.Bool("json", false, "Output raw JSON")
		if err := parseFlexFlags(fs, rest); err != nil {
			return err
		}
		grants, err := cli.ListGrants(ctx)
		if err != nil {
			return err
		}
		var pats []client.GrantRecord
		for _, gr := range grants {
			if strings.HasPrefix(gr.ClientID, "pat:") {
				pats = append(pats, gr)
			}
		}
		if *asJSON {
			enc := json.NewEncoder(os.Stdout)
			enc.SetIndent("", "  ")
			return enc.Encode(pats)
		}
		if len(pats) == 0 {
			fmt.Println("No API keys yet. Create one with: interleaf token create <name> [--scope propose|read|write]")
			return nil
		}
		for _, k := range pats {
			name := strings.TrimPrefix(k.ClientID, "pat:")
			exp := ""
			if k.ExpiresAt > 0 {
				exp = time.Unix(k.ExpiresAt, 0).UTC().Format("2006-01-02")
			}
			fmt.Printf("%-18s %-20s %-18s exp %s\n", k.ID, name, strings.Join(k.Scopes, ","), exp)
		}
		return nil

	case "create", "new", "mint":
		fs := flag.NewFlagSet("token create", flag.ContinueOnError)
		scopeFlag := fs.String("scope", "propose", "Scope preset (propose|read|write) or explicit scope list")
		daysFlag := fs.Int("days", 365, "Expiry in days (1-365)")
		asJSON := fs.Bool("json", false, "Output raw JSON")
		if err := parseFlexFlags(fs, rest); err != nil {
			return err
		}
		name := strings.TrimSpace(strings.Join(fs.Args(), " "))
		if name == "" {
			return errors.New("usage: interleaf token create <name> [--scope propose|read|write] [--days 365]")
		}
		var scopes []string
		switch strings.ToLower(strings.TrimSpace(*scopeFlag)) {
		case "", "propose":
			scopes = []string{"leaf:propose"}
		case "read":
			scopes = []string{"leaf:read"}
		case "write":
			scopes = []string{"leaf:write"}
		default:
			scopes = strings.Fields(strings.ReplaceAll(*scopeFlag, ",", " "))
		}
		created, err := cli.CreatePersonalAccessToken(ctx, name, scopes, *daysFlag)
		if err != nil {
			return err
		}
		if *asJSON {
			enc := json.NewEncoder(os.Stdout)
			enc.SetIndent("", "  ")
			return enc.Encode(created)
		}
		fmt.Printf("%s\n", created.Token)
		fmt.Fprintf(os.Stderr, "Created API key %s (%s, scopes: %s) — shown once.\n", created.ID, strings.TrimPrefix(created.ClientID, "pat:"), strings.Join(created.Scopes, ", "))
		return nil

	case "revoke", "rm", "delete":
		fs := flag.NewFlagSet("token revoke", flag.ContinueOnError)
		if err := parseFlexFlags(fs, rest); err != nil {
			return err
		}
		if fs.NArg() == 0 {
			return errors.New("usage: interleaf token revoke <id>")
		}
		id := strings.TrimSpace(fs.Arg(0))
		if err := cli.RevokeGrant(ctx, id); err != nil {
			return err
		}
		fmt.Printf("Revoked API key %s.\n", id)
		return nil

	default:
		return fmt.Errorf("unknown token subcommand %q (use: list, create, revoke)", sub)
	}
}

func cmdPassage(args []string) error {
	fs := flag.NewFlagSet("passage", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "Output structured passage JSON")
	plain := fs.Bool("plain", false, "Output inline plain text without header")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() == 0 {
		return errors.New(`usage: interleaf passage "<ref>" [--plain|--json] (e.g. interleaf passage "Romans 8:28-30" or interleaf passage isa 52:13-53:12)`)
	}
	query := strings.Join(fs.Args(), " ")
	pp, ok := bible.LookupPassage(query)
	if !ok {
		return fmt.Errorf("unknown passage %q (try e.g. 'Romans 8:28-30', 'jn 3:16', 'isa 52:13-53:12', or 'ps 23')", query)
	}
	if *asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(pp)
	}
	if *plain {
		fmt.Println(pp.InlineText())
		return nil
	}
	fmt.Println(pp.FormattedBlock())
	return nil
}

func cmdMCP(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("mcp", flag.ContinueOnError)
	fileFlag := fs.String("file", g.file, "Use a specific local .leaf file (100% offline)")
	fileShort := fs.String("f", "", "Shorthand for --file")
	remoteFlag := fs.Bool("remote", g.remote, "Force remote /v1/leaf even when local .leaf files exist")
	originFlag := fs.String("origin", g.origin, "Override Interleaf API origin")
	tokenFlag := fs.String("token", g.token, "Override Bearer token")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if *fileShort != "" {
		g.file = *fileShort
	} else if *fileFlag != "" {
		g.file = *fileFlag
	}
	g.remote = *remoteFlag
	g.origin = *originFlag
	g.token = *tokenFlag

	posFile := ""
	if fs.NArg() > 0 {
		posFile = fs.Arg(0)
	}
	st, err := openStore(g, posFile)
	if err != nil {
		return err
	}
	return mcp.NewServer(st).SetVersion(version).ServeStdio(context.Background(), os.Stdin, os.Stdout)
}

func cmdStatus(g globalOpts) error {
	st, err := openStore(g, "")
	if err != nil {
		return err
	}
	info := st.Info()
	fmt.Printf("Active source: %s (%s)\n", info.Target, info.Kind)
	cfg, _ := auth.Load()
	if cfg == nil {
		fmt.Println("Remote auth:   not signed in (local mode works offline; run 'interleaf login' for remote sync)")
	} else {
		who := cfg.UserName
		if who == "" {
			who = cfg.UserID
		}
		if who == "" {
			who = "PAT"
		}
		fmt.Printf("Remote auth:   %s on %s\n", who, cfg.Origin)
	}
	if cwd, err := os.Getwd(); err == nil {
		matches, _ := filepath.Glob(filepath.Join(cwd, "*.leaf"))
		if len(matches) > 0 {
			names := make([]string, len(matches))
			for i, m := range matches {
				names[i] = filepath.Base(m)
			}
			fmt.Printf("Local files:   %s\n", strings.Join(names, ", "))
		}
	}
	return nil
}

func splitTags(raw string) []string {
	raw = strings.ReplaceAll(raw, ",", " ")
	var out []string
	for _, tok := range strings.Fields(raw) {
		if nt := leaf.NormalizeTag(tok); nt != "" {
			out = append(out, nt)
		}
	}
	return out
}

type connectTarget struct {
	kind   string // "handoff", "live", or ""
	origin string
	token  string
}

func parseConnectTarget(raw, defaultOrigin string) connectTarget {
	trimmed := strings.TrimSpace(raw)
	origin := strings.TrimRight(strings.TrimSpace(defaultOrigin), "/")
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
		if u, err := url.Parse(trimmed); err == nil && u.Scheme != "" && u.Host != "" {
			origin = u.Scheme + "://" + u.Host
			frag := strings.TrimSpace(u.Fragment)
			if strings.HasPrefix(frag, "h1_") {
				return connectTarget{kind: "handoff", origin: origin, token: frag}
			}
			p := strings.Trim(u.Path, "/")
			if strings.HasPrefix(p, "live/") {
				tok := strings.TrimSuffix(strings.TrimPrefix(p, "live/"), ".leaf")
				if strings.HasPrefix(tok, "lf1.") {
					return connectTarget{kind: "live", origin: origin, token: tok}
				}
			}
		}
	}
	if strings.HasPrefix(trimmed, "h1_") {
		return connectTarget{kind: "handoff", origin: origin, token: trimmed}
	}
	cleanLive := strings.TrimSuffix(trimmed, ".leaf")
	if strings.HasPrefix(cleanLive, "lf1.") {
		return connectTarget{kind: "live", origin: origin, token: cleanLive}
	}
	return connectTarget{origin: origin}
}

func buildRemoteSpaces(ctx context.Context, cl *client.Client, st *store.RemoteStore) []editor.SpaceOption {
	spaces := []editor.SpaceOption{
		{
			ID:       "primary",
			Label:    "study.leaf (My Study)",
			ReadOnly: false,
			Load: func(lctx context.Context) (store.Store, *leaf.Document, string, error) {
				doc, raw, err := st.Load(lctx)
				return st, doc, raw, err
			},
		},
	}
	if shares, err := cl.ListLiveShares(ctx); err == nil {
		for _, sh := range shares {
			share := sh
			lbl := share.Title
			if lbl == "" {
				lbl = share.ScopeRef
			}
			if lbl == "" {
				lbl = "Live Space"
			}
			spaces = append(spaces, editor.SpaceOption{
				ID:       share.ID,
				Label:    lbl,
				ReadOnly: true,
				Load: func(lctx context.Context) (store.Store, *leaf.Document, string, error) {
					raw, etag, _, err := client.FetchLiveSpaceIfModified(lctx, cl.Origin, share.Token, "")
					if err != nil {
						return nil, nil, "", err
					}
					ro := store.NewLiveSpaceStore(cl.Origin, share.Token, lbl, raw, etag)
					return ro, leaf.Parse(raw), raw, nil
				},
			})
		}
	}
	return spaces
}

func cmdConnect(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("connect", flag.ContinueOnError)
	theme := fs.String("theme", os.Getenv("INTERLEAF_THEME"), "Editor theme: ink or paper")
	startPretty := fs.Bool("pretty", false, "Start in Pretty view")
	noSave := fs.Bool("no-save", false, "Do not save redeemed credentials to local XDG config")
	fs.Usage = func() {
		fmt.Println("Usage: interleaf connect <h1_code | handoff-url | lf1_live_token> [passage|spaces]")
	}
	if err := parseFlexFlags(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}

	origin := firstNonEmpty(g.origin, os.Getenv("INTERLEAF_ORIGIN"), auth.DefaultOrigin)
	if fs.NArg() == 0 {
		// No code provided: open existing signed-in remote `.leaf` in the Web-RAW terminal editor.
		g.remote = true
		st, err := openStore(g, "")
		if err != nil {
			return errors.New("missing Quick Connect code (usage: interleaf connect <h1_code | handoff-url | lf1...>)")
		}
		opts := editor.Options{StartPretty: *startPretty, Theme: *theme}
		if rs, ok := st.(*store.RemoteStore); ok {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			opts.Spaces = buildRemoteSpaces(ctx, rs.Client(), rs)
			cancel()
		}
		return editor.Run(st, opts)
	}

	target := parseConnectTarget(fs.Arg(0), origin)
	extraArg := ""
	if fs.NArg() > 1 {
		extraArg = strings.TrimSpace(strings.Join(fs.Args()[1:], " "))
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	switch target.kind {
	case "live":
		raw, etag, _, err := client.FetchLiveSpaceIfModified(ctx, target.origin, target.token, "")
		if err != nil {
			return err
		}
		doc := leaf.Parse(raw)
		lbl := "live-space.leaf"
		if doc.Header.Title != nil && strings.TrimSpace(*doc.Header.Title) != "" {
			lbl = strings.TrimSpace(*doc.Header.Title)
		}
		ro := store.NewLiveSpaceStore(target.origin, target.token, lbl, raw, etag)
		opts := editor.Options{
			StartPretty: *startPretty,
			Theme:       *theme,
			ReadOnly:    true,
			SSHTag:      "live-space",
		}
		if extraArg != "" {
			opts.InitialRef = extraArg
		}
		return editor.Run(ro, opts)

	case "handoff":
		redeemed, err := client.RedeemBrowserHandoff(ctx, target.origin, target.token)
		if err != nil {
			return err
		}
		actorSlug := strings.ToLower(strings.TrimSpace(redeemed.User.Name))
		actorSlug = strings.ReplaceAll(actorSlug, " ", "-")
		if actorSlug == "" {
			actorSlug = "reader"
		}
		actor := "human:" + actorSlug
		if !*noSave {
			_ = auth.Save(&auth.Config{
				Origin:       target.origin,
				Token:        redeemed.AccessToken,
				RefreshToken: redeemed.RefreshToken,
				Scope:        redeemed.Scope,
				UserID:       redeemed.User.ID,
				UserName:     redeemed.User.Name,
				Actor:        actor,
			})
		}
		cl := client.New(target.origin, redeemed.AccessToken)
		st := store.NewRemoteStore(cl)
		opts := editor.Options{
			StartPretty: *startPretty,
			Theme:       *theme,
			Actor:       actor,
			SSHTag:      "live",
			Spaces:      buildRemoteSpaces(ctx, cl, st),
		}
		if strings.EqualFold(extraArg, "spaces") {
			opts.OpenSpaces = true
		} else if extraArg != "" {
			opts.InitialRef = extraArg
		}
		return editor.Run(st, opts)

	default:
		return fmt.Errorf("unrecognized connect target %q (expected h1_... code, /auth/handoff#... URL, or lf1... Live Space)", fs.Arg(0))
	}
}

func cmdSSHServe(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("ssh-serve", flag.ContinueOnError)
	addr := fs.String("addr", envDefault("INTERLEAF_SSH_ADDR", "127.0.0.1:2222"), "TCP listen address (e.g. :2222)")
	hostKey := fs.String("host-key", envDefault("INTERLEAF_SSH_HOST_KEY_PATH", ".interleaf-ssh-ed25519"), "Path to persisted Ed25519 PEM host key")
	origin := fs.String("origin", firstNonEmpty(g.origin, os.Getenv("INTERLEAF_ORIGIN")), "Hosted Interleaf Worker origin (enables handoff codes, SSH key auth, and Live Spaces)")
	gwSecret := fs.String("gateway-secret", os.Getenv("INTERLEAF_SSH_GATEWAY_SECRET"), "Shared gateway secret for /auth/handoff/redeem-ssh & /auth/ssh/lookup")
	theme := fs.String("theme", os.Getenv("INTERLEAF_THEME"), "Default editor theme: ink or paper")
	maxSess := fs.Int("max-sessions", 64, "Maximum concurrent SSH sessions")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	localFile := strings.TrimSpace(g.file)
	if localFile == "" && fs.NArg() > 0 {
		localFile = strings.TrimSpace(fs.Arg(0))
	}
	if localFile == "" && strings.TrimSpace(*origin) == "" {
		localFile = "study.leaf"
	}

	srv, err := sshserve.Start(sshserve.Config{
		ListenAddr:    *addr,
		HostKeyPath:   *hostKey,
		HostKeyPEM:    os.Getenv("INTERLEAF_SSH_HOST_KEY"),
		LocalFile:     localFile,
		Origin:        strings.TrimSpace(*origin),
		GatewaySecret: strings.TrimSpace(*gwSecret),
		DefaultTheme:  strings.TrimSpace(*theme),
		MaxSessions:   *maxSess,
		LogWriter:     os.Stderr,
	})
	if err != nil {
		return err
	}
	defer srv.Close()

	fmt.Printf("interleaf ssh-serve %s\n", version)
	fmt.Printf("  Listen:    %s\n", srv.Addr().String())
	fmt.Printf("  Host key:  %s\n", srv.HostFingerprint())
	if localFile != "" {
		fmt.Printf("  Mode:      local (%s)\n", localFile)
	} else {
		fmt.Printf("  Mode:      hosted (%s)\n", strings.TrimSpace(*origin))
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return srv.Serve(ctx)
}

func envDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func printUsage() {
	fmt.Print(`interleaf — The Interleaf CLI, Bubbletea TUI & stdio MCP server (powered by Rust WASM)

Usage:
  interleaf [file.leaf] [passage]                        Open interactive TUI (optionally at e.g. 'rom 8' or 'isa 53:5')
  interleaf passage <REF> [--plain|--json]               Pull offline BSB text for any verse, range, chapter, or span
  interleaf read [file.leaf] [--pretty|--canonical|--json|--md [--wikilinks]]
  interleaf query [path...] "<expr>" [--json|--count]    Run Part II query (local file(s)/dir or /v1/leaf?q=)
  interleaf info | check [path...]                       Summary counts, provenance, and strict diagnostics
  interleaf fmt [--write] [--order <mode>] [--scope <REF>] [path...]
                                                         Canonicalize & optionally reorder .leaf file(s), directories, or one chapter/book scope
  interleaf convert [--write] [--scope <REF>] [--hint <text>] [--keep-note] [path...]
                                                         Convert fenced draft blocks (:::...:::) into proposed @REF entries offline (v6-Det)
  interleaf merge <path...> [options]                    Collapse 1+ .leaf files/dirs (or --git-driver %O %A %B for Git 3-way merge)
  interleaf git setup [--global|--print]                 Configure Git semantic 3-way merge driver and @REF diff headers for *.leaf
  interleaf import <path... | -> [options]               Import .leaf, .epub, stamped .png/.pdf, route.bible, Markdown/Obsidian, HTML, treatise, CSV, YouVersion, Logos, TSK, HelloAO, Creeds, unfoldingWord, Patristic, JSON, or raw notes
  interleaf stamp <file.png|file.pdf> [study.leaf]       Embed a .leaf study file inside a PNG (iTXt) or PDF (/EmbeddedFiles) container
  interleaf export [path...] [--format <fmt>] [options]  Export Markdown, Obsidian vault, HTML, CSV, or JSON
  interleaf sync <study.leaf> <vault-dir>                Two-way local sync between a .leaf file and an Obsidian/Markdown folder
  interleaf bench                                        Run 50-year lifelong archive benchmark (20,000 annotations)
  interleaf mark <REF> <style> ["quote"]                 Add a highlight (gold|blue|green|pink|purple|orange|underline)
  interleaf note <REF> "<text>"                          Add a margin note (pass '-' for stdin)
  interleaf log <REF...> [--plan "..."]                  Log a reading touch (chapter/passage read)
  interleaf xref <FROM> <TO> [--rel ...]                 Add a cross-reference
  interleaf verify <REF|id>                              Stamp human verification on AI-proposed artifact(s)
  interleaf edit [file.leaf] [--web|--tui|--external]    Syntax-highlighted .leaf editor with Raw <-> Pretty toggle (WebKit overlay via --web, or --tui / --external)
  interleaf connect <h1_code|url|lf1...> [ref|spaces]    One-command sign-in & open your live .leaf + Spaces in the terminal editor
  interleaf pull [out.leaf] [--canonical]                Download remote /v1/leaf to a local .leaf file
  interleaf push [in.leaf] [--patch|--force]             Push local .leaf file to remote /v1/leaf
  interleaf mcp [file.leaf]                              Run MCP server over stdio (local offline .leaf or remote /v1/leaf)
  interleaf ssh-serve [file.leaf] [--addr :2222]         Run audited SSH-2 server into local .leaf or hosted Spaces/accounts
  interleaf login [--token sv2...]                       Sign in via browser OAuth 2.1 PKCE or save a PAT
  interleaf token [list|create|revoke]                   Mint, list, or revoke scoped user API keys (sv2.*)
  interleaf logout | status                              Manage remote credentials and inspect active source

Global flags (before subcommand):
  -f, --file <path.leaf>                                 Use a specific local .leaf file (100% offline)
  --remote                                               Force remote /v1/leaf even when local .leaf files exist
  --origin <url>                                         Override API origin (default https://account.route.bible)
  --token <sv2...>                                       Use an explicit Bearer token (or set INTERLEAF_TOKEN)
`)
}
