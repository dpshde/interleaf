import { App, Component, MarkdownRenderer, Notice, setIcon } from "obsidian";
import type {
  Blame,
  BookMeta,
  ChainDef,
  InterleafEngine,
  MarkArtifact,
  NoteArtifact,
  ParsedDocument,
  ReadArtifact,
  RuleDef,
  XrefArtifact,
} from "../../../packages/interleaf/index.js";
import { STRONGS_CODE_RE, displayActor, isAiProposed, strongsDefinitionUrl } from "./engine.js";

export type CanonScope =
  | { readonly kind: "all" }
  | { readonly kind: "book"; readonly book: string }
  | { readonly kind: "chapter"; readonly book: string; readonly chapter: number }
  | { readonly kind: "chains" }
  | { readonly kind: "rules" };

export interface CanonNavState {
  scope: CanonScope;
  gridOpen: boolean;
  gridTestament: "OT" | "NT" | "DC";
  initialized: boolean;
  verseLimit: number;
}

const DEFAULT_VERSE_PAGE = 120;

export function createInitialNavState(): CanonNavState {
  return {
    scope: { kind: "all" },
    gridOpen: false,
    gridTestament: "NT",
    initialized: false,
    verseLimit: DEFAULT_VERSE_PAGE,
  };
}

interface VerseBucket {
  readonly ref: string;
  readonly label: string;
  readonly verseStart: number;
  readonly verseEnd: number;
  readonly endChapter: number;
  readonly marks: MarkArtifact[];
  readonly notes: NoteArtifact[];
  readonly xrefs: XrefArtifact[];
  readonly reads: ReadArtifact[];
}

interface ChapterBucket {
  readonly chapter: number;
  readonly overviewMarks: MarkArtifact[];
  readonly overviewNotes: NoteArtifact[];
  readonly overviewXrefs: XrefArtifact[];
  readonly reads: ReadArtifact[];
  readonly verses: VerseBucket[];
}

interface BookBucket {
  readonly meta: BookMeta;
  readonly introMarks: MarkArtifact[];
  readonly introNotes: NoteArtifact[];
  readonly introXrefs: XrefArtifact[];
  readonly introReads: ReadArtifact[];
  readonly chapters: Map<number, ChapterBucket>;
  totalAnnotations: number;
}

export interface RenderCanonPreviewOptions {
  readonly app: App;
  readonly engine: InterleafEngine;
  readonly doc: ParsedDocument;
  readonly container: HTMLElement;
  readonly sourcePath: string;
  readonly fallbackTitle: string;
  readonly component: Component;
  readonly navState: CanonNavState;
  readonly embedded?: boolean;
  readonly isStale?: () => boolean;
  readonly onStateChange?: () => void;
  readonly onVerifyLine?: (line: number) => void;
  readonly onSwitchToSource?: () => void;
}

function openObsidianTagSearch(app: App, tag: string): void {
  const anyApp = app as unknown as {
    internalPlugins?: {
      getPluginById?: (id: string) => { instance?: { openGlobalSearch?: (q: string) => void } } | undefined;
    };
  };
  const query = tag.startsWith("#") ? `tag:${tag}` : `tag:#${tag}`;
  anyApp.internalPlugins?.getPluginById?.("global-search")?.instance?.openGlobalSearch?.(query);
}

function createStrongsLink(code: string): HTMLAnchorElement {
  const upper = code.toUpperCase();
  return createEl("a", {
    cls: "il-strongs",
    text: upper,
    attr: {
      href: strongsDefinitionUrl(upper) ?? "#",
      target: "_blank",
      rel: "noopener noreferrer",
      "aria-label": `Strong's ${upper} definition`,
      title: `Open Strong's ${upper} definition`,
    },
  });
}

function appendTextWithStrongsLinks(parent: ParentNode, text: string): void {
  const re = new RegExp(STRONGS_CODE_RE.source, "g");
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parent.append(activeDocument.createTextNode(text.slice(last, m.index)));
    parent.append(createStrongsLink(m[1]));
    last = m.index + m[0].length;
  }
  if (last < text.length) parent.append(activeDocument.createTextNode(text.slice(last)));
}

function shortBookLabel(meta: BookMeta): string {
  const rec = meta as BookMeta & { readonly short?: string };
  if (typeof rec.short === "string" && rec.short.trim()) return rec.short.trim();
  return meta.code;
}

function formatCompactVerseLabel(
  engine: InterleafEngine,
  ref: string,
  chapter: number,
): string {
  const p = engine.parseRef(ref);
  if (!p || p.chapter === null) return engine.humanRefLabel(ref);
  if (p.endChapter !== null && p.endChapter !== p.chapter) {
    const startV = p.verseStart !== null ? `:${p.verseStart}` : "";
    const endV = p.verseEnd !== null ? `:${p.verseEnd}` : "";
    return `${p.chapter}${startV}–${p.endChapter}${endV}`;
  }
  if (p.verseStart !== null) {
    if (p.verseEnd !== null && p.verseEnd !== p.verseStart) {
      return `${p.chapter}:${p.verseStart}–${p.verseEnd}`;
    }
    return `${p.chapter}:${p.verseStart}`;
  }
  return `Ch. ${chapter}`;
}

function indexDocumentByCanon(engine: InterleafEngine, doc: ParsedDocument): {
  catalog: readonly BookMeta[];
  bookMap: Map<string, BookMeta>;
  books: BookBucket[];
  booksByCode: Map<string, BookBucket>;
  totalBlocks: number;
} {
  const catalog = engine.booksCatalog();
  const bookMap = new Map<string, BookMeta>();
  for (const b of catalog) bookMap.set(b.code, b);

  const booksByCode = new Map<string, BookBucket>();
  const ensureBook = (code: string): BookBucket | null => {
    let bucket = booksByCode.get(code);
    if (bucket) return bucket;
    const meta = bookMap.get(code);
    if (!meta) return null;
    bucket = {
      meta,
      introMarks: [],
      introNotes: [],
      introXrefs: [],
      introReads: [],
      chapters: new Map<number, ChapterBucket>(),
      totalAnnotations: 0,
    };
    booksByCode.set(code, bucket);
    return bucket;
  };

  const ensureChapter = (book: BookBucket, chapter: number): ChapterBucket => {
    let ch = book.chapters.get(chapter);
    if (!ch) {
      ch = {
        chapter,
        overviewMarks: [],
        overviewNotes: [],
        overviewXrefs: [],
        reads: [],
        verses: [],
      };
      book.chapters.set(chapter, ch);
    }
    return ch;
  };

  const verseLookup = new Map<string, VerseBucket>();
  const ensureVerse = (
    ch: ChapterBucket,
    canonRef: string,
    verseStart: number,
    verseEnd: number,
    endChapter: number,
  ): VerseBucket => {
    let v = verseLookup.get(canonRef);
    if (!v) {
      v = {
        ref: canonRef,
        label: formatCompactVerseLabel(engine, canonRef, ch.chapter),
        verseStart,
        verseEnd,
        endChapter,
        marks: [],
        notes: [],
        xrefs: [],
        reads: [],
      };
      verseLookup.set(canonRef, v);
      ch.verses.push(v);
    }
    return v;
  };

  const seenRefs = new Set<string>();
  for (const a of doc.artifacts) {
    if (a.kind === "xref" && a.id.startsWith("chain:")) continue;
    const rawRef = a.kind === "xref" ? a.from : a.ref;
    const parsed = engine.parseRef(rawRef);
    if (!parsed) continue;
    const book = ensureBook(parsed.book);
    if (!book) continue;
    book.totalAnnotations += 1;
    seenRefs.add(parsed.canonical);

    if (parsed.chapter === null) {
      if (a.kind === "mark") book.introMarks.push(a);
      else if (a.kind === "note") book.introNotes.push(a);
      else if (a.kind === "xref") book.introXrefs.push(a);
      else if (a.kind === "read") book.introReads.push(a);
      continue;
    }

    const ch = ensureChapter(book, parsed.chapter);

    if (parsed.verseStart === null && (parsed.endChapter === null || parsed.endChapter === parsed.chapter)) {
      if (a.kind === "mark") ch.overviewMarks.push(a);
      else if (a.kind === "note") ch.overviewNotes.push(a);
      else if (a.kind === "xref") ch.overviewXrefs.push(a);
      else if (a.kind === "read") ch.reads.push(a);
      continue;
    }

    const vb = ensureVerse(
      ch,
      parsed.canonical,
      parsed.verseStart ?? 0,
      parsed.verseEnd ?? parsed.verseStart ?? 0,
      parsed.endChapter ?? parsed.chapter,
    );
    if (a.kind === "mark") vb.marks.push(a);
    else if (a.kind === "note") vb.notes.push(a);
    else if (a.kind === "xref") vb.xrefs.push(a);
    else if (a.kind === "read") vb.reads.push(a);
  }

  const books = [...booksByCode.values()].sort((a, b) => a.meta.order - b.meta.order);
  for (const b of books) {
    const sortedCh = [...b.chapters.entries()].sort((x, y) => x[0] - y[0]);
    b.chapters.clear();
    for (const [num, ch] of sortedCh) {
      ch.verses.sort(
        (v1, v2) =>
          v1.verseStart - v2.verseStart ||
          v1.endChapter - v2.endChapter ||
          v1.verseEnd - v2.verseEnd,
      );
      b.chapters.set(num, ch);
    }
  }

  return { catalog, bookMap, books, booksByCode, totalBlocks: seenRefs.size };
}

function appendQuietTag(app: App, parent: HTMLElement, tag: string): void {
  const a = parent.createEl("a", {
    cls: "il-quiet-tag",
    text: tag,
    attr: { href: tag },
  });
  a.addEventListener("click", (ev) => {
    ev.preventDefault();
    openObsidianTagSearch(app, tag);
  });
}

function appendProvenance(
  parent: HTMLElement,
  blame: Blame | undefined,
  headerBy: string | null,
  line: number,
  onVerifyLine?: (line: number) => void,
): void {
  if (!blame) return;
  if (isAiProposed(blame)) {
    const badge = parent.createSpan({ cls: "il-ai-pill" });
    badge.createSpan({ text: `${blame.by} · proposed` });
    if (onVerifyLine) {
      const btn = badge.createEl("button", {
        cls: "il-verify-btn",
        type: "button",
        text: "Verify",
      });
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        onVerifyLine(line);
      });
    }
    return;
  }
  if (blame.verifiedBy && (blame.actorKind === "ai" || blame.actorKind === "tool" || blame.via)) {
    parent.createSpan({
      cls: "il-prov-verified",
      text: `${blame.by} · verified ${displayActor(blame.verifiedBy)}`,
    });
    return;
  }
  if (blame.by && blame.by !== headerBy && blame.by !== "human:anonymous") {
    parent.createSpan({ cls: "il-prov-muted", text: displayActor(blame.by) });
  }
}

interface GroupedXref {
  readonly bidirectional: boolean;
  readonly rel: string;
  readonly blame: Blame;
  readonly line: number;
  readonly targets: string[];
}

function groupXrefsForDisplay(xrefs: readonly XrefArtifact[]): GroupedXref[] {
  const groups: GroupedXref[] = [];
  const byKey = new Map<string, GroupedXref>();
  for (const x of xrefs) {
    const key = [
      x.bidirectional ? "bi" : "one",
      x.rel || "see",
      x.blame.by,
      x.blame.status,
      x.blame.verifiedBy ?? "",
      x.line,
    ].join("|");
    let g = byKey.get(key);
    if (!g) {
      g = {
        bidirectional: x.bidirectional,
        rel: x.rel || "see",
        blame: x.blame,
        line: x.line,
        targets: [],
      };
      byKey.set(key, g);
      groups.push(g);
    }
    if (!g.targets.includes(x.to)) {
      g.targets.push(x.to);
    }
  }
  return groups;
}

export async function renderCanonPreview(opts: RenderCanonPreviewOptions): Promise<void> {
  const {
    app,
    engine,
    doc,
    container,
    sourcePath,
    fallbackTitle,
    component,
    navState,
    embedded = false,
    isStale,
    onStateChange,
    onVerifyLine,
    onSwitchToSource,
  } = opts;

  container.empty();

  const indexed = indexDocumentByCanon(engine, doc);
  const { catalog, books, booksByCode, totalBlocks } = indexed;
  const totalItems =
    books.reduce((sum, b) => sum + b.totalAnnotations, 0) + doc.chains.length + doc.rules.length;

  if (!navState.initialized && !embedded) {
    navState.initialized = true;
    const otCount = books.filter((b) => b.meta.testament === "OT").length;
    const ntCount = books.filter((b) => b.meta.testament === "NT").length;
    const dcCount = books.filter((b) => b.meta.testament === "DC").length;
    navState.gridTestament = otCount > ntCount ? "OT" : ntCount > 0 ? "NT" : dcCount > 0 ? "DC" : "NT";
    if (books.length >= 6 || totalBlocks > 40) {
      navState.gridOpen = true;
      if (totalBlocks > 40 && books.length > 0) {
        const firstBook = books[0];
        const firstCh = firstBook.chapters.keys().next().value;
        if (firstBook.totalAnnotations > 60 && typeof firstCh === "number") {
          navState.scope = { kind: "chapter", book: firstBook.meta.code, chapter: firstCh };
        } else {
          navState.scope = { kind: "book", book: firstBook.meta.code };
        }
      }
    }
  }

  if (navState.scope.kind === "book" || navState.scope.kind === "chapter") {
    if (!indexed.bookMap.has(navState.scope.book)) {
      navState.scope = { kind: "all" };
    }
  }

  const root = container.createDiv({ cls: embedded ? "il-canon-root is-embedded" : "il-canon-root" });

  // 1. Editorial Document Header
  if (!embedded || doc.header.title) {
    const titleEl = root.createEl(embedded ? "h3" : "h1", {
      cls: "il-doc-title",
      text: doc.header.title || fallbackTitle,
    });
    if (!embedded) {
      const bylineBits: string[] = [];
      if (doc.header.by) bylineBits.push(displayActor(doc.header.by));
      if (doc.header.date) bylineBits.push(doc.header.date);
      if (books.length > 0) {
        bylineBits.push(`${books.length} ${books.length === 1 ? "book" : "books"}`);
      }
      if (totalBlocks > 0) {
        bylineBits.push(`${totalBlocks} ${totalBlocks === 1 ? "passage" : "passages"}`);
      }
      if (bylineBits.length > 0) {
        const byline = root.createDiv({ cls: "il-doc-byline", text: bylineBits.join(" · ") });
        titleEl.insertAdjacentElement("afterend", byline);
      }
    }
  }

  if (totalItems === 0 && !embedded) {
    const p = root.createEl("p", { cls: "interleaf-empty-note" });
    p.append("No annotations yet. ");
    if (onSwitchToSource) {
      const editLink = p.createEl("a", { text: "Edit source", attr: { href: "#" } });
      editLink.addEventListener("click", (ev) => {
        ev.preventDefault();
        onSwitchToSource();
      });
      p.append(".");
    }
    return;
  }

  const navigateToScope = (next: CanonScope, keepGrid?: boolean) => {
    navState.scope = next;
    navState.verseLimit = DEFAULT_VERSE_PAGE;
    if (keepGrid !== undefined) navState.gridOpen = keepGrid;
    if (next.kind === "book" || next.kind === "chapter") {
      const m = indexed.bookMap.get(next.book);
      if (m) navState.gridTestament = m.testament;
    }
    onStateChange?.();
  };

  const navigateToRef = (canonRef: string) => {
    const parsed = engine.parseRef(canonRef);
    if (!parsed) return;
    const bucket = booksByCode.get(parsed.book);
    if (!bucket) {
      void app.workspace.openLinkText(canonRef, sourcePath, false);
      return;
    }
    if (parsed.chapter !== null && bucket.chapters.has(parsed.chapter)) {
      navigateToScope({ kind: "chapter", book: parsed.book, chapter: parsed.chapter }, false);
    } else {
      navigateToScope({ kind: "book", book: parsed.book }, false);
    }
  };

  // 2. Canon Navigation Strip + Collapsible Book/Chapter Grid Picker
  if (!embedded) {
    const navWrap = root.createDiv({ cls: "il-canon-nav" });
    const bar = navWrap.createDiv({ cls: "il-canon-bar" });
    const left = bar.createDiv({ cls: "il-canon-crumbs" });

    const scope = navState.scope;
    const isAll = scope.kind === "all";

    const allBtn = left.createEl("button", {
      cls: `il-scope-pill${isAll ? " is-active" : ""}`,
      type: "button",
      text: "All",
    });
    allBtn.addEventListener("click", () => navigateToScope({ kind: "all" }));

    if (scope.kind === "book" || scope.kind === "chapter") {
      const activeMeta = indexed.bookMap.get(scope.book);
      left.createSpan({ cls: "il-crumb-sep", text: "›" });
      const bookBtn = left.createEl("button", {
        cls: `il-scope-pill${scope.kind === "book" ? " is-active" : ""}`,
        type: "button",
        text: activeMeta?.name ?? scope.book,
      });
      bookBtn.addEventListener("click", () => navigateToScope({ kind: "book", book: scope.book }));

      if (scope.kind === "chapter") {
        left.createSpan({ cls: "il-crumb-sep", text: "›" });
        left.createSpan({
          cls: "il-scope-pill is-active is-static",
          text: `Chapter ${scope.chapter}`,
        });
      }
    } else {
      const inlineLimit = 6;
      for (const b of books.slice(0, inlineLimit)) {
        const bBtn = left.createEl("button", {
          cls: "il-scope-pill",
          type: "button",
        });
        bBtn.createSpan({ text: b.meta.name });
        bBtn.createSpan({ cls: "il-pill-count", text: String(b.totalAnnotations) });
        bBtn.addEventListener("click", () =>
          navigateToScope({ kind: "book", book: b.meta.code }, false),
        );
      }
      if (books.length > inlineLimit) {
        const moreBtn = left.createEl("button", {
          cls: "il-scope-pill",
          type: "button",
          text: `+${books.length - inlineLimit} books`,
        });
        moreBtn.addEventListener("click", () => {
          navState.gridOpen = !navState.gridOpen;
          onStateChange?.();
        });
      }
      if (doc.chains.length > 0) {
        const cBtn = left.createEl("button", {
          cls: `il-scope-pill${scope.kind === "chains" ? " is-active" : ""}`,
          type: "button",
        });
        cBtn.createSpan({ text: "Chains" });
        cBtn.createSpan({ cls: "il-pill-count", text: String(doc.chains.length) });
        cBtn.addEventListener("click", () => navigateToScope({ kind: "chains" }, false));
      }
      if (doc.rules.length > 0) {
        const rBtn = left.createEl("button", {
          cls: `il-scope-pill${scope.kind === "rules" ? " is-active" : ""}`,
          type: "button",
        });
        rBtn.createSpan({ text: "Rules" });
        rBtn.createSpan({ cls: "il-pill-count", text: String(doc.rules.length) });
        rBtn.addEventListener("click", () => navigateToScope({ kind: "rules" }, false));
      }
    }

    const gridToggle = bar.createEl("button", {
      cls: `il-grid-toggle${navState.gridOpen ? " is-active" : ""}`,
      type: "button",
      attr: {
        "aria-label": "Canon book & chapter grid",
        title: "Browse canon books & chapters",
        "aria-expanded": String(navState.gridOpen),
      },
    });
    const gridIc = gridToggle.createSpan({ cls: "il-grid-toggle-icon" });
    setIcon(gridIc, "layout-grid");
    gridToggle.createSpan({ text: "Canon" });
    gridToggle.addEventListener("click", () => {
      navState.gridOpen = !navState.gridOpen;
      onStateChange?.();
    });

    if (navState.gridOpen) {
      const panel = navWrap.createDiv({ cls: "il-canon-panel" });
      const hasDc =
        books.some((b) => b.meta.testament === "DC") ||
        doc.header.v11n === "cath" ||
        doc.header.v11n === "lxx";
      const tabsRow = panel.createDiv({ cls: "il-testament-tabs" });
      const testaments: Array<{ id: "OT" | "NT" | "DC"; label: string }> = [
        { id: "OT", label: "Old Testament" },
        { id: "NT", label: "New Testament" },
        ...(hasDc ? [{ id: "DC" as const, label: "Deuterocanon" }] : []),
      ];

      for (const t of testaments) {
        const annotatedInT = books.filter((b) => b.meta.testament === t.id).length;
        const tBtn = tabsRow.createEl("button", {
          cls: `il-testament-tab${navState.gridTestament === t.id ? " is-active" : ""}`,
          type: "button",
        });
        tBtn.createSpan({ text: t.label });
        if (annotatedInT > 0) {
          tBtn.createSpan({ cls: "il-pill-count", text: String(annotatedInT) });
        }
        tBtn.addEventListener("click", () => {
          navState.gridTestament = t.id;
          onStateChange?.();
        });
      }

      const bookGrid = panel.createDiv({ cls: "il-book-grid" });
      const activeBookCode =
        scope.kind === "book" || scope.kind === "chapter" ? scope.book : null;

      for (const meta of catalog) {
        if (meta.testament !== navState.gridTestament) continue;
        const bucket = booksByCode.get(meta.code);
        const hasNotes = Boolean(bucket && bucket.totalAnnotations > 0);
        const isCurrent = activeBookCode === meta.code;
        const cell = bookGrid.createEl("button", {
          cls: `il-book-cell${hasNotes ? " has-notes" : ""}${isCurrent ? " is-active" : ""}`,
          type: "button",
          attr: {
            title: hasNotes
              ? `${meta.name} (${bucket!.totalAnnotations} annotations)`
              : `${meta.name} (${meta.chapters} ch.)`,
          },
        });
        cell.createSpan({ cls: "il-book-cell-name", text: shortBookLabel(meta) });
        if (hasNotes) {
          cell.createSpan({ cls: "il-book-cell-count", text: String(bucket!.totalAnnotations) });
        }
        cell.addEventListener("click", () =>
          navigateToScope({ kind: "book", book: meta.code }, false),
        );
      }
    }

    if (scope.kind === "book" || scope.kind === "chapter") {
      const meta = indexed.bookMap.get(scope.book);
      const bucket = booksByCode.get(scope.book);
      if (meta) {
        const chPanel = navWrap.createDiv({ cls: "il-chapter-picker" });
        const chGrid = chPanel.createDiv({ cls: "il-chapter-grid" });

        const hasBookIntro = Boolean(
          bucket &&
            (bucket.introMarks.length ||
              bucket.introNotes.length ||
              bucket.introXrefs.length ||
              bucket.introReads.length),
        );

        const allChBtn = chGrid.createEl("button", {
          cls: `il-ch-cell is-all${scope.kind === "book" ? " is-active" : ""}${hasBookIntro ? " has-notes" : ""}`,
          type: "button",
          text: "All",
          attr: { title: `All of ${meta.name}` },
        });
        allChBtn.addEventListener("click", () =>
          navigateToScope({ kind: "book", book: meta.code }, false),
        );

        for (let c = 1; c <= meta.chapters; c++) {
          const chBucket = bucket?.chapters.get(c);
          const hasChNotes = Boolean(chBucket);
          const isCurrent = scope.kind === "chapter" && scope.chapter === c;
          const cell = chGrid.createEl("button", {
            cls: `il-ch-cell${hasChNotes ? " has-notes" : ""}${isCurrent ? " is-active" : ""}`,
            type: "button",
            text: String(c),
            attr: { title: `${meta.name} ${c}` },
          });
          cell.addEventListener("click", () => {
            if (isCurrent) {
              navigateToScope({ kind: "book", book: meta.code }, false);
            } else {
              navigateToScope({ kind: "chapter", book: meta.code, chapter: c }, false);
            }
          });
        }
      }
    }
  }

  // 3. Calm Editorial Study Body (Zero Color Soup, Clear Signal Hierarchy)
  const bodyEl = root.createDiv({ cls: "il-canon-body" });
  const mdTasks: Array<() => Promise<void>> = [];
  const verseBudget = embedded
    ? 200
    : Math.max(DEFAULT_VERSE_PAGE, navState.verseLimit || DEFAULT_VERSE_PAGE);
  let renderedVerses = 0;
  let skippedVerses = 0;

  const renderMarkdownNote = (targetEl: HTMLElement, noteText: string) => {
    mdTasks.push(async () => {
      if (isStale?.() || !targetEl.isConnected) return;
      await MarkdownRenderer.render(app, noteText, targetEl, sourcePath, component);
      if (isStale?.() || !targetEl.isConnected) return;
      for (const link of Array.from(targetEl.querySelectorAll("a"))) {
        if (link.classList.contains("tag")) {
          link.classList.remove("tag");
          link.classList.add("il-quiet-tag");
          link.addEventListener("click", (ev) => {
            ev.preventDefault();
            openObsidianTagSearch(app, link.textContent ?? "");
          });
          continue;
        }
        if (link.classList.contains("internal-link")) {
          const dataHref = link.getAttribute("data-href") ?? "";
          const parsed = engine.parseRef(dataHref.trim());
          if (parsed) {
            link.textContent = engine.humanRefLabel(parsed.canonical);
            link.classList.add("il-ref-link");
            link.classList.remove("is-unresolved");
            link.addEventListener("click", (ev) => {
              ev.preventDefault();
              navigateToRef(parsed.canonical);
            });
          }
        }
      }

      // Turn Strong's numbers (G2631 / H2617) into clean hyperlinks to their definitions
      const walker = activeDocument.createTreeWalker(targetEl, NodeFilter.SHOW_TEXT);
      const textNodes: Text[] = [];
      let cur = walker.nextNode();
      while (cur) {
        if (
          cur.nodeValue &&
          new RegExp(STRONGS_CODE_RE.source).test(cur.nodeValue) &&
          !cur.parentElement?.closest("code, pre, a")
        ) {
          textNodes.push(cur as Text);
        }
        cur = walker.nextNode();
      }
      for (const tn of textNodes) {
        const frag = createFragment();
        appendTextWithStrongsLinks(frag, tn.nodeValue ?? "");
        tn.parentNode?.replaceChild(frag, tn);
      }
    });
  };

  const renderAnnotationsStack = (
    parent: HTMLElement,
    items: {
      marks: readonly MarkArtifact[];
      notes: readonly NoteArtifact[];
      xrefs: readonly XrefArtifact[];
      reads?: readonly ReadArtifact[];
    },
    showSectionLabels = true,
  ) => {
    const groupedXrefs = groupXrefsForDisplay(items.xrefs);
    const presentSections =
      (items.marks.length > 0 ? 1 : 0) +
      (items.notes.length > 0 ? 1 : 0) +
      (groupedXrefs.length > 0 ? 1 : 0);
    const labelSections = showSectionLabels || presentSections > 1;

    // 1. Highlights section
    if (items.marks.length > 0) {
      const sec = parent.createDiv({ cls: "il-subsec" });
      if (labelSections) {
        sec.createDiv({
          cls: "il-subsec-label",
          text: items.marks.length === 1 ? "Highlight" : "Highlights",
        });
      }
      const strip = sec.createDiv({ cls: "il-marks-flow" });
      for (const m of items.marks) {
        const chip = strip.createSpan({ cls: "il-mark-inline" });
        if (m.quote) {
          chip.createEl("mark", {
            cls: `il-hl-wash${isAiProposed(m.blame) ? " is-ai-proposed" : ""}`,
            text: `\u201C${m.quote}\u201D`,
            attr: { "data-il-style": m.style },
          });
        } else {
          const dot = chip.createSpan({ cls: `il-swatch is-${m.style}` });
          dot.setAttribute("aria-hidden", "true");
          chip.createSpan({ cls: "il-mark-whole", text: m.style });
        }
        if (m.tr) {
          chip.createSpan({ cls: "il-tr", text: m.tr });
        }
        if (isAiProposed(m.blame)) {
          appendProvenance(chip, m.blame, doc.header.by, m.line, onVerifyLine);
        }
      }
    }

    // 2. Notes section
    if (items.notes.length > 0) {
      const sec = parent.createDiv({ cls: "il-subsec" });
      if (labelSections) {
        sec.createDiv({
          cls: "il-subsec-label",
          text: items.notes.length === 1 ? "Note" : "Notes",
        });
      }
      for (const n of items.notes) {
        const noteWrap = sec.createDiv({ cls: "il-note-block" });
        const proseEl = noteWrap.createDiv({ cls: "il-note-prose" });
        renderMarkdownNote(proseEl, n.text);

        const hasNoteProv =
          isAiProposed(n.blame) ||
          Boolean(n.blame.verifiedBy && (n.blame.actorKind === "ai" || n.blame.actorKind === "tool" || n.blame.via)) ||
          (Boolean(n.blame.by) && n.blame.by !== doc.header.by && n.blame.by !== "human:anonymous") ||
          (Boolean(n.blame.date) && n.blame.date !== doc.header.date);

        if (hasNoteProv) {
          const meta = noteWrap.createDiv({ cls: "il-note-prov-row" });
          appendProvenance(meta, n.blame, doc.header.by, n.line, onVerifyLine);
          if (n.blame.date && n.blame.date !== doc.header.date) {
            meta.createSpan({ cls: "il-prov-muted", text: n.blame.date });
          }
        }
      }
    }

    // 3. Cross-references section
    if (groupedXrefs.length > 0) {
      const sec = parent.createDiv({ cls: "il-subsec" });
      if (labelSections) {
        sec.createDiv({
          cls: "il-subsec-label",
          text: items.xrefs.length === 1 ? "Cross-reference" : "Cross-references",
        });
      }
      const xrefsWrap = sec.createDiv({ cls: "il-xref-list" });
      for (const gx of groupedXrefs) {
        const item = xrefsWrap.createDiv({ cls: "il-xref-group" });
        const arrow = item.createSpan({ cls: "il-xref-arrow" });
        setIcon(arrow, gx.bidirectional ? "arrow-left-right" : "arrow-right");

        gx.targets.forEach((toRef, idx) => {
          if (idx > 0) item.append(", ");
          const targetLink = item.createEl("a", {
            cls: "il-ref-link",
            text: engine.humanRefLabel(toRef),
            attr: { href: toRef, "data-href": toRef },
          });
          targetLink.addEventListener("click", (ev) => {
            ev.preventDefault();
            navigateToRef(toRef);
          });
        });

        if (gx.rel && gx.rel !== "see") {
          item.createSpan({ cls: "il-xref-rel", text: gx.rel });
        }
        appendProvenance(item, gx.blame, doc.header.by, gx.line, onVerifyLine);
      }
    }

    // 4. Quiet deduplicated tags + verse-level read log
    const dedupTags: string[] = [];
    const seenTags = new Set<string>();
    for (const m of items.marks) {
      for (const t of m.tags) {
        if (!seenTags.has(t)) {
          seenTags.add(t);
          dedupTags.push(t);
        }
      }
    }
    for (const n of items.notes) {
      for (const t of n.tags) {
        if (!seenTags.has(t)) {
          seenTags.add(t);
          dedupTags.push(t);
        }
      }
    }

    const hasReads = Boolean(items.reads && items.reads.length > 0);
    if (dedupTags.length > 0 || hasReads) {
      const metaLine = parent.createDiv({ cls: "il-footer-tags" });
      for (const tag of dedupTags) {
        appendQuietTag(app, metaLine, tag);
      }
      if (items.reads && items.reads.length > 0) {
        const readSpan = metaLine.createSpan({ cls: "il-read-inline" });
        const ic = readSpan.createSpan({ cls: "il-read-icon" });
        setIcon(ic, "check");
        const labels = items.reads.map((r) => (r.plan ? `${r.date} (${r.plan})` : r.date));
        readSpan.createSpan({ text: `Read ${labels.join(" · ")}` });
      }
    }
  };

  const renderChapterGroup = (bookEl: HTMLElement, bookMeta: BookMeta, ch: ChapterBucket) => {
    const chEl = bookEl.createDiv({ cls: "il-chapter-group" });
    const chHead = chEl.createDiv({ cls: "il-chapter-head" });

    const chTitleBtn = chHead.createEl("button", {
      cls: "il-chapter-title",
      type: "button",
      text: `Chapter ${ch.chapter}`,
    });
    if (!embedded) {
      chTitleBtn.addEventListener("click", () =>
        navigateToScope({ kind: "chapter", book: bookMeta.code, chapter: ch.chapter }, false),
      );
    }

    const chRight = chHead.createDiv({ cls: "il-chapter-right" });
    if (ch.reads.length > 0) {
      const latest = ch.reads[ch.reads.length - 1];
      const badge = chRight.createSpan({ cls: "il-read-badge" });
      const ic = badge.createSpan({ cls: "il-read-icon" });
      setIcon(ic, "check");
      const countText = ch.reads.length > 1 ? `Read ${ch.reads.length}× · ` : "Read ";
      const planText = latest.plan ? ` · ${latest.plan}` : "";
      badge.createSpan({ text: `${countText}${latest.date}${planText}` });
      badge.setAttribute(
        "title",
        ch.reads.map((r) => (r.plan ? `${r.date} (${r.plan})` : r.date)).join("\n"),
      );
    }

    // Chapter overview (`@ROM.8`) — calm muted prose directly under chapter title (no noisy left bar)
    if (
      ch.overviewMarks.length > 0 ||
      ch.overviewNotes.length > 0 ||
      ch.overviewXrefs.length > 0
    ) {
      const overviewEl = chEl.createDiv({ cls: "il-chapter-overview" });
      renderAnnotationsStack(
        overviewEl,
        {
          marks: ch.overviewMarks,
          notes: ch.overviewNotes,
          xrefs: ch.overviewXrefs,
        },
        false,
      );
    }

    // Verse margin ledger (`8:1–2`, `8:15–17`, `52:13–53:12`)
    if (ch.verses.length > 0) {
      const ledger = chEl.createDiv({ cls: "il-verse-ledger" });
      for (const v of ch.verses) {
        if (renderedVerses >= verseBudget) {
          skippedVerses += 1;
          continue;
        }
        renderedVerses += 1;
        const entry = ledger.createDiv({ cls: "il-verse-entry" });
        const rail = entry.createDiv({ cls: "il-verse-rail" });
        rail.createSpan({
          cls: "il-verse-num",
          text: v.label,
          attr: { title: `${engine.humanRefLabel(v.ref)} (${v.ref})` },
        });

        const vBody = entry.createDiv({ cls: "il-verse-body" });
        renderAnnotationsStack(vBody, {
          marks: v.marks,
          notes: v.notes,
          xrefs: v.xrefs,
          reads: v.reads,
        });
      }
    }
  };

  const renderBookGroup = (book: BookBucket, onlyChapter?: number) => {
    const bookEl = bodyEl.createDiv({ cls: "il-book-group" });
    const head = bookEl.createDiv({ cls: "il-book-head" });
    const titleWrap = head.createDiv({ cls: "il-book-title-wrap" });

    const bookBtn = titleWrap.createEl("button", {
      cls: "il-book-title",
      type: "button",
      text: book.meta.name,
    });
    if (!embedded) {
      bookBtn.addEventListener("click", () =>
        navigateToScope({ kind: "book", book: book.meta.code }, false),
      );
    }
    titleWrap.createSpan({
      cls: "il-book-meta",
      text: book.meta.section,
    });

    // Book-level intro (`@ROM`) — calm unboxed prose right below Book heading (no grey card!)
    if (
      onlyChapter === undefined &&
      (book.introMarks.length > 0 ||
        book.introNotes.length > 0 ||
        book.introXrefs.length > 0 ||
        book.introReads.length > 0)
    ) {
      const introEl = bookEl.createDiv({ cls: "il-book-intro" });
      renderAnnotationsStack(
        introEl,
        {
          marks: book.introMarks,
          notes: book.introNotes,
          xrefs: book.introXrefs,
          reads: book.introReads,
        },
        false,
      );
    }

    if (onlyChapter !== undefined) {
      const ch = book.chapters.get(onlyChapter);
      if (ch) {
        renderChapterGroup(bookEl, book.meta, ch);
      } else {
        const emptyCh = bookEl.createDiv({ cls: "il-empty-scope" });
        emptyCh.createSpan({ text: `No annotations in ${book.meta.name} ${onlyChapter} yet.` });
        if (onSwitchToSource) {
          const editLink = emptyCh.createEl("a", { text: "Edit source", attr: { href: "#" } });
          editLink.addEventListener("click", (ev) => {
            ev.preventDefault();
            onSwitchToSource();
          });
        }
      }
      return;
    }

    for (const ch of book.chapters.values()) {
      if (renderedVerses >= verseBudget) {
        skippedVerses += ch.verses.length;
        continue;
      }
      renderChapterGroup(bookEl, book.meta, ch);
    }
  };

  const renderChainsSection = (chains: readonly ChainDef[]) => {
    if (chains.length === 0) return;
    const sec = bodyEl.createDiv({ cls: "il-book-group" });
    const head = sec.createDiv({ cls: "il-book-head" });
    const wrap = head.createDiv({ cls: "il-book-title-wrap" });
    wrap.createSpan({ cls: "il-book-title is-static", text: "Chains" });

    for (const c of chains) {
      const row = sec.createDiv({ cls: "il-chain-card" });
      const rowHead = row.createDiv({ cls: "il-chain-head" });
      rowHead.createSpan({ cls: "il-chain-name", text: c.name });
      if (c.rel && c.rel !== "see") rowHead.createSpan({ cls: "il-xref-rel", text: c.rel });
      appendProvenance(rowHead, c.blame, doc.header.by, c.line, onVerifyLine);

      const trail = row.createDiv({ cls: "il-chain-trail" });
      c.refs.forEach((ref, idx) => {
        if (idx > 0) {
          const arr = trail.createSpan({ cls: "il-chain-sep" });
          setIcon(arr, "arrow-right");
        }
        const hop = trail.createEl("a", {
          cls: "il-ref-link",
          text: engine.humanRefLabel(ref),
          attr: { href: ref, "data-href": ref },
        });
        hop.addEventListener("click", (ev) => {
          ev.preventDefault();
          navigateToRef(ref);
        });
      });
    }
  };

  const renderRulesSection = (rules: readonly RuleDef[]) => {
    if (rules.length === 0) return;
    const sec = bodyEl.createDiv({ cls: "il-book-group" });
    const head = sec.createDiv({ cls: "il-book-head" });
    const wrap = head.createDiv({ cls: "il-book-title-wrap" });
    wrap.createSpan({ cls: "il-book-title is-static", text: "Rules" });

    for (const r of rules) {
      const row = sec.createDiv({ cls: "il-rule-card" });
      const top = row.createDiv({ cls: "il-rule-top" });
      if (r.style) {
        top.createSpan({ cls: `il-swatch is-${r.style}` });
      }
      const nameSpan = top.createSpan({ cls: "il-rule-name" });
      appendTextWithStrongsLinks(nameSpan, r.name);
      for (const tag of [...r.tags, ...r.applyTags]) appendQuietTag(app, top, tag);
      appendProvenance(top, r.blame, doc.header.by, r.line, onVerifyLine);

      const whereEl = row.createEl("code", { cls: "il-rule-where" });
      appendTextWithStrongsLinks(whereEl, `where ${r.whereExpr}`);
    }
  };

  const scope = navState.scope;
  if (scope.kind === "all" || embedded) {
    for (const b of books) {
      if (renderedVerses >= verseBudget) {
        for (const ch of b.chapters.values()) skippedVerses += ch.verses.length;
        continue;
      }
      renderBookGroup(b);
    }
    if (renderedVerses < verseBudget) {
      renderChainsSection(doc.chains);
      renderRulesSection(doc.rules);
    }
  } else if (scope.kind === "book") {
    const b = booksByCode.get(scope.book);
    if (b) {
      renderBookGroup(b);
    } else {
      const meta = indexed.bookMap.get(scope.book);
      const emptyBook = bodyEl.createDiv({ cls: "il-empty-scope" });
      emptyBook.createSpan({ text: `No annotations in ${meta?.name ?? scope.book} yet.` });
      if (onSwitchToSource) {
        const editLink = emptyBook.createEl("a", { text: "Edit source", attr: { href: "#" } });
        editLink.addEventListener("click", (ev) => {
          ev.preventDefault();
          onSwitchToSource();
        });
      }
    }
  } else if (scope.kind === "chapter") {
    const b = booksByCode.get(scope.book);
    if (b) {
      renderBookGroup(b, scope.chapter);
    } else {
      const meta = indexed.bookMap.get(scope.book);
      const emptyCh = bodyEl.createDiv({ cls: "il-empty-scope" });
      emptyCh.createSpan({
        text: `No annotations in ${meta?.name ?? scope.book} ${scope.chapter} yet.`,
      });
      if (onSwitchToSource) {
        const editLink = emptyCh.createEl("a", { text: "Edit source", attr: { href: "#" } });
        editLink.addEventListener("click", (ev) => {
          ev.preventDefault();
          onSwitchToSource();
        });
      }
    }
  } else if (scope.kind === "chains") {
    renderChainsSection(doc.chains);
  } else if (scope.kind === "rules") {
    renderRulesSection(doc.rules);
  }

  if (skippedVerses > 0 && !embedded) {
    const moreWrap = bodyEl.createDiv({ cls: "il-empty-scope" });
    moreWrap.createSpan({
      text: `Showing first ${renderedVerses} passages (${skippedVerses} more in this view). Use Canon above to jump to any book or chapter, or `,
    });
    const moreLink = moreWrap.createEl("a", {
      text: `show ${Math.min(DEFAULT_VERSE_PAGE, skippedVerses)} more`,
      attr: { href: "#" },
    });
    moreLink.addEventListener("click", (ev) => {
      ev.preventDefault();
      navState.verseLimit = renderedVerses + DEFAULT_VERSE_PAGE;
      onStateChange?.();
    });
  }

  // Render Markdown notes in small batches so huge synced `.leaf` files stay responsive
  const BATCH_SIZE = 10;
  for (let i = 0; i < mdTasks.length; i += BATCH_SIZE) {
    if (isStale?.()) return;
    await Promise.all(mdTasks.slice(i, i + BATCH_SIZE).map((fn) => fn()));
  }
  if (embedded && totalItems === 0) {
    new Notice("Empty .leaf block.");
  }
}
