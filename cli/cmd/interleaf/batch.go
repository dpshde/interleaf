package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/dpshde/interleaf/cli/leaf"
)

type multiStringFlag []string

func (m *multiStringFlag) String() string { return strings.Join(*m, ",") }
func (m *multiStringFlag) Set(v string) error {
	for _, tok := range splitTags(v) {
		*m = append(*m, tok)
	}
	return nil
}

func collectLeafPaths(inputs []string) ([]string, error) {
	var out []string
	for _, raw := range inputs {
		info, err := os.Stat(raw)
		if err != nil {
			return nil, fmt.Errorf("path does not exist: %q", raw)
		}
		if !info.IsDir() {
			out = append(out, raw)
			continue
		}
		var found []string
		err = filepath.WalkDir(raw, func(p string, d fs.DirEntry, werr error) error {
			if werr != nil {
				return werr
			}
			name := d.Name()
			if d.IsDir() {
				if p != raw && (strings.HasPrefix(name, ".") || name == "node_modules" || name == "target") {
					return filepath.SkipDir
				}
				return nil
			}
			if strings.EqualFold(filepath.Ext(name), ".leaf") {
				found = append(found, p)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		sort.Strings(found)
		out = append(out, found...)
	}
	return out, nil
}

func loadLeafSources(inputs []string) ([]leaf.SourceFile, error) {
	paths, err := collectLeafPaths(inputs)
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return nil, errors.New("no .leaf files found in the provided path(s)")
	}
	files := make([]leaf.SourceFile, 0, len(paths))
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, fmt.Errorf("read %q: %w", p, err)
		}
		files = append(files, leaf.SourceFile{Name: p, Source: string(b)})
	}
	return files, nil
}

func collectImportPaths(inputs []string) ([]string, error) {
	allowed := map[string]bool{
		".md": true, ".markdown": true, ".html": true, ".htm": true,
		".txt": true, ".csv": true, ".tsv": true, ".json": true,
		".jsonl": true, ".ndjson": true, ".leaf": true,
		".png": true, ".pdf": true, ".epub": true,
	}
	var out []string
	for _, raw := range inputs {
		info, err := os.Stat(raw)
		if err != nil {
			return nil, fmt.Errorf("path does not exist: %q", raw)
		}
		if !info.IsDir() {
			out = append(out, raw)
			continue
		}
		var found []string
		err = filepath.WalkDir(raw, func(p string, d fs.DirEntry, werr error) error {
			if werr != nil {
				return werr
			}
			name := d.Name()
			if d.IsDir() {
				if p != raw && (strings.HasPrefix(name, ".") || name == "node_modules" || name == "target") {
					return filepath.SkipDir
				}
				return nil
			}
			if allowed[strings.ToLower(filepath.Ext(name))] {
				found = append(found, p)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		sort.Strings(found)
		out = append(out, found...)
	}
	return out, nil
}

func isExistingLeafOrDir(p string) bool {
	info, err := os.Stat(p)
	if err != nil {
		return false
	}
	return info.IsDir() || strings.EqualFold(filepath.Ext(p), ".leaf")
}

func writeOutputFileOrStdout(outPath, content string) error {
	if strings.TrimSpace(outPath) == "" {
		fmt.Print(content)
		return nil
	}
	if dir := filepath.Dir(outPath); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return os.WriteFile(outPath, []byte(content), 0o644)
}

func resolveCLIScope(raw string) (string, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", "", nil
	}
	parsed, ok := leaf.ParseRef(trimmed)
	if !ok {
		return "", "", fmt.Errorf("invalid --scope reference %q (expected chapter or book, e.g. HAG.1 or ROM)", raw)
	}
	if parsed.Chapter != nil {
		return "chapter", fmt.Sprintf("%s.%d", parsed.Book, *parsed.Chapter), nil
	}
	return "book", parsed.Book, nil
}

func formatWithOptionalScope(raw, mode, scopeKind, scopeRef string) string {
	if scopeKind != "" {
		slice := leaf.ExtractScopedScript(raw, scopeKind, scopeRef)
		if strings.TrimSpace(slice.Text) == "" {
			return raw
		}
		var formattedSlice string
		if mode != "" {
			res := leaf.FormatScopedSource(raw, slice.Text, mode)
			if !res.Changed {
				return raw
			}
			formattedSlice = res.Text
		} else {
			cand := strings.TrimRight(leaf.FormatSource(slice.Text), "\n")
			if strings.TrimSpace(cand) == strings.TrimSpace(slice.Text) {
				return raw
			}
			formattedSlice = cand
		}
		return leaf.SpliceScopedScript(raw, scopeKind, scopeRef, formattedSlice)
	}
	if mode != "" {
		return leaf.OrderSource(raw, mode)
	}
	return leaf.FormatSource(raw)
}

func convertWithOptionalScope(raw string, opts leaf.ConvertDraftOptions, scopeKind, scopeRef string) leaf.ConvertDraftResult {
	if scopeKind == "" {
		return leaf.ConvertDraftBlocksWithOptions(raw, opts)
	}
	slice := leaf.ExtractScopedScript(raw, scopeKind, scopeRef)
	if strings.TrimSpace(slice.Text) == "" {
		return leaf.ConvertDraftResult{Source: raw}
	}
	scopedOpts := opts
	scopedOpts.HeaderSource = raw
	res := leaf.ConvertDraftBlocksWithOptions(slice.Text, scopedOpts)
	if !res.Changed {
		res.Source = raw
		return res
	}
	res.Source = leaf.SpliceScopedScript(raw, scopeKind, scopeRef, res.Source)
	res.Changed = res.Source != raw
	return res
}

func cmdFmt(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("fmt", flag.ContinueOnError)
	writeInPlace := fs.Bool("write", false, "Format file(s) in place")
	writeShort := fs.Bool("w", false, "Shorthand for --write")
	orderMode := fs.String("order", "", "Optional block order: recent|canonical|chronological")
	scopeFlag := fs.String("scope", "", "Optional chapter or book scope (e.g. HAG.1 or HAG); leaves other blocks untouched")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	inPlace := *writeInPlace || *writeShort
	mode := strings.TrimSpace(*orderMode)
	if mode != "" {
		switch strings.ToLower(mode) {
		case "canonical", "bible", "scripture", "chronological", "chrono", "oldest", "recent", "newest", "date-added", "added", "date-modified", "modified":
		default:
			return fmt.Errorf("unknown --order mode %q (expected recent|canonical|chronological)", mode)
		}
	}
	scopeKind, scopeRef, err := resolveCLIScope(*scopeFlag)
	if err != nil {
		return err
	}

	paths := fs.Args()
	if len(paths) == 0 {
		if g.file != "" {
			paths = []string{g.file}
		} else {
			st, err := openStore(g, "")
			if err != nil {
				return err
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			_, raw, err := st.Load(ctx)
			if err != nil {
				return err
			}
			formatted := formatWithOptionalScope(raw, mode, scopeKind, scopeRef)
			if inPlace {
				if formatted != raw {
					if _, _, err := st.SaveRaw(ctx, formatted); err != nil {
						return err
					}
				}
				fmt.Fprintf(os.Stderr, "Formatted %s\n", st.Info().Target)
				return nil
			}
			fmt.Print(formatted)
			return nil
		}
	}

	leafPaths, err := collectLeafPaths(paths)
	if err != nil {
		return err
	}
	if len(leafPaths) == 0 {
		return errors.New("no .leaf files found")
	}
	for i, p := range leafPaths {
		rawBytes, err := os.ReadFile(p)
		if err != nil {
			return fmt.Errorf("read %q: %w", p, err)
		}
		raw := string(rawBytes)
		formatted := formatWithOptionalScope(raw, mode, scopeKind, scopeRef)
		if inPlace {
			if formatted != raw {
				if err := os.WriteFile(p, []byte(formatted), 0o644); err != nil {
					return fmt.Errorf("write %q: %w", p, err)
				}
			}
			fmt.Fprintf(os.Stderr, "Formatted %s\n", p)
		} else {
			if len(leafPaths) > 1 {
				if i > 0 {
					fmt.Println()
				}
				fmt.Printf("# --- %s ---\n", p)
			}
			fmt.Print(formatted)
		}
	}
	return nil
}

func cmdConvert(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("convert", flag.ContinueOnError)
	writeInPlace := fs.Bool("write", false, "Convert draft blocks in place")
	writeShort := fs.Bool("w", false, "Shorthand for --write")
	scopeFlag := fs.String("scope", "", "Optional chapter or book scope (e.g. HAG.1 or HAG); leaves other blocks untouched")
	hintFlag := fs.String("hint", "", "Optional fallback passage or #tag hint (e.g. 'Rom 8 #sermon')")
	keepNote := fs.Bool("keep-note", false, "Preserve elided paraphrase prose as a note: alongside xref/mark")
	keepProse := fs.Bool("keep-prose", false, "Alias for --keep-note")
	trFlag := fs.String("tr", "BSB", "Active Bible translation code (default BSB)")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	inPlace := *writeInPlace || *writeShort
	scopeKind, scopeRef, err := resolveCLIScope(*scopeFlag)
	if err != nil {
		return err
	}
	opts := leaf.ConvertDraftOptions{
		ActiveTranslation: strings.TrimSpace(*trFlag),
		Today:             time.Now().Format("2006-01-02"),
		Hint:              strings.TrimSpace(*hintFlag),
		KeepProse:         *keepNote || *keepProse,
	}

	paths := fs.Args()
	if len(paths) == 0 {
		if g.file != "" {
			paths = []string{g.file}
		} else {
			st, err := openStore(g, "")
			if err != nil {
				return err
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			_, raw, err := st.Load(ctx)
			if err != nil {
				return err
			}
			res := convertWithOptionalScope(raw, opts, scopeKind, scopeRef)
			if inPlace {
				if res.Changed {
					if _, _, err := st.SaveRaw(ctx, res.Source); err != nil {
						return err
					}
				}
				fmt.Fprintf(os.Stderr, "Converted %d draft block(s) -> %d proposed artifact(s) in %s\n", res.ConvertedBlocks, res.ConvertedArtifacts, st.Info().Target)
				return nil
			}
			fmt.Print(res.Source)
			return nil
		}
	}

	leafPaths, err := collectLeafPaths(paths)
	if err != nil {
		return err
	}
	if len(leafPaths) == 0 {
		return errors.New("no .leaf files found")
	}
	for i, p := range leafPaths {
		rawBytes, err := os.ReadFile(p)
		if err != nil {
			return fmt.Errorf("read %q: %w", p, err)
		}
		raw := string(rawBytes)
		res := convertWithOptionalScope(raw, opts, scopeKind, scopeRef)
		if inPlace {
			if res.Changed {
				if err := os.WriteFile(p, []byte(res.Source), 0o644); err != nil {
					return fmt.Errorf("write %q: %w", p, err)
				}
			}
			fmt.Fprintf(os.Stderr, "Converted %d draft block(s) -> %d proposed artifact(s) in %s\n", res.ConvertedBlocks, res.ConvertedArtifacts, p)
		} else {
			if len(leafPaths) > 1 {
				if i > 0 {
					fmt.Println()
				}
				fmt.Printf("# --- %s ---\n", p)
			}
			fmt.Print(res.Source)
		}
	}
	return nil
}

func cmdMerge(args []string) error {
	fs := flag.NewFlagSet("merge", flag.ContinueOnError)
	gitDriver := fs.Bool("git-driver", false, "Git custom 3-way merge driver mode: merge --git-driver <base:%O> <ours:%A> <theirs:%B>")
	byFlag := fs.String("by", "", "Override header actor (e.g. human:reader)")
	titleFlag := fs.String("title", "", "Set merged document title")
	dateFlag := fs.String("date", "", "Set merged document header date (YYYY-MM-DD)")
	var extraTags multiStringFlag
	fs.Var(&extraTags, "tag", "Attach tag to merged marks/notes (repeatable)")
	tagFromFile := fs.Bool("tag-from-file", false, "Attach each source filename stem as a #tag")
	noDedupe := fs.Bool("no-dedupe", false, "Keep duplicate artifacts")
	orderMode := fs.String("order", "canonical", "Order mode: recent|canonical|chronological")
	outPath := fs.String("out", "", "Output .leaf path (default stdout)")
	outShort := fs.String("o", "", "Shorthand for --out")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if *gitDriver {
		if fs.NArg() < 3 {
			return errors.New("usage: interleaf merge --git-driver <base:%O> <ours:%A> <theirs:%B>")
		}
		return runGitMergeDriver(fs.Arg(0), fs.Arg(1), fs.Arg(2))
	}
	if fs.NArg() == 0 {
		return errors.New("usage: interleaf merge <path...> [--by <actor>] [--title \"<t>\"] [--tag <#t>] [--tag-from-file] [--order <mode>] [--out <file.leaf>]")
	}
	files, err := loadLeafSources(fs.Args())
	if err != nil {
		return err
	}
	opts := leaf.CombineOptions{
		ExtraTags:       extraTags,
		TagFromFilename: *tagFromFile,
		Dedupe:          !*noDedupe,
		Order:           *orderMode,
	}
	if v := strings.TrimSpace(*byFlag); v != "" {
		opts.By = &v
	}
	if v := strings.TrimSpace(*titleFlag); v != "" {
		opts.Title = &v
	}
	if v := strings.TrimSpace(*dateFlag); v != "" {
		opts.Date = &v
	}
	res, err := leaf.CombineDocuments(files, opts)
	if err != nil {
		return err
	}
	target := *outPath
	if target == "" {
		target = *outShort
	}
	if err := writeOutputFileOrStdout(target, res.Source); err != nil {
		return err
	}
	if target != "" {
		fmt.Fprintf(os.Stderr, "Merged %d file(s) -> %s (%d entries, %d duplicates skipped)\n",
			res.FilesMerged, target, res.Added, res.SkippedDuplicates)
	}
	return nil
}

func cmdImport(args []string) error {
	fs := flag.NewFlagSet("import", flag.ContinueOnError)
	fromFmt := fs.String("from", "auto", "Input format: auto|route-bible|bible-rs|markdown|obsidian|html|treatise|csv|tsv|olive-tree|readwise|youversion|logos|tsk|helloao|creeds|unfoldingword|patristic|thml|andcross|json|leaf")
	fromShort := fs.String("f", "", "Shorthand for --from")
	byFlag := fs.String("by", "", "Author/source actor (default human:reader)")
	titleFlag := fs.String("title", "", "Document title")
	styleFlag := fs.String("style", "", "Default highlight style")
	trFlag := fs.String("tr", "", "Default translation code (e.g. ESV, BSB)")
	var extraTags multiStringFlag
	fs.Var(&extraTags, "tag", "Attach tag to imported marks/notes (repeatable)")
	tagFromFile := fs.Bool("tag-from-file", false, "Attach each input filename stem as a #tag")
	minVotes := fs.Int64("min-votes", 0, "Minimum vote threshold for OpenBible/TSK TSV imports")
	intoPath := fs.String("into", "", "Merge imported entries directly into an existing .leaf file")
	outPath := fs.String("out", "", "Write standalone .leaf layer to file (default stdout)")
	outShort := fs.String("o", "", "Shorthand for --out")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() == 0 {
		return errors.New("usage: leaf import <path... | -> [--from <fmt>] [--tag <#t>] [--into <study.leaf>] [--out <file.leaf>]")
	}

	fmtOpt := *fromFmt
	if *fromShort != "" {
		fmtOpt = *fromShort
	}
	targetOut := *outPath
	if targetOut == "" {
		targetOut = *outShort
	}

	var layers []leaf.SourceFile
	var totalMarks, totalNotes, totalXrefs, totalReads, totalSkipped int
	var allWarnings []string

	importOne := func(name, content string) error {
		res, err := leaf.ImportToLeaf(content, leaf.ImportOptions{
			Format:          fmtOpt,
			Filename:        name,
			By:              strings.TrimSpace(*byFlag),
			Title:           strings.TrimSpace(*titleFlag),
			DefaultStyle:    strings.TrimSpace(*styleFlag),
			DefaultTR:       strings.TrimSpace(*trFlag),
			ExtraTags:       extraTags,
			TagFromFilename: *tagFromFile,
			MinVotes:        *minVotes,
		})
		if err != nil {
			return err
		}
		importedTotal := res.ImportedMarks + res.ImportedNotes + res.ImportedXrefs + res.ImportedReads
		// Tier 4 fallback: unreferenced plain text / Markdown notes route through offline ConvertDraftBlocks
		if importedTotal == 0 && (fmtOpt == "auto" || fmtOpt == "markdown") && (res.Format == "markdown" || res.Format == "plain") {
			trimmed := strings.TrimSpace(content)
			if trimmed != "" {
				actor := strings.TrimSpace(*byFlag)
				if actor == "" {
					actor = "human:reader"
				}
				trCode := strings.TrimSpace(*trFlag)
				if trCode == "" {
					trCode = "BSB"
				}
				fence := ":::"
				for _, ln := range strings.Split(trimmed, "\n") {
					t := strings.TrimSpace(ln)
					if len(t) >= len(fence) && strings.Trim(t, ":") == "" {
						fence = strings.Repeat(":", len(t)+1)
					}
				}
				wrapped := fmt.Sprintf("by %s\n\n%s\n%s\n%s\n", actor, fence, trimmed, fence)
				conv := leaf.ConvertDraftBlocksWithOptions(wrapped, leaf.ConvertDraftOptions{
					ActiveTranslation: trCode,
					Today:             time.Now().Format("2006-01-02"),
					KeepProse:         true,
				})
				if conv.ConvertedArtifacts > 0 {
					convDoc := leaf.Parse(conv.Source)
					if convDoc != nil {
						for _, a := range convDoc.Artifacts {
							switch a.Kind {
							case "mark":
								totalMarks++
							case "note":
								totalNotes++
							case "xref":
								totalXrefs++
							case "read":
								totalReads++
							}
						}
					}
					layers = append(layers, leaf.SourceFile{Name: name, Source: conv.Source})
					return nil
				}
			}
		}
		totalMarks += res.ImportedMarks
		totalNotes += res.ImportedNotes
		totalXrefs += res.ImportedXrefs
		totalReads += res.ImportedReads
		totalSkipped += res.Skipped
		allWarnings = append(allWarnings, res.Warnings...)
		if strings.TrimSpace(res.Source) != "" {
			layers = append(layers, leaf.SourceFile{Name: name, Source: res.Source})
		}
		return nil
	}

	isBinaryContainer := func(name string, b []byte) bool {
		if len(b) >= 24 && bytes.Equal(b[:8], []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}) {
			return true
		}
		headLen := len(b)
		if headLen > 1024 {
			headLen = 1024
		}
		if bytes.Contains(b[:headLen], []byte("%PDF-")) {
			return true
		}
		if len(b) >= 30 && bytes.Equal(b[:4], []byte{'P', 'K', 3, 4}) {
			epubHead := len(b)
			if epubHead > 128 {
				epubHead = 128
			}
			if strings.EqualFold(filepath.Ext(name), ".epub") || bytes.Contains(b[:epubHead], []byte("application/epub+zip")) {
				return true
			}
		}
		return false
	}

	importRawBytes := func(name string, b []byte) error {
		if isBinaryContainer(name, b) {
			res, err := leaf.ExtractLeafContainer(b)
			if err != nil {
				return fmt.Errorf("extract .leaf from %q: %w", name, err)
			}
			if !res.OK || res.Leaf == nil || strings.TrimSpace(*res.Leaf) == "" {
				if res.Format != nil && *res.Format == "epub" {
					return fmt.Errorf("no recognizable Scripture citations found in EPUB %q", name)
				}
				return fmt.Errorf("no embedded Interleaf .leaf data found in %q", name)
			}
			leafName := strings.TrimSuffix(name, filepath.Ext(name)) + ".leaf"
			if res.Filename != nil && strings.TrimSpace(*res.Filename) != "" {
				leafName = *res.Filename
			}
			return importOne(leafName, *res.Leaf)
		}
		return importOne(name, string(b))
	}

	var diskInputs []string
	for _, raw := range fs.Args() {
		if raw == "-" {
			b, err := io.ReadAll(os.Stdin)
			if err != nil {
				return fmt.Errorf("read stdin: %w", err)
			}
			if err := importRawBytes("stdin.txt", b); err != nil {
				return err
			}
		} else {
			diskInputs = append(diskInputs, raw)
		}
	}
	if len(diskInputs) > 0 {
		paths, err := collectImportPaths(diskInputs)
		if err != nil {
			return err
		}
		for _, p := range paths {
			b, err := os.ReadFile(p)
			if err != nil {
				return fmt.Errorf("read %q: %w", p, err)
			}
			if err := importRawBytes(p, b); err != nil {
				return err
			}
		}
	}

	if *intoPath != "" {
		existing := ""
		if b, err := os.ReadFile(*intoPath); err == nil {
			existing = string(b)
		}
		var allLayers []leaf.SourceFile
		if strings.TrimSpace(existing) != "" {
			allLayers = append(allLayers, leaf.SourceFile{Name: *intoPath, Source: existing})
		}
		allLayers = append(allLayers, layers...)
		combined, err := leaf.CombineDocuments(allLayers, leaf.CombineOptions{Dedupe: true, Order: "canonical"})
		if err != nil {
			return err
		}
		if err := writeOutputFileOrStdout(*intoPath, combined.Source); err != nil {
			return err
		}
		fmt.Fprintf(os.Stderr, "Imported into %s (%d marks, %d notes, %d xrefs, %d reads; %d duplicates skipped)\n",
			*intoPath, totalMarks, totalNotes, totalXrefs, totalReads, combined.SkippedDuplicates)
	} else {
		var finalSrc string
		if len(layers) == 1 {
			finalSrc = layers[0].Source
		} else if len(layers) > 1 {
			opts := leaf.CombineOptions{Dedupe: true, Order: "canonical"}
			if v := strings.TrimSpace(*byFlag); v != "" {
				opts.By = &v
			}
			if v := strings.TrimSpace(*titleFlag); v != "" {
				opts.Title = &v
			}
			combined, err := leaf.CombineDocuments(layers, opts)
			if err != nil {
				return err
			}
			finalSrc = combined.Source
		}
		if err := writeOutputFileOrStdout(targetOut, finalSrc); err != nil {
			return err
		}
		if targetOut != "" {
			fmt.Fprintf(os.Stderr, "Imported -> %s (%d marks, %d notes, %d xrefs, %d reads, %d skipped)\n",
				targetOut, totalMarks, totalNotes, totalXrefs, totalReads, totalSkipped)
		}
	}
	for _, w := range allWarnings {
		fmt.Fprintf(os.Stderr, "  warning: %s\n", w)
	}
	return nil
}

func cmdExport(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("export", flag.ContinueOnError)
	fmtFlag := fs.String("format", "markdown", "Export format: markdown|obsidian|html|csv|json")
	fmtShort := fs.String("f", "", "Shorthand for --format")
	obsidianFlag := fs.Bool("obsidian", false, "Shorthand for --format obsidian")
	wikilinks := fs.Bool("wikilinks", false, "Emit Obsidian [[REF]] wikilinks in Markdown")
	noFrontmatter := fs.Bool("no-frontmatter", false, "Omit YAML frontmatter")
	outPath := fs.String("out", "", "Output file or directory (required for --format obsidian)")
	outShort := fs.String("o", "", "Shorthand for --out")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}

	format := strings.ToLower(strings.TrimSpace(*fmtFlag))
	if *fmtShort != "" {
		format = strings.ToLower(strings.TrimSpace(*fmtShort))
	}
	if *obsidianFlag {
		format = "obsidian"
	}
	targetOut := *outPath
	if targetOut == "" {
		targetOut = *outShort
	}

	var src string
	if fs.NArg() == 0 {
		st, err := openStore(g, "")
		if err != nil {
			return err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_, raw, err := st.Load(ctx)
		if err != nil {
			return err
		}
		src = raw
	} else {
		files, err := loadLeafSources(fs.Args())
		if err != nil {
			return err
		}
		if len(files) == 1 {
			src = files[0].Source
		} else {
			combined, err := leaf.CombineDocuments(files, leaf.CombineOptions{Dedupe: true, Order: "canonical"})
			if err != nil {
				return err
			}
			src = combined.Source
		}
	}

	switch format {
	case "obsidian":
		if strings.TrimSpace(targetOut) == "" {
			return errors.New("--out <vault-dir> is required for --format obsidian")
		}
		vault, err := leaf.ExportObsidianVault(src, leaf.ExportMarkdownOptions{
			Wikilinks:          true,
			IncludeRules:       true,
			IncludeFrontmatter: !*noFrontmatter,
		})
		if err != nil {
			return err
		}
		for _, f := range vault.Files {
			full := filepath.Join(targetOut, filepath.FromSlash(f.Path))
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(full, []byte(f.Content), 0o644); err != nil {
				return err
			}
		}
		fmt.Fprintf(os.Stderr, "Exported Obsidian vault -> %s (%d files, %d books, %d chains, %d artifacts)\n",
			targetOut, len(vault.Files), vault.BookCount, vault.ChainCount, vault.ArtifactCount)
		return nil
	case "html", "htm":
		return writeOutputFileOrStdout(targetOut, leaf.ExportHTML(src, true))
	case "csv":
		return writeOutputFileOrStdout(targetOut, leaf.ExportCSV(src))
	case "json":
		return writeOutputFileOrStdout(targetOut, leaf.ExportJSON(src))
	case "markdown", "md":
		md := leaf.ExportMarkdownSource(src, leaf.ExportMarkdownOptions{
			Wikilinks:          *wikilinks,
			IncludeRules:       true,
			IncludeFrontmatter: !*noFrontmatter,
		})
		return writeOutputFileOrStdout(targetOut, md)
	default:
		return fmt.Errorf("unknown export format %q (expected markdown|obsidian|html|csv|json)", format)
	}
}

func cmdSync(args []string) error {
	if len(args) < 2 {
		return errors.New("usage: leaf sync <study.leaf> <vault-dir>")
	}
	leafPath := args[0]
	vaultDir := args[1]

	existingLeaf := "title \"Bible Study\"\nv11n eng\nby human:reader\n"
	if b, err := os.ReadFile(leafPath); err == nil {
		existingLeaf = string(b)
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read %q: %w", leafPath, err)
	}

	layers := []leaf.SourceFile{{Name: leafPath, Source: existingLeaf}}
	importedMDFiles := 0
	if info, err := os.Stat(vaultDir); err == nil && info.IsDir() {
		paths, err := collectImportPaths([]string{vaultDir})
		if err != nil {
			return err
		}
		for _, p := range paths {
			ext := strings.ToLower(filepath.Ext(p))
			if ext != ".md" && ext != ".markdown" {
				continue
			}
			fname := filepath.Base(p)
			if strings.EqualFold(fname, "index.md") || strings.Contains(filepath.ToSlash(p), "/Chains/") {
				continue
			}
			b, err := os.ReadFile(p)
			if err != nil {
				continue
			}
			raw := string(b)
			fmtKind := "obsidian"
			if strings.Contains(raw, "interleaf-generated: true") {
				fmtKind = "markdown"
			}
			res, err := leaf.ImportToLeaf(raw, leaf.ImportOptions{
				Format:   fmtKind,
				Filename: p,
			})
			if err != nil {
				continue
			}
			if res.ImportedMarks+res.ImportedNotes+res.ImportedXrefs+res.ImportedReads > 0 {
				layers = append(layers, leaf.SourceFile{Name: p, Source: res.Source})
				importedMDFiles++
			}
		}
	}

	merged, err := leaf.CombineDocuments(layers, leaf.CombineOptions{Dedupe: true, Order: "canonical"})
	if err != nil {
		return err
	}
	if err := writeOutputFileOrStdout(leafPath, merged.Source); err != nil {
		return err
	}

	vault, err := leaf.ExportObsidianVault(merged.Source, leaf.ExportMarkdownOptions{
		Wikilinks:          true,
		IncludeRules:       true,
		IncludeFrontmatter: true,
	})
	if err != nil {
		return err
	}
	for _, f := range vault.Files {
		full := filepath.Join(vaultDir, filepath.FromSlash(f.Path))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(full, []byte(f.Content), 0o644); err != nil {
			return err
		}
	}
	fmt.Fprintf(os.Stderr, "Synced %s <-> %s (scanned %d markdown files, wrote %d vault notes across %d books)\n",
		leafPath, vaultDir, importedMDFiles, len(vault.Files), vault.BookCount)
	return nil
}

func cmdBench() error {
	romMaxVerses := [16]int{32, 29, 31, 25, 21, 23, 25, 39, 33, 21, 36, 21, 14, 23, 33, 27}
	var huge strings.Builder
	huge.Grow(1_400_000)
	huge.WriteString("title \"50-Year Lifelong Bible Study Archive\"\nv11n eng\nby human:dylan\ndate 2076-12-15\n\n")
	for i := 0; i < 5000; i++ {
		ch := (i % 16) + 1
		v := (i % romMaxVerses[ch-1]) + 1
		fmt.Fprintf(&huge,
			"@ROM.%d.%d\n  mark blue \"no condemnation\" #study-%d\n  xref -> PSA.51.1, ISA.53.5 [rel parallel, by source:tsk]\n  note \"Lifelong reflection #%d comparing [[GAL.4.6]] and union with Christ.\" [by ai:claude-sonnet-4, verified human:dylan 2026-12-15]\n\n",
			ch, v, i%50, i)
	}
	src := huge.String()
	// Warm WASM module once before timing the parse throughput
	_ = leaf.Parse("by human:dylan\n")

	t0 := time.Now()
	doc := leaf.Parse(src)
	elapsed := time.Since(t0)
	s := doc.Summary()
	mb := float64(len(src)) / (1024.0 * 1024.0)
	ms := float64(elapsed.Microseconds()) / 1000.0
	mbps := mb / elapsed.Seconds()
	fmt.Printf("Interleaf 50-year benchmark: %d artifacts (%.2f MB) | %d errors | %.2f ms (%.1f MB/s)\n",
		len(doc.Artifacts), mb, s.Errors, ms, mbps)
	if s.Errors > 0 {
		return fmt.Errorf("benchmark produced %d parse error(s)", s.Errors)
	}
	return nil
}

func cmdStamp(g globalOpts, args []string) error {
	fs := flag.NewFlagSet("stamp", flag.ContinueOnError)
	leafFlag := fs.String("leaf", "", "Path to .leaf study file to embed (default: global -f or second positional arg)")
	outFlag := fs.String("out", "", "Output path for stamped PNG or PDF (default: <stem>-interleaf.<ext>)")
	outShort := fs.String("o", "", "Shorthand for --out")
	writeInPlace := fs.Bool("write", false, "Overwrite target PNG or PDF in place")
	writeShort := fs.Bool("w", false, "Shorthand for --write")
	nameFlag := fs.String("name", "", "Embedded .leaf filename inside PDF attachments (default: basename of .leaf file)")
	if err := parseFlexFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() == 0 {
		return errors.New("usage: interleaf stamp <target.png|target.pdf> [study.leaf] [--leaf <study.leaf>] [--out <out> | --write]")
	}
	containerPath := fs.Arg(0)
	leafPath := strings.TrimSpace(*leafFlag)
	if leafPath == "" && fs.NArg() >= 2 {
		leafPath = fs.Arg(1)
	}
	if leafPath == "" {
		leafPath = strings.TrimSpace(g.file)
	}
	if leafPath == "" {
		return errors.New("stamp requires a .leaf file (pass as second argument, --leaf <study.leaf>, or global -f <study.leaf>)")
	}

	containerBytes, err := os.ReadFile(containerPath)
	if err != nil {
		return fmt.Errorf("read container %q: %w", containerPath, err)
	}
	var leafBytes []byte
	if leafPath == "-" {
		leafBytes, err = io.ReadAll(os.Stdin)
	} else {
		leafBytes, err = os.ReadFile(leafPath)
	}
	if err != nil {
		return fmt.Errorf("read .leaf %q: %w", leafPath, err)
	}
	leafSource := string(leafBytes)
	if strings.TrimSpace(leafSource) == "" {
		return errors.New("cannot stamp empty .leaf source")
	}

	embeddedName := strings.TrimSpace(*nameFlag)
	if embeddedName == "" && leafPath != "-" {
		embeddedName = filepath.Base(leafPath)
	}

	res, err := leaf.EmbedLeafContainer(containerBytes, leafSource, embeddedName)
	if err != nil {
		return err
	}
	if !res.OK || len(res.Bytes) == 0 {
		msg := res.Error
		if msg == "" {
			msg = "unsupported container format (expected PNG or PDF)"
		}
		return fmt.Errorf("stamp %q: %s", containerPath, msg)
	}

	targetOut := strings.TrimSpace(*outFlag)
	if targetOut == "" {
		targetOut = strings.TrimSpace(*outShort)
	}
	if targetOut == "" {
		if *writeInPlace || *writeShort {
			targetOut = containerPath
		} else {
			ext := filepath.Ext(containerPath)
			stem := strings.TrimSuffix(containerPath, ext)
			if ext == "" {
				ext = "." + res.Format
			}
			targetOut = stem + "-interleaf" + ext
		}
	}

	if err := os.WriteFile(targetOut, res.Bytes, 0o644); err != nil {
		return fmt.Errorf("write %q: %w", targetOut, err)
	}
	fmt.Fprintf(os.Stderr, "Stamped %s (%s, %d bytes) with .leaf (%d bytes)\n",
		targetOut, strings.ToUpper(res.Format), len(res.Bytes), len(leafBytes))
	return nil
}
