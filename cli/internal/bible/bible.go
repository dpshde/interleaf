// Package bible embeds the complete 66-book Berean Standard Bible (BSB, CC0
// public domain) with section headings, paragraph breaks, and poetry layout for
// 100% offline interleaved Scripture reading and instant verse search in `interleaf`.
//
// Canonical book metadata, reference parsing, and verse range expansion delegate
// to the single-source Rust WASM engine (`cli/leaf` -> `crates/interleaf-core`).
package bible

import (
	"bufio"
	"bytes"
	"compress/gzip"
	_ "embed"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync"

	"github.com/dpshde/interleaf/cli/leaf"
)

func init() {
	leaf.SetDefaultCorpusLoader(func() string {
		verses := AllVerses()
		var sb strings.Builder
		sb.Grow(len(verses) * 140)
		for _, v := range verses {
			sb.WriteString(v.Ref)
			sb.WriteByte('\t')
			sb.WriteString(v.Text)
			sb.WriteByte('\n')
		}
		return sb.String()
	})
	leaf.SetDefaultSearchPackLoader(func() string {
		if len(rawSearchPackGz) == 0 {
			return ""
		}
		zr, err := gzip.NewReader(bytes.NewReader(rawSearchPackGz))
		if err != nil {
			return ""
		}
		defer zr.Close()
		raw, err := io.ReadAll(zr)
		if err != nil {
			return ""
		}
		return string(raw)
	})
}

//go:embed bsb.dat.gz
var rawBSBGz []byte

//go:embed search-pack.json.gz
var rawSearchPackGz []byte

// BookMeta describes one canonical book from Rust's single-source catalog.
type BookMeta struct {
	Index     int
	Code      string
	Name      string
	Short     string
	Testament string // "OT", "NT", or "DC"
	Chapters  int
	Aliases   []string
}

// Verse holds one canonical verse in the BSB corpus.
type Verse struct {
	Ref     string // e.g. "ROM.8.1"
	Book    string // e.g. "ROM"
	Chapter int    // e.g. 8
	Num     int    // e.g. 1
	Text    string
}

// Block is either a section heading (`Kind == "heading"`) or a prose/poetry
// paragraph (`Kind == "para"`) inside a Chapter.
type Block struct {
	Kind    string
	Heading string
	Poetry  bool
	Verses  []Verse
}

// Chapter holds all structural blocks and ordered verses for one Bible chapter.
type Chapter struct {
	Ref    string // e.g. "ROM.8"
	Book   string // e.g. "ROM"
	Num    int    // e.g. 8
	Blocks []Block
	Verses []Verse
}

// PassageTarget identifies a parsed navigation destination.
type PassageTarget struct {
	Book       string
	Chapter    int
	VerseStart int // 0 if whole chapter
	VerseEnd   int // 0 if whole chapter
}

// CanonicalRef formats a PassageTarget as a canonical `.leaf` reference.
func (p PassageTarget) CanonicalRef() string {
	if p.VerseStart <= 0 {
		return fmt.Sprintf("%s.%d", p.Book, p.Chapter)
	}
	if p.VerseEnd > p.VerseStart {
		return fmt.Sprintf("%s.%d.%d-%d", p.Book, p.Chapter, p.VerseStart, p.VerseEnd)
	}
	return fmt.Sprintf("%s.%d.%d", p.Book, p.Chapter, p.VerseStart)
}

// HumanLabel returns a calm display label (`Romans 8` or `Romans 8:1–2`).
func (p PassageTarget) HumanLabel() string {
	return formatDisplayLabel(leaf.HumanRef(p.CanonicalRef()))
}

func formatDisplayLabel(lbl string) string {
	if strings.HasPrefix(lbl, "Psalms ") {
		return "Psalm " + strings.TrimPrefix(lbl, "Psalms ")
	}
	return lbl
}

type corpusIndex struct {
	protestant  []BookMeta
	booksByCode map[string]BookMeta
	chapters    map[string]*Chapter
	verses      map[string]Verse
	ordered     []Verse
}

var (
	loadOnce sync.Once
	idx      *corpusIndex
)

type rawBlockSpec struct {
	kind    string
	heading string
	poetry  bool
	refs    []string
}

func ensureLoaded() *corpusIndex {
	loadOnce.Do(func() {
		catalog := leaf.BooksCatalog()
		ci := &corpusIndex{
			protestant:  make([]BookMeta, 0, 66),
			booksByCode: make(map[string]BookMeta, len(catalog)),
			chapters:    make(map[string]*Chapter, 1200),
			verses:      make(map[string]Verse, 31200),
			ordered:     make([]Verse, 0, 31200),
		}
		for _, entry := range catalog {
			bm := BookMeta{
				Index:     entry.Order,
				Code:      entry.Code,
				Name:      entry.Name,
				Short:     entry.Short,
				Testament: entry.Testament,
				Chapters:  entry.Chapters,
				Aliases:   entry.Aliases,
			}
			if entry.Testament == "OT" || entry.Testament == "NT" {
				bm.Index = len(ci.protestant)
				ci.protestant = append(ci.protestant, bm)
			}
			ci.booksByCode[bm.Code] = bm
		}

		zr, err := gzip.NewReader(bytes.NewReader(rawBSBGz))
		if err != nil {
			panic("bible: corrupt embedded bsb.dat.gz: " + err.Error())
		}
		defer zr.Close()

		layoutSpecs := make(map[string][]rawBlockSpec, 1200)
		var chapterOrder []string
		curChapter := ""

		sc := bufio.NewScanner(zr)
		sc.Buffer(make([]byte, 64*1024), 512*1024)
		for sc.Scan() {
			line := sc.Text()
			if len(line) < 3 || line[1] != '\t' {
				continue
			}
			tag := line[0]
			rest := line[2:]
			switch tag {
			case 'C':
				curChapter = rest
				chapterOrder = append(chapterOrder, curChapter)
			case 'H':
				if curChapter != "" {
					layoutSpecs[curChapter] = append(layoutSpecs[curChapter], rawBlockSpec{
						kind:    "heading",
						heading: rest,
					})
				}
			case 'P', 'Q':
				if curChapter != "" {
					layoutSpecs[curChapter] = append(layoutSpecs[curChapter], rawBlockSpec{
						kind:   "para",
						poetry: tag == 'Q',
						refs:   strings.Split(rest, ","),
					})
				}
			case 'V':
				tab := strings.IndexByte(rest, '\t')
				if tab <= 0 {
					continue
				}
				vRef := rest[:tab]
				vText := rest[tab+1:]
				book, chNum, vNum, ok := splitVerseRef(vRef)
				if !ok {
					continue
				}
				v := Verse{
					Ref:     vRef,
					Book:    book,
					Chapter: chNum,
					Num:     vNum,
					Text:    vText,
				}
				ci.verses[vRef] = v
				ci.ordered = append(ci.ordered, v)
			}
		}

		for _, chRef := range chapterOrder {
			dot := strings.IndexByte(chRef, '.')
			if dot <= 0 {
				continue
			}
			book := chRef[:dot]
			chNum, err := strconv.Atoi(chRef[dot+1:])
			if err != nil {
				continue
			}
			ch := &Chapter{
				Ref:  chRef,
				Book: book,
				Num:  chNum,
			}
			seen := make(map[string]bool, 64)
			for _, sp := range layoutSpecs[chRef] {
				if sp.kind == "heading" {
					ch.Blocks = append(ch.Blocks, Block{
						Kind:    "heading",
						Heading: sp.heading,
					})
					continue
				}
				blk := Block{
					Kind:   "para",
					Poetry: sp.poetry,
				}
				for _, vr := range sp.refs {
					if v, ok := ci.verses[vr]; ok {
						blk.Verses = append(blk.Verses, v)
						if !seen[vr] {
							ch.Verses = append(ch.Verses, v)
							seen[vr] = true
						}
					}
				}
				if len(blk.Verses) > 0 {
					ch.Blocks = append(ch.Blocks, blk)
				}
			}
			ci.chapters[chRef] = ch
		}

		idx = ci
	})
	return idx
}

func splitVerseRef(ref string) (string, int, int, bool) {
	p1 := strings.IndexByte(ref, '.')
	if p1 <= 0 {
		return "", 0, 0, false
	}
	rest := ref[p1+1:]
	p2 := strings.IndexByte(rest, '.')
	if p2 <= 0 {
		return "", 0, 0, false
	}
	ch, err1 := strconv.Atoi(rest[:p2])
	vn, err2 := strconv.Atoi(rest[p2+1:])
	if err1 != nil || err2 != nil {
		return "", 0, 0, false
	}
	return ref[:p1], ch, vn, true
}

// BookByCode looks up canonical book metadata by 3-letter OSIS code (`ROM`, `WIS`, etc.).
func BookByCode(code string) (BookMeta, bool) {
	ci := ensureLoaded()
	b, ok := ci.booksByCode[strings.ToUpper(strings.TrimSpace(code))]
	return b, ok
}

// GetChapter returns the structured Chapter (`"ROM"`, `8`) or nil if out of range.
func GetChapter(book string, chapter int) *Chapter {
	ci := ensureLoaded()
	key := fmt.Sprintf("%s.%d", strings.ToUpper(strings.TrimSpace(book)), chapter)
	return ci.chapters[key]
}

// GetVerse returns a single verse by canonical OSIS ref (`"ROM.8.1"`).
func GetVerse(ref string) (Verse, bool) {
	ci := ensureLoaded()
	v, ok := ci.verses[strings.ToUpper(strings.TrimSpace(ref))]
	return v, ok
}

// ChapterTitle formats `Romans 8` (or `Psalm 23` for `PSA`).
func ChapterTitle(book string, chapter int) string {
	b, ok := BookByCode(book)
	if !ok {
		return fmt.Sprintf("%s %d", book, chapter)
	}
	if b.Code == "PSA" {
		return fmt.Sprintf("Psalm %d", chapter)
	}
	return fmt.Sprintf("%s %d", b.Name, chapter)
}

// StepChapter advances forward (`delta = +1`) or backward (`delta = -1`)
// across chapter and book boundaries within the 66-book embedded BSB canon.
func StepChapter(book string, chapter, delta int) (string, int) {
	ci := ensureLoaded()
	books := ci.protestant
	if len(books) == 0 {
		return "GEN", 1
	}
	b, ok := BookByCode(book)
	if !ok || b.Testament == "DC" || b.Index >= len(books) {
		return books[0].Code, 1
	}
	curBookIdx := b.Index
	curCh := chapter + delta
	for curCh < 1 {
		if curBookIdx == 0 {
			return books[0].Code, 1
		}
		curBookIdx--
		curCh += books[curBookIdx].Chapters
	}
	for curCh > books[curBookIdx].Chapters {
		if curBookIdx >= len(books)-1 {
			last := books[len(books)-1]
			return last.Code, last.Chapters
		}
		curCh -= books[curBookIdx].Chapters
		curBookIdx++
	}
	return books[curBookIdx].Code, curCh
}

// PulledPassage holds a resolved single verse, verse range, whole chapter, or
// cross-chapter passage along with all ordered BSB verses in that span.
type PulledPassage struct {
	CanonicalRef string  `json:"ref"`
	HumanLabel   string  `json:"label"`
	Translation  string  `json:"translation"`
	Book         string  `json:"book"`
	StartChapter int     `json:"startChapter"`
	StartVerse   int     `json:"startVerse"`
	EndChapter   int     `json:"endChapter"`
	EndVerse     int     `json:"endVerse"`
	WholeChapter bool    `json:"wholeChapter,omitempty"`
	Verses       []Verse `json:"verses"`
}

// InlineText returns continuous prose (with inline verse numbers when spanning >1 verse).
func (p PulledPassage) InlineText() string {
	if len(p.Verses) == 0 {
		return ""
	}
	if len(p.Verses) == 1 {
		return p.Verses[0].Text
	}
	crossCh := p.StartChapter != p.EndChapter
	var parts []string
	for _, v := range p.Verses {
		if crossCh {
			parts = append(parts, fmt.Sprintf("[%d:%d] %s", v.Chapter, v.Num, v.Text))
		} else {
			parts = append(parts, fmt.Sprintf("[%d] %s", v.Num, v.Text))
		}
	}
	return strings.Join(parts, " ")
}

// FormattedBlock formats the pulled passage as a clean multi-line Scripture block
// suitable for clipboard copy (`y` / `Ctrl+Y`) and `interleaf passage` CLI output.
func (p PulledPassage) FormattedBlock() string {
	if len(p.Verses) == 0 {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s (%s)\n", p.HumanLabel, p.Translation)
	if len(p.Verses) == 1 {
		b.WriteString(p.Verses[0].Text)
		return b.String()
	}
	crossCh := p.StartChapter != p.EndChapter
	for i, v := range p.Verses {
		if i > 0 {
			b.WriteByte('\n')
		}
		if crossCh {
			fmt.Fprintf(&b, "%d:%d  %s", v.Chapter, v.Num, v.Text)
		} else {
			fmt.Fprintf(&b, "%2d  %s", v.Num, v.Text)
		}
	}
	return b.String()
}

func cleanRawPassageInput(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "@")
	s = strings.Trim(s, "[]")
	return strings.TrimSpace(s)
}

// LookupPassage resolves any single verse (`ROM.8.28`, `jn 3:16`), verse range
// (`Romans 8:28-30`), whole chapter (`psalm 23`), or cross-chapter passage
// (`ISA.52.13-53.12`, `Isaiah 52:13-53:12`, `Gen 1:26-2:3`) via Rust `wasm_parse_ref`
// and `wasm_expand_ref`, pulling every embedded BSB verse in that span.
func LookupPassage(raw string) (PulledPassage, bool) {
	ci := ensureLoaded()
	s := cleanRawPassageInput(raw)
	if s == "" {
		return PulledPassage{}, false
	}
	pr, ok := leaf.ParseRef(s)
	if !ok {
		return PulledPassage{}, false
	}

	canon := pr.Canonical
	wholeChapter := false
	if pr.Chapter == nil {
		// Bare book (e.g. "ROM") defaults to chapter 1.
		canon = fmt.Sprintf("%s.1", pr.Book)
		wholeChapter = true
	} else if pr.VerseStart == nil && (pr.EndChapter == nil || *pr.EndChapter == *pr.Chapter) {
		wholeChapter = true
	}

	expanded := leaf.ExpandRef(canon)
	if len(expanded) == 0 {
		return PulledPassage{}, false
	}
	verses := make([]Verse, 0, len(expanded))
	for _, vr := range expanded {
		if v, exists := ci.verses[vr]; exists {
			verses = append(verses, v)
		}
	}
	if len(verses) == 0 {
		return PulledPassage{}, false
	}

	first := verses[0]
	last := verses[len(verses)-1]
	return PulledPassage{
		CanonicalRef: canon,
		HumanLabel:   formatDisplayLabel(leaf.HumanRef(canon)),
		Translation:  "BSB",
		Book:         pr.Book,
		StartChapter: first.Chapter,
		StartVerse:   first.Num,
		EndChapter:   last.Chapter,
		EndVerse:     last.Num,
		WholeChapter: wholeChapter,
		Verses:       verses,
	}, true
}

// ParsePassage parses either an OSIS reference (`ROM.8.1-2`, `@ISA.52.13-53.12`,
// `GEN.1`) or natural human input (`rom 8`, `Romans 8:15-17`, `1 cor 13:4`,
// `psalm 23`, `jn 3 16`) via Rust `wasm_parse_ref` into a validated navigation target.
func ParsePassage(raw string) (PassageTarget, bool) {
	s := cleanRawPassageInput(raw)
	if s == "" {
		return PassageTarget{}, false
	}
	pr, ok := leaf.ParseRef(s)
	if !ok {
		return PassageTarget{}, false
	}

	chNum := 1
	if pr.Chapter != nil {
		chNum = *pr.Chapter
	}

	vStart, vEnd := 0, 0
	if pr.VerseStart != nil {
		vStart = *pr.VerseStart
		if pr.EndChapter != nil && *pr.EndChapter != chNum {
			// Cross-chapter navigation lands on the opening chapter/verse.
			vEnd = vStart
		} else if pr.VerseEnd != nil && *pr.VerseEnd >= vStart {
			vEnd = *pr.VerseEnd
		} else {
			vEnd = vStart
		}
	}

	return PassageTarget{
		Book:       pr.Book,
		Chapter:    chNum,
		VerseStart: vStart,
		VerseEnd:   vEnd,
	}, true
}

// AllVerses returns all 31,086 embedded BSB verses in canonical order.
func AllVerses() []Verse {
	return ensureLoaded().ordered
}

// SearchVerses performs fast case-insensitive multi-term search across all
// 31,086 BSB verses, prioritizing exact phrase matches ahead of all-token matches.
func SearchVerses(query string, limit int) []Verse {
	ci := ensureLoaded()
	q := strings.ToLower(strings.TrimSpace(strings.Trim(query, `"`)))
	if len(q) < 2 || limit <= 0 {
		return nil
	}
	terms := strings.Fields(q)
	if len(terms) == 0 {
		return nil
	}

	var exact []Verse
	var multi []Verse

	for _, v := range ci.ordered {
		low := strings.ToLower(v.Text)
		if strings.Contains(low, q) {
			exact = append(exact, v)
			if len(exact) >= limit {
				return exact
			}
			continue
		}
		if len(terms) > 1 && len(exact)+len(multi) < limit*2 {
			allMatch := true
			for _, t := range terms {
				if !strings.Contains(low, t) {
					allMatch = false
					break
				}
			}
			if allMatch {
				multi = append(multi, v)
			}
		}
	}

	out := exact
	for _, v := range multi {
		if len(out) >= limit {
			break
		}
		out = append(out, v)
	}
	return out
}
