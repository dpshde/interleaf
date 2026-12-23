package editor

import (
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/leaf"
)

// utf16Len returns the number of UTF-16 code units in `s` (matching Rust `wasm_complete_leaf` offsets).
func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		if r > 0xFFFF {
			n += 2
		} else {
			n++
		}
	}
	return n
}

func linesCaretToUTF16(lines []string, row, runeCol int) int {
	total := 0
	for r := 0; r < row && r < len(lines); r++ {
		total += utf16Len(lines[r]) + 1 // '\n'
	}
	if row >= 0 && row < len(lines) {
		rs := []rune(lines[row])
		if runeCol > len(rs) {
			runeCol = len(rs)
		}
		if runeCol > 0 {
			total += len(utf16.Encode(rs[:runeCol]))
		}
	}
	return total
}

func utf16ToByteOffset(s string, targetU16 int) int {
	if targetU16 <= 0 {
		return 0
	}
	u16 := 0
	for idx, r := range s {
		if u16 >= targetU16 {
			return idx
		}
		if r > 0xFFFF {
			u16 += 2
		} else {
			u16++
		}
	}
	return len(s)
}

func byteOffsetToRowRuneCol(lines []string, targetByte int) (int, int) {
	if targetByte < 0 {
		return 0, 0
	}
	acc := 0
	for r, ln := range lines {
		if targetByte <= acc+len(ln) {
			rel := targetByte - acc
			return r, utf8.RuneCountInString(ln[:rel])
		}
		acc += len(ln) + 1
	}
	if len(lines) == 0 {
		return 0, 0
	}
	last := len(lines) - 1
	return last, utf8.RuneCountInString(lines[last])
}

func findEnclosingAnchorRef(lines []string, row int) string {
	if len(lines) == 0 {
		return ""
	}
	if row >= len(lines) {
		row = len(lines) - 1
	}
	for r := row; r >= 0; r-- {
		tr := strings.TrimSpace(lines[r])
		if strings.HasPrefix(tr, "@") {
			rest := strings.Fields(tr[1:])
			if len(rest) > 0 {
				if pr, ok := leaf.ParseRef(rest[0]); ok {
					return pr.Canonical
				}
			}
		}
		if strings.HasPrefix(tr, `rule "`) || strings.HasPrefix(tr, `chain "`) {
			return ""
		}
	}
	return ""
}

func addChapterVerses(bookCode string, chNum int, added map[string]bool, verseTexts map[string]string) {
	if bookCode == "" || chNum < 1 {
		return
	}
	key := bookCode + "." + strconv.Itoa(chNum)
	if added[key] {
		return
	}
	added[key] = true
	for _, vref := range leaf.ExpandRef(key) {
		if v, ok := bible.GetVerse(vref); ok {
			verseTexts[v.Ref] = v.Text
		}
	}
}

func hydrateLineChapters(linePrefix string, added map[string]bool, verseTexts map[string]string) {
	// Scan line prefix for `<book> <ch>` or `<book>.<ch>` (e.g. `Mat 6:33`, `1 Cor 13`, `ROM.8.28`, `Haggai 1`)
	hydrated := 0
	n := len(linePrefix)
	for i := 0; i < n && hydrated < 4; i++ {
		if linePrefix[i] < '0' || linePrefix[i] > '9' || (i > 0 && linePrefix[i-1] >= '0' && linePrefix[i-1] <= '9') {
			continue
		}
		dStart := i
		dEnd := i
		for dEnd < n && linePrefix[dEnd] >= '0' && linePrefix[dEnd] <= '9' {
			dEnd++
		}
		sep := dStart
		for sep > 0 && (linePrefix[sep-1] == ' ' || linePrefix[sep-1] == '.') {
			sep--
		}
		if sep < dStart && sep > 0 {
			w1 := sep
			for w1 > 0 && isASCIIAlnum(linePrefix[w1-1]) {
				w1--
			}
			if w1 < sep {
				cand := linePrefix[w1:sep]
				if w1 >= 2 && linePrefix[w1-1] == ' ' && linePrefix[w1-2] >= '1' && linePrefix[w1-2] <= '3' {
					if w1 == 2 || !isASCIIAlnum(linePrefix[w1-3]) {
						two := linePrefix[w1-2 : sep]
						if pr, ok := leaf.ParseRef(two + " " + linePrefix[dStart:dEnd]); ok && pr.Chapter != nil {
							addChapterVerses(pr.Book, *pr.Chapter, added, verseTexts)
							hydrated++
							i = dEnd
							continue
						}
					}
				}
				if pr, ok := leaf.ParseRef(cand + " " + linePrefix[dStart:dEnd]); ok && pr.Chapter != nil {
					addChapterVerses(pr.Book, *pr.Chapter, added, verseTexts)
					hydrated++
				}
			}
		}
		i = dEnd
	}
}

func collectDocTagCounts(lines []string, skipRow int) []leaf.CompleteTagCount {
	counts := map[string]int{}
	var order []string
	for idx, ln := range lines {
		if idx == skipRow {
			continue
		}
		for i := 0; i < len(ln); i++ {
			if ln[i] == '#' && (i == 0 || ln[i-1] == ' ' || ln[i-1] == '\t') && i+1 < len(ln) && isASCIIAlnum(ln[i+1]) {
				e := i + 1
				for e < len(ln) && (isASCIIAlnum(ln[e]) || ln[e] == '-' || ln[e] == '_' || ln[e] == '/') {
					e++
				}
				slug := ln[i+1 : e]
				if counts[slug] == 0 {
					order = append(order, slug)
				}
				counts[slug]++
				i = e
			}
		}
	}
	out := make([]leaf.CompleteTagCount, 0, len(order))
	for _, tg := range order {
		out = append(out, leaf.CompleteTagCount{Tag: tg, Count: counts[tg]})
	}
	return out
}

func buildCompleteRequest(lines []string, row, runeCol int, manual bool, today, actor string) leaf.CompleteRequest {
	src := strings.Join(lines, "\n") + "\n"
	cursorU16 := linesCaretToUTF16(lines, row, runeCol)
	activeRef := findEnclosingAnchorRef(lines, row)
	currentChap := ""
	if activeRef != "" {
		if pr, ok := leaf.ParseRef(activeRef); ok {
			ch := 1
			if pr.Chapter != nil && *pr.Chapter > 0 {
				ch = *pr.Chapter
			}
			currentChap = pr.Book + "." + strconv.Itoa(ch)
		}
	}

	verseTexts := map[string]string{}
	addedCh := map[string]bool{}
	verseText := ""
	if activeRef != "" {
		if expanded := leaf.ExpandRef(activeRef); len(expanded) > 0 {
			if v, ok := bible.GetVerse(expanded[0]); ok {
				verseText = v.Text
				verseTexts[v.Ref] = v.Text
			}
		}
	}
	if currentChap != "" {
		if dot := strings.IndexByte(currentChap, '.'); dot > 0 {
			if chN, err := strconv.Atoi(currentChap[dot+1:]); err == nil {
				addChapterVerses(currentChap[:dot], chN, addedCh, verseTexts)
			}
		}
	}
	if row >= 0 && row < len(lines) {
		rs := []rune(lines[row])
		if runeCol > len(rs) {
			runeCol = len(rs)
		}
		hydrateLineChapters(string(rs[:runeCol]), addedCh, verseTexts)
	}

	var loadedChapters []string
	seenCh := map[string]bool{}
	for _, ln := range lines {
		tr := strings.TrimSpace(ln)
		if !strings.HasPrefix(tr, "@") {
			continue
		}
		fields := strings.Fields(tr[1:])
		if len(fields) == 0 {
			continue
		}
		if pr, ok := leaf.ParseRef(fields[0]); ok && pr.Chapter != nil && *pr.Chapter > 0 {
			chKey := pr.Book + "." + strconv.Itoa(*pr.Chapter)
			if !seenCh[chKey] {
				seenCh[chKey] = true
				loadedChapters = append(loadedChapters, chKey)
			}
		}
	}

	return leaf.CompleteRequest{
		Mode:           "script",
		Text:           src,
		Cursor:         cursorU16,
		Manual:         manual,
		CurrentChapter: currentChap,
		TodayISO:       today,
		ActiveActor:    actor,
		Provider: &leaf.CompleteProvider{
			ActiveTranslation: "BSB",
			VerseText:         verseText,
			VerseTexts:        verseTexts,
			LoadedChapters:    loadedChapters,
			Tags:              collectDocTagCounts(lines, row),
			Plans:             []string{"Read in a Year", "NT in 90 Days", "Psalms & Proverbs", "Gospels"},
		},
	}
}

// resolveRefUnderCaretOrBlock locates a Bible reference touching `(row, runeCol)` or the enclosing `@REF` block.
func resolveRefUnderCaretOrBlock(lines []string, row, runeCol int) string {
	if row < 0 || row >= len(lines) {
		return ""
	}
	rs := []rune(lines[row])
	pos := runeCol
	if pos > len(rs) {
		pos = len(rs)
	}
	line := lines[row]
	bytePos := len(string(rs[:pos]))

	// 1. Enclosing [[REF]]
	if openIdx := strings.LastIndex(line[:bytePos], "[["); openIdx >= 0 {
		if closeRel := strings.Index(line[openIdx+2:], "]]"); closeRel >= 0 {
			closeEnd := openIdx + 2 + closeRel + 2
			if bytePos <= closeEnd {
				cand := strings.TrimSpace(line[openIdx+2 : openIdx+2+closeRel])
				if pr, ok := leaf.ParseRef(cand); ok {
					return pr.Canonical
				}
			}
		}
	}

	// 2. Contiguous @REF or canonical BOOK.CH token
	isRefCh := func(b byte) bool {
		return isASCIIAlnum(b) || b == '@' || b == '.' || b == ':' || b == '-'
	}
	s, e := bytePos, bytePos
	for s > 0 && isRefCh(line[s-1]) {
		s--
	}
	for e < len(line) && isRefCh(line[e]) {
		e++
	}
	if e > s {
		tok := line[s:e]
		hasAt := strings.HasPrefix(tok, "@")
		if hasAt {
			tok = tok[1:]
		}
		tok = strings.TrimRight(tok, ".,;:!?)")
		if tok != "" {
			if pr, ok := leaf.ParseRef(tok); ok && (hasAt || pr.Chapter != nil) {
				return pr.Canonical
			}
		}
	}

	// 3. Fallback: enclosing `@REF` header
	return findEnclosingAnchorRef(lines, row)
}
