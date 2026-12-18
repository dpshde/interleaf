// Package bible embeds the complete 66-book Berean Standard Bible (BSB, CC0
// public domain) with section headings, paragraph breaks, and poetry layout for
// 100% offline interleaved Scripture reading and instant verse search in `leaf`.
package bible

import (
	"bufio"
	"bytes"
	"compress/gzip"
	_ "embed"
	"fmt"
	"regexp"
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
}

//go:embed bsb.dat.gz
var rawBSBGz []byte

// BookMeta describes one canonical book of the Protestant 66-book canon.
type BookMeta struct {
	Index     int
	Code      string
	Name      string
	Short     string
	Testament string // "OT" or "NT"
	Chapters  int
	Aliases   []string
}

// Books is the ordered 66-book canonical table (`eng` versification).
var Books = []BookMeta{
	{0, "GEN", "Genesis", "Gen", "OT", 50, []string{"gen", "ge", "gn", "genesis"}},
	{1, "EXO", "Exodus", "Exod", "OT", 40, []string{"exo", "ex", "exod", "exodus"}},
	{2, "LEV", "Leviticus", "Lev", "OT", 27, []string{"lev", "le", "lv", "leviticus"}},
	{3, "NUM", "Numbers", "Num", "OT", 36, []string{"num", "nu", "nm", "nb", "numbers"}},
	{4, "DEU", "Deuteronomy", "Deut", "OT", 34, []string{"deu", "dt", "deut", "deuteronomy"}},
	{5, "JOS", "Joshua", "Josh", "OT", 24, []string{"jos", "josh", "joshua"}},
	{6, "JDG", "Judges", "Judg", "OT", 21, []string{"jdg", "judg", "jg", "judges"}},
	{7, "RUT", "Ruth", "Ruth", "OT", 4, []string{"rut", "ru", "ruth"}},
	{8, "1SA", "1 Samuel", "1 Sam", "OT", 31, []string{"1sa", "1sam", "1 sam", "1samuel", "1 samuel", "i sam", "i samuel"}},
	{9, "2SA", "2 Samuel", "2 Sam", "OT", 24, []string{"2sa", "2sam", "2 sam", "2samuel", "2 samuel", "ii sam", "ii samuel"}},
	{10, "1KI", "1 Kings", "1 Kgs", "OT", 22, []string{"1ki", "1kgs", "1 kgs", "1kings", "1 kings", "i kings"}},
	{11, "2KI", "2 Kings", "2 Kgs", "OT", 25, []string{"2ki", "2kgs", "2 kgs", "2kings", "2 kings", "ii kings"}},
	{12, "1CH", "1 Chronicles", "1 Chr", "OT", 29, []string{"1ch", "1chr", "1 chr", "1chron", "1 chron", "1chronicles", "1 chronicles"}},
	{13, "2CH", "2 Chronicles", "2 Chr", "OT", 36, []string{"2ch", "2chr", "2 chr", "2chron", "2 chron", "2chronicles", "2 chronicles"}},
	{14, "EZR", "Ezra", "Ezra", "OT", 10, []string{"ezr", "ezra"}},
	{15, "NEH", "Nehemiah", "Neh", "OT", 13, []string{"neh", "ne", "nehemiah"}},
	{16, "EST", "Esther", "Esth", "OT", 10, []string{"est", "esth", "es", "esther"}},
	{17, "JOB", "Job", "Job", "OT", 42, []string{"job", "jb"}},
	{18, "PSA", "Psalms", "Ps", "OT", 150, []string{"psa", "ps", "psalm", "psalms", "pss"}},
	{19, "PRO", "Proverbs", "Prov", "OT", 31, []string{"pro", "pr", "prv", "prov", "proverbs"}},
	{20, "ECC", "Ecclesiastes", "Eccl", "OT", 12, []string{"ecc", "ec", "eccl", "eccles", "ecclesiastes", "qoh"}},
	{21, "SNG", "Song of Solomon", "Song", "OT", 8, []string{"sng", "song", "sos", "cant", "canticles", "song of solomon", "song of songs"}},
	{22, "ISA", "Isaiah", "Isa", "OT", 66, []string{"isa", "is", "isaiah"}},
	{23, "JER", "Jeremiah", "Jer", "OT", 52, []string{"jer", "je", "jr", "jeremiah"}},
	{24, "LAM", "Lamentations", "Lam", "OT", 5, []string{"lam", "la", "lamentations"}},
	{25, "EZK", "Ezekiel", "Ezek", "OT", 48, []string{"ezk", "eze", "ezek", "ezekiel"}},
	{26, "DAN", "Daniel", "Dan", "OT", 12, []string{"dan", "da", "dn", "daniel"}},
	{27, "HOS", "Hosea", "Hos", "OT", 14, []string{"hos", "ho", "hosea"}},
	{28, "JOL", "Joel", "Joel", "OT", 3, []string{"jol", "joe", "jl", "joel"}},
	{29, "AMO", "Amos", "Amos", "OT", 9, []string{"amo", "am", "amos"}},
	{30, "OBA", "Obadiah", "Obad", "OT", 1, []string{"oba", "ob", "obad", "obadiah"}},
	{31, "JON", "Jonah", "Jonah", "OT", 4, []string{"jon", "jnh", "jonah"}},
	{32, "MIC", "Micah", "Mic", "OT", 7, []string{"mic", "mc", "micah"}},
	{33, "NAM", "Nahum", "Nah", "OT", 3, []string{"nam", "na", "nah", "nahum"}},
	{34, "HAB", "Habakkuk", "Hab", "OT", 3, []string{"hab", "hb", "habakkuk"}},
	{35, "ZEP", "Zephaniah", "Zeph", "OT", 3, []string{"zep", "zp", "zeph", "zephaniah"}},
	{36, "HAG", "Haggai", "Hag", "OT", 2, []string{"hag", "hg", "haggai"}},
	{37, "ZEC", "Zechariah", "Zech", "OT", 14, []string{"zec", "zc", "zech", "zechariah"}},
	{38, "MAL", "Malachi", "Mal", "OT", 4, []string{"mal", "ml", "malachi"}},
	{39, "MAT", "Matthew", "Matt", "NT", 28, []string{"mat", "mt", "matt", "matthew"}},
	{40, "MRK", "Mark", "Mark", "NT", 16, []string{"mrk", "mk", "mar", "mark"}},
	{41, "LUK", "Luke", "Luke", "NT", 24, []string{"luk", "lk", "lu", "luke"}},
	{42, "JHN", "John", "John", "NT", 21, []string{"jhn", "jn", "joh", "john"}},
	{43, "ACT", "Acts", "Acts", "NT", 28, []string{"act", "ac", "acts"}},
	{44, "ROM", "Romans", "Rom", "NT", 16, []string{"rom", "ro", "rm", "romans"}},
	{45, "1CO", "1 Corinthians", "1 Cor", "NT", 16, []string{"1co", "1cor", "1 cor", "1corinthians", "1 corinthians"}},
	{46, "2CO", "2 Corinthians", "2 Cor", "NT", 13, []string{"2co", "2cor", "2 cor", "2corinthians", "2 corinthians"}},
	{47, "GAL", "Galatians", "Gal", "NT", 6, []string{"gal", "ga", "galatians"}},
	{48, "EPH", "Ephesians", "Eph", "NT", 6, []string{"eph", "ep", "ephesians"}},
	{49, "PHP", "Philippians", "Phil", "NT", 4, []string{"php", "phil", "pp", "philippians"}},
	{50, "COL", "Colossians", "Col", "NT", 4, []string{"col", "co", "colossians"}},
	{51, "1TH", "1 Thessalonians", "1 Thess", "NT", 5, []string{"1th", "1thess", "1 thess", "1thessalonians", "1 thessalonians"}},
	{52, "2TH", "2 Thessalonians", "2 Thess", "NT", 3, []string{"2th", "2thess", "2 thess", "2thessalonians", "2 thessalonians"}},
	{53, "1TI", "1 Timothy", "1 Tim", "NT", 6, []string{"1ti", "1tim", "1 tim", "1timothy", "1 timothy"}},
	{54, "2TI", "2 Timothy", "2 Tim", "NT", 4, []string{"2ti", "2tim", "2 tim", "2timothy", "2 timothy"}},
	{55, "TIT", "Titus", "Titus", "NT", 3, []string{"tit", "ti", "titus"}},
	{56, "PHM", "Philemon", "Phlm", "NT", 1, []string{"phm", "phlm", "pm", "philemon"}},
	{57, "HEB", "Hebrews", "Heb", "NT", 13, []string{"heb", "he", "hebrews"}},
	{58, "JAS", "James", "Jas", "NT", 5, []string{"jas", "jm", "jam", "james"}},
	{59, "1PE", "1 Peter", "1 Pet", "NT", 5, []string{"1pe", "1pet", "1 pet", "1pt", "1 pt", "1peter", "1 peter"}},
	{60, "2PE", "2 Peter", "2 Pet", "NT", 3, []string{"2pe", "2pet", "2 pet", "2pt", "2 pt", "2peter", "2 peter"}},
	{61, "1JN", "1 John", "1 John", "NT", 5, []string{"1jn", "1jo", "1 jn", "1john", "1 john"}},
	{62, "2JN", "2 John", "2 John", "NT", 1, []string{"2jn", "2jo", "2 jn", "2john", "2 john"}},
	{63, "3JN", "3 John", "3 John", "NT", 1, []string{"3jn", "3jo", "3 jn", "3john", "3 john"}},
	{64, "JUD", "Jude", "Jude", "NT", 1, []string{"jud", "jd", "jude"}},
	{65, "REV", "Revelation", "Rev", "NT", 22, []string{"rev", "re", "rv", "apoc", "revelation", "revelations"}},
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
	meta, ok := BookByCode(p.Book)
	name := p.Book
	if ok {
		name = meta.Name
		if p.Book == "PSA" && p.Chapter > 0 {
			name = "Psalm"
		}
	}
	if p.VerseStart <= 0 {
		return fmt.Sprintf("%s %d", name, p.Chapter)
	}
	if p.VerseEnd > p.VerseStart {
		return fmt.Sprintf("%s %d:%d–%d", name, p.Chapter, p.VerseStart, p.VerseEnd)
	}
	return fmt.Sprintf("%s %d:%d", name, p.Chapter, p.VerseStart)
}

type corpusIndex struct {
	booksByCode map[string]BookMeta
	aliasToBook map[string]string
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
		ci := &corpusIndex{
			booksByCode: make(map[string]BookMeta, len(Books)),
			aliasToBook: make(map[string]string, 256),
			chapters:    make(map[string]*Chapter, 1200),
			verses:      make(map[string]Verse, 31200),
			ordered:     make([]Verse, 0, 31200),
		}
		for _, b := range Books {
			ci.booksByCode[b.Code] = b
			ci.aliasToBook[strings.ToLower(b.Code)] = b.Code
			ci.aliasToBook[strings.ToLower(b.Name)] = b.Code
			ci.aliasToBook[strings.ToLower(b.Short)] = b.Code
			for _, al := range b.Aliases {
				ci.aliasToBook[strings.ToLower(al)] = b.Code
			}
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

// BookByCode looks up canonical book metadata by 3-letter OSIS code (`ROM`).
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
// across chapter and book boundaries within the 66-book canon.
func StepChapter(book string, chapter, delta int) (string, int) {
	b, ok := BookByCode(book)
	if !ok {
		return "GEN", 1
	}
	curBookIdx := b.Index
	curCh := chapter + delta
	for curCh < 1 {
		if curBookIdx == 0 {
			return Books[0].Code, 1
		}
		curBookIdx--
		curCh += Books[curBookIdx].Chapters
	}
	for curCh > Books[curBookIdx].Chapters {
		if curBookIdx >= len(Books)-1 {
			last := Books[len(Books)-1]
			return last.Code, last.Chapters
		}
		curCh -= Books[curBookIdx].Chapters
		curBookIdx++
	}
	return Books[curBookIdx].Code, curCh
}

var (
	reNaturalPassage = regexp.MustCompile(`(?i)^@?([1-3]?\s*[a-z]+(?:\s+of\s+[a-z]+)?)(?:[\s.]+(\d+)(?:[:.\s]+(\d+)(?:\s*[-–]\s*(?:[1-3]?[a-z]+\.)?(?:\d+\.)?(\d+))?)?)?$`)
	reSpanPassage    = regexp.MustCompile(`(?i)^@?([1-3]?\s*[a-z]+(?:\s+of\s+[a-z]+)?)(?:[\s.]+(\d+)(?:[:.\s]+(\d+))?)?(?:\s*[-–]\s*(?:([1-3]?\s*[a-z]+(?:\s+of\s+[a-z]+)?)[\s.]+)?(\d+)(?:[:.\s]+(\d+))?)?$`)
)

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
// suitable for clipboard copy (`y` / `Ctrl+Y`) and `leaf passage` CLI output.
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

func resolveBookAlias(ci *corpusIndex, raw string) (string, bool) {
	rawBook := strings.ToLower(strings.Join(strings.Fields(raw), " "))
	if rawBook == "" {
		return "", false
	}
	if code, ok := ci.aliasToBook[rawBook]; ok {
		return code, true
	}
	collapsed := strings.ReplaceAll(rawBook, " ", "")
	if code, ok := ci.aliasToBook[collapsed]; ok {
		return code, true
	}
	if len(collapsed) >= 3 {
		var matched string
		for _, bm := range Books {
			low := strings.ToLower(strings.ReplaceAll(bm.Name, " ", ""))
			if strings.HasPrefix(low, collapsed) {
				if matched != "" && matched != bm.Code {
					matched = ""
					break
				}
				matched = bm.Code
			}
		}
		if matched != "" {
			return matched, true
		}
	}
	return "", false
}

// LookupPassage resolves any single verse (`ROM.8.28`, `jn 3:16`), verse range
// (`Romans 8:28-30`), whole chapter (`psalm 23`), or cross-chapter passage
// (`ISA.52.13-53.12`, `Isaiah 52:13-53:12`, `Gen 1:26-2:3`) and pulls every BSB
// verse in that passage.
func LookupPassage(raw string) (PulledPassage, bool) {
	ci := ensureLoaded()
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "@")
	s = strings.Trim(s, "[]")
	if s == "" {
		return PulledPassage{}, false
	}

	m := reSpanPassage.FindStringSubmatch(s)
	if m == nil {
		return PulledPassage{}, false
	}
	bookCode, ok := resolveBookAlias(ci, m[1])
	if !ok {
		return PulledPassage{}, false
	}
	if m[4] != "" {
		endBook, ok2 := resolveBookAlias(ci, m[4])
		if !ok2 || endBook != bookCode {
			return PulledPassage{}, false
		}
	}

	meta := ci.booksByCode[bookCode]
	startCh := 1
	hasCh := m[2] != ""
	if hasCh {
		n, err := strconv.Atoi(m[2])
		if err != nil || n < 1 || n > meta.Chapters {
			return PulledPassage{}, false
		}
		startCh = n
	}

	ch1 := GetChapter(bookCode, startCh)
	if ch1 == nil || len(ch1.Verses) == 0 {
		return PulledPassage{}, false
	}
	maxV1 := ch1.Verses[len(ch1.Verses)-1].Num

	hasV1 := m[3] != ""
	hasTailNum1 := m[5] != ""
	hasTailNum2 := m[6] != ""

	startV := 1
	endCh := startCh
	endV := maxV1
	wholeChapter := false

	if !hasV1 && !hasTailNum1 {
		// e.g. "ROM.8", "Psalm 23", or bare "ROM" (defaults to chapter 1)
		wholeChapter = true
	} else if !hasV1 && hasTailNum1 && !hasTailNum2 {
		// Chapter range e.g. "Rom 7-8"
		n, err := strconv.Atoi(m[5])
		if err != nil || n < startCh || n > meta.Chapters {
			return PulledPassage{}, false
		}
		endCh = n
		chEnd := GetChapter(bookCode, endCh)
		if chEnd == nil || len(chEnd.Verses) == 0 {
			return PulledPassage{}, false
		}
		endV = chEnd.Verses[len(chEnd.Verses)-1].Num
	} else {
		// Start verse specified
		v1, err := strconv.Atoi(m[3])
		if err != nil || v1 < 1 || v1 > maxV1 {
			return PulledPassage{}, false
		}
		startV = v1
		endV = v1

		if hasTailNum1 && !hasTailNum2 {
			// Same-chapter verse range e.g. "ROM.8.28-30" or "Romans 8:28-30"
			v2, err := strconv.Atoi(m[5])
			if err != nil || v2 < startV {
				return PulledPassage{}, false
			}
			if v2 > maxV1 {
				v2 = maxV1
			}
			endV = v2
		} else if hasTailNum1 && hasTailNum2 {
			// Cross-chapter verse range e.g. "ISA.52.13-53.12" or "Isaiah 52:13-53:12"
			c2, err1 := strconv.Atoi(m[5])
			v2, err2 := strconv.Atoi(m[6])
			if err1 != nil || err2 != nil || c2 < startCh || c2 > meta.Chapters {
				return PulledPassage{}, false
			}
			chEnd := GetChapter(bookCode, c2)
			if chEnd == nil || len(chEnd.Verses) == 0 {
				return PulledPassage{}, false
			}
			maxV2 := chEnd.Verses[len(chEnd.Verses)-1].Num
			if v2 < 1 || (c2 == startCh && v2 < startV) {
				return PulledPassage{}, false
			}
			if v2 > maxV2 {
				v2 = maxV2
			}
			endCh = c2
			endV = v2
		}
	}

	var verses []Verse
	for c := startCh; c <= endCh; c++ {
		chObj := GetChapter(bookCode, c)
		if chObj == nil {
			continue
		}
		vLo := 1
		vHi := len(chObj.Verses)
		if c == startCh {
			vLo = startV
		}
		if c == endCh {
			vHi = min(endV, len(chObj.Verses))
		}
		for vn := vLo; vn <= vHi; vn++ {
			verses = append(verses, chObj.Verses[vn-1])
		}
	}
	if len(verses) == 0 {
		return PulledPassage{}, false
	}

	bookDisplay := meta.Name
	if bookCode == "PSA" {
		bookDisplay = "Psalm"
	}

	var canonRef, humanLbl string
	if wholeChapter && startCh == endCh {
		canonRef = fmt.Sprintf("%s.%d", bookCode, startCh)
		humanLbl = fmt.Sprintf("%s %d", bookDisplay, startCh)
	} else if startCh == endCh {
		if startV == endV {
			canonRef = fmt.Sprintf("%s.%d.%d", bookCode, startCh, startV)
			humanLbl = fmt.Sprintf("%s %d:%d", bookDisplay, startCh, startV)
		} else {
			canonRef = fmt.Sprintf("%s.%d.%d-%d", bookCode, startCh, startV, endV)
			humanLbl = fmt.Sprintf("%s %d:%d–%d", bookDisplay, startCh, startV, endV)
		}
	} else {
		canonRef = fmt.Sprintf("%s.%d.%d-%d.%d", bookCode, startCh, startV, endCh, endV)
		humanLbl = fmt.Sprintf("%s %d:%d–%d:%d", bookDisplay, startCh, startV, endCh, endV)
	}

	return PulledPassage{
		CanonicalRef: canonRef,
		HumanLabel:   humanLbl,
		Translation:  "BSB",
		Book:         bookCode,
		StartChapter: startCh,
		StartVerse:   startV,
		EndChapter:   endCh,
		EndVerse:     endV,
		WholeChapter: wholeChapter,
		Verses:       verses,
	}, true
}

// ParsePassage parses either an OSIS reference (`ROM.8.1-2`, `@ISA.52.13-53.12`,
// `GEN.1`) or natural human input (`rom 8`, `Romans 8:15-17`, `1 cor 13:4`,
// `psalm 23`, `jn 3 16`) into a validated PassageTarget.
func ParsePassage(raw string) (PassageTarget, bool) {
	ci := ensureLoaded()
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "@")
	s = strings.Trim(s, "[]")
	if s == "" {
		return PassageTarget{}, false
	}

	// Fast path for cross-chapter OSIS range like ISA.52.13-53.12 or ISA.52.13-ISA.53.12
	if dash := strings.IndexByte(s, '-'); dash > 0 && strings.Contains(s[:dash], ".") && strings.Contains(s[dash+1:], ".") {
		s = s[:dash]
	}

	m := reNaturalPassage.FindStringSubmatch(s)
	if m == nil {
		return PassageTarget{}, false
	}
	rawBook := strings.ToLower(strings.Join(strings.Fields(m[1]), " "))
	code, ok := ci.aliasToBook[rawBook]
	if !ok {
		// Also try collapsed without spaces ("1 cor" -> "1cor")
		collapsed := strings.ReplaceAll(rawBook, " ", "")
		code, ok = ci.aliasToBook[collapsed]
		if !ok {
			// Prefix match if unambiguous >= 3 chars (e.g. "philip" -> PHP, "ephes" -> EPH)
			if len(collapsed) >= 3 {
				var matched string
				for _, bm := range Books {
					low := strings.ToLower(strings.ReplaceAll(bm.Name, " ", ""))
					if strings.HasPrefix(low, collapsed) {
						if matched != "" && matched != bm.Code {
							matched = ""
							break
						}
						matched = bm.Code
					}
				}
				if matched != "" {
					code = matched
					ok = true
				}
			}
		}
	}
	if !ok {
		return PassageTarget{}, false
	}

	meta := ci.booksByCode[code]
	chNum := 1
	if m[2] != "" {
		n, err := strconv.Atoi(m[2])
		if err != nil || n < 1 || n > meta.Chapters {
			return PassageTarget{}, false
		}
		chNum = n
	}

	ch := GetChapter(code, chNum)
	maxVerse := 200
	if ch != nil && len(ch.Verses) > 0 {
		maxVerse = ch.Verses[len(ch.Verses)-1].Num
	}

	vStart, vEnd := 0, 0
	if m[3] != "" {
		n, err := strconv.Atoi(m[3])
		if err != nil || n < 1 || n > maxVerse {
			return PassageTarget{}, false
		}
		vStart = n
		vEnd = n
	}
	if m[4] != "" && vStart > 0 {
		n, err := strconv.Atoi(m[4])
		if err == nil && n >= vStart {
			if n > maxVerse {
				n = maxVerse
			}
			vEnd = n
		}
	}

	return PassageTarget{
		Book:       code,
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
