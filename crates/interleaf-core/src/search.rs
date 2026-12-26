//! Zero-dependency, 0-ML client-side `v7-Det` Scripture search engine (`SearchPackV3`).
//!
//! Single-source Rust engine extending `route.bible`'s `v6-Det` architecture:
//! - BM25 length-normalized BSB text + corpus-intrinsic KJV-diff channel + OpenBible/Clef topics
//!   + entities + events + Nave's + pastoral Core v3 + stem-aligned offline SPLADE++ sparse unigrams (`sp`)
//! - Pre-merged, impact-sorted WAND-Unified postings with single-byte O(1) dense lookup & deep-tail retention
//! - Offline-distilled unordered window<=2 concept pairs (`bi`)
//! - IDF-weighted coverage (`idf^1.35`) & direct label matching (`who/what/where is` entity lift)
//! - Query-specificity-adaptive prominence prior (`PRIOR_FLOOR = 0.24`, deep-tail long-query floor `0.06`)
//! - Same-chapter ±2 (±3 narrative) neighbor context diffusion + joint slot coverage lift
//! - Verse-intrinsic Context Guard (`cg`) suppressing misquoted/flawed-speaker traps
//! - Typed Echo cross-reference (`xr`) propagation + near-tie salience tie-breaking
//! - Length-bucketed Damerau-Levenshtein typo snapping, anti-hijack book/chapter hints, & QPP-NQC confidence

use crate::json::{push_json_escaped, push_json_opt_str, push_json_str_array, push_json_usize};
use crate::query::CorpusVerse;
use crate::refs::{lookup_book, BOOKS};
use std::collections::{HashMap as StdHashMap, HashSet as StdHashSet};
use std::hash::{BuildHasherDefault, Hasher};

#[derive(Default)]
pub struct FxHasher(u64);

impl Hasher for FxHasher {
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut h = self.0;
        for &b in bytes {
            h = (h.rotate_left(5) ^ (b as u64)).wrapping_mul(0x517cc1b727220a95);
        }
        self.0 = h;
    }
    #[inline]
    fn write_u16(&mut self, i: u16) {
        self.0 = (self.0.rotate_left(5) ^ (i as u64)).wrapping_mul(0x517cc1b727220a95);
    }
    #[inline]
    fn write_usize(&mut self, i: usize) {
        self.0 = (self.0.rotate_left(5) ^ (i as u64)).wrapping_mul(0x517cc1b727220a95);
    }
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
}

type HashMap<K, V> = StdHashMap<K, V, BuildHasherDefault<FxHasher>>;
type HashSet<T> = StdHashSet<T, BuildHasherDefault<FxHasher>>;

const PROM_MULT: [f32; 6] = [0.68, 0.82, 0.94, 1.0, 1.12, 1.24];
const DENSE_CR_LUT: [f32; 4] = [0.45, 0.82, 0.92, 1.0];
const CR_LUT: [f32; 9] = [0.45, 0.72, 0.78, 0.82, 0.85, 0.88, 0.90, 0.95, 1.0];
const DENSE_DF_THRESHOLD: usize = 450;
const BM25_B: f64 = 0.22;
const PRIOR_FLOOR: f64 = 0.24;
const ENT_EV_W: f64 = 0.95;
const NAVES_W: f64 = 0.9;
const SPARSE_UNI_W: f64 = 1.05;
const SPARSE_PAIR_W: f64 = 0.72;
const XREF_W: f64 = 0.12;
const TOP_K: usize = 96;

#[inline]
fn inv_log_sp() -> f64 {
    1.0 / (255.0_f64 / 12.0).ln_1p()
}

#[inline]
fn inv_log_bi() -> f64 {
    1.0 / (255.0_f64 / 10.0).ln_1p()
}

#[inline]
fn pair_cov_unit() -> f64 {
    5.5_f64.powf(1.35)
}

// ---------------------------------------------------------------------------
// Text Normalization, Stemming, Synonyms, Typo Distance & Book Hints
// ---------------------------------------------------------------------------

const DEFAULT_SYNONYM_GROUPS: &[&[&str]] = &[
    // Emotions, anxiety, peace, fear, courage
    &["worry", "worried", "worrying", "anxious", "anxiety", "fret", "stress", "overwhelmed"],
    &["scared", "afraid", "fear", "fearful", "terrified", "dread", "frightened", "timid", "timidity", "cowardice", "coward"],
    &["brave", "courage", "courageous", "bold", "boldness", "fearless"],
    &["peace", "calm", "tranquil", "stillness", "rest", "restful"],
    &["sad", "sadness", "sorrow", "sorrowful", "grief", "grieve", "mourn", "mourning", "heartbroken", "brokenhearted", "loss"],
    &["cry", "cried", "crying", "weep", "wept", "weeping", "tear", "tears", "sobbing"],
    &["happy", "happiness", "joy", "joyful", "glad", "gladness", "rejoice", "cheerful", "delight"],
    &["angry", "anger", "mad", "wrath", "fury", "rage", "temper", "irritated", "enraged"],
    &["lonely", "loneliness", "alone", "abandoned", "forsaken", "isolated", "deserted"],
    &["exhausted", "tired", "weary", "burnout", "burnt", "fatigued", "worn", "burdened", "heavy"],
    &["embarrassed", "ashamed", "shame", "disgrace", "humiliated", "guilt", "guilty", "condemnation", "condemned"],
    &["disappoint", "disappointed", "disappoints", "letdown", "fail", "fails"],
    // Love, mercy, grace, forgiveness, reconciliation
    &["love", "charity", "affection", "devotion", "compassion", "mercy"],
    &["mercy", "merciful", "compassion", "pity", "grace", "gracious", "lovingkindness", "steadfast"],
    &["forgive", "forgiveness", "pardon", "excuse", "absolve", "mercy"],
    &["confess", "admit", "acknowledge", "repent"],
    &["sufficient", "enough", "adequate"],
    &["revenge", "avenge", "vengeance", "retaliate", "payback", "repay", "grudge"],
    &["enemy", "enemies", "adversary", "foe", "opponent", "persecutor"],
    &["betray", "betrayed", "betrayal", "hurt", "hurts", "wronged", "offend", "offended", "sinned"],
    &["patient", "patience", "longsuffering", "endure", "endurance", "persevere", "perseverance", "steadfast"],
    &["kind", "kindness", "gentle", "gentleness", "tender", "tenderhearted"],
    // Mind, heart, wisdom, transformation, guidance
    &["mind", "mindset", "thinking", "think", "thought", "thoughts", "heart", "attitude"],
    &["change", "transform", "transformed", "renew", "renewal", "renewing", "upgrade", "remake"],
    &["copy", "conform", "conformed", "imitate", "pattern", "culture", "world", "worldly", "age"],
    &["brainwash", "deceive", "deceived", "conform", "conformed", "captive", "mislead"],
    &["wisdom", "wise", "understanding", "smarts", "insight", "discernment", "knowledge", "prudence"],
    &["rely", "lean", "depend", "trust", "confide"],
    &["guide", "direct", "lead", "path", "paths", "way", "straight", "lamp", "light"],
    &["guard", "protect", "keep", "watch", "preserve", "shield", "defend"],
    // God's providence, salvation, faith, sin
    &["redeem", "redeems", "work", "works", "turn", "turns", "restore", "restores", "good"],
    &["separate", "divide", "part", "sever", "cut", "split"],
    &["nothing", "neither", "none", "never"],
    &["quick", "swift", "fast", "ready"],
    &["listen", "hear", "hearing"],
    &["reply", "answer", "response"],
    &["calm", "calms", "turns", "quiet", "soothe", "soft"],
    &["treasure", "wealth", "riches", "money", "gold", "valuables"],
    &["dark", "darkest", "shadow", "darkness", "gloom"],
    &["prevail", "succeed", "prosper", "win", "triumph"],
    &["sin", "sins", "sinful", "mistake", "mistakes", "wrong", "wrongdoing", "transgression", "iniquity", "blew", "mess", "messed", "wicked", "evil", "bad"],
    &["perfect", "righteous", "blameless", "flawless", "sinless", "holy"],
    &["short", "fall", "fallen", "miss", "lacking"],
    &["save", "saved", "salvation", "rescue", "deliver", "delivered", "deliverance"],
    &["faith", "believe", "believing", "trust", "confidence", "assurance", "conviction", "evidence"],
    &["unseen", "invisible", "seen"],
    &["doubt", "doubting", "uncertain", "unsure", "wavering"],
    &["brag", "boast", "boasting", "pride", "proud", "arrogant", "haughty"],
    &["humble", "humility", "meek", "meekness", "lowly", "modest"],
    &["sacrifice", "offering", "offer", "present", "give", "altar"],
    &["gift", "free", "wages", "pays", "pay", "earn", "earned", "reward"],
    // Prayer, gathering, scripture, speech
    &["pray", "prayer", "praying", "petition", "supplication", "intercede", "ask", "plead"],
    &["gather", "gathered", "meet", "meeting", "assemble", "assembled", "together"],
    &["speak", "talk", "talks", "talked", "spoke", "speech", "tongue", "words", "mouth"],
    &["argue", "quarrel", "dispute", "debate", "judge", "judging", "condemn", "criticize"],
    &["food", "eat", "eating", "meat", "drink", "diet"],
    // Work, money, family, authority, trials
    &["boss", "master", "masters", "employer", "supervisor", "authority", "authorities", "government", "rulers", "governing"],
    &["obey", "submit", "submission", "subject", "respect", "honor"],
    &["work", "labor", "toil", "job", "serve", "serving", "service"],
    &["money", "wealth", "riches", "rich", "financial", "finance", "prosper", "prosperity", "succeed", "success"],
    &["debt", "borrow", "borrower", "owe", "lender", "loan"],
    &["poor", "needy", "beggar", "starving", "hungry", "destitute", "impoverished"],
    &["kid", "kids", "child", "children", "son", "sons", "daughter", "youth", "parent", "parenting", "raise", "raising", "train", "discipline"],
    &["dad", "father", "abba", "parent", "adopt", "adopted", "adoption", "heir", "heirs"],
    &["friend", "friends", "companion", "neighbor", "brother", "brothers"],
    // Creation, nature, body, suffering, perseverance
    &["planet", "earth", "world", "universe", "creation", "nature", "heavens", "sky"],
    &["build", "built", "laid", "foundation", "foundations", "create", "created", "made", "formed", "knit"],
    &["born", "birth", "womb", "mother", "conceived"],
    &["suffer", "suffering", "trial", "trials", "tribulation", "affliction", "hardship", "trouble", "pain", "hurt", "harm", "adversity"],
    &["purpose", "plan", "plans", "calling", "destiny", "future", "hope"],
    &["strong", "strength", "strengthen", "strengthens", "power", "mighty", "empower", "endure"],
    &["hide", "hides", "cover", "covers", "covering", "conceal"],
    &["bunch", "multitude", "many", "countless", "abundance"],
    &["flow", "flows", "wellspring", "spring", "springs", "source", "issues"],
    &["tempt", "temptation", "tempted", "test", "tested", "testing", "endure", "bear"],
    &["kill", "kills", "killed", "slay", "slew", "struck", "strike", "strikes", "hit", "smote", "defeat"],
    &["big", "great", "giant", "huge", "large"],
    &["die", "died", "dead", "death", "perish", "grave"],
    &["life", "live", "living", "alive", "eternal", "everlasting", "forever"],
    &["season", "time", "appointed", "moment"],
    &["generous", "generously", "liberally", "freely", "abundant"],
    &["sharp", "sharper", "keen", "piercing"],
    &["rock", "stone", "boulder"],
    &["fire", "fiery", "flame", "flames", "blazing", "burn", "burning"],
    &["donkey", "ass"],
    &["fish", "whale"],
    &["axe", "ax"],
    &["float", "floated", "swim", "swam"],
    &["fruit", "apple", "forbidden"],
    &["bear", "bare", "handle", "endure", "withstand"],
];

const BOOK_ALIASES: &[(&str, &[&str])] = &[
    ("genesis", &["GEN"]), ("gen", &["GEN"]),
    ("exodus", &["EXO"]), ("exod", &["EXO"]), ("ex", &["EXO"]),
    ("leviticus", &["LEV"]), ("lev", &["LEV"]),
    ("numbers", &["NUM"]), ("num", &["NUM"]),
    ("deuteronomy", &["DEU"]), ("deut", &["DEU"]),
    ("joshua", &["JOS"]), ("josh", &["JOS"]),
    ("judges", &["JDG"]), ("judg", &["JDG"]),
    ("ruth", &["RUT"]),
    ("1 samuel", &["1SA"]), ("1samuel", &["1SA"]), ("1sam", &["1SA"]), ("1sa", &["1SA"]),
    ("2 samuel", &["2SA"]), ("2samuel", &["2SA"]), ("2sam", &["2SA"]), ("2sa", &["2SA"]),
    ("samuel", &["1SA", "2SA"]),
    ("1 kings", &["1KI"]), ("1kings", &["1KI"]), ("1kgs", &["1KI"]), ("1ki", &["1KI"]),
    ("2 kings", &["2KI"]), ("2kings", &["2KI"]), ("2kgs", &["2KI"]), ("2ki", &["2KI"]),
    ("kings", &["1KI", "2KI"]),
    ("1 chronicles", &["1CH"]), ("1chronicles", &["1CH"]), ("1chr", &["1CH"]), ("1ch", &["1CH"]),
    ("2 chronicles", &["2CH"]), ("2chronicles", &["2CH"]), ("2chr", &["2CH"]), ("2ch", &["2CH"]),
    ("chronicles", &["1CH", "2CH"]),
    ("ezra", &["EZR"]),
    ("nehemiah", &["NEH"]), ("neh", &["NEH"]),
    ("esther", &["EST"]), ("esth", &["EST"]),
    ("job", &["JOB"]),
    ("psalms", &["PSA"]), ("psalm", &["PSA"]), ("psa", &["PSA"]), ("ps", &["PSA"]),
    ("proverbs", &["PRO"]), ("prov", &["PRO"]), ("pro", &["PRO"]),
    ("ecclesiastes", &["ECC"]), ("eccl", &["ECC"]), ("ecc", &["ECC"]),
    ("song of solomon", &["SNG"]), ("song of songs", &["SNG"]), ("canticles", &["SNG"]),
    ("isaiah", &["ISA"]), ("isa", &["ISA"]),
    ("jeremiah", &["JER"]), ("jer", &["JER"]),
    ("lamentations", &["LAM"]), ("lam", &["LAM"]),
    ("ezekiel", &["EZK"]), ("ezek", &["EZK"]),
    ("daniel", &["DAN"]), ("dan", &["DAN"]),
    ("hosea", &["HOS"]), ("hos", &["HOS"]),
    ("joel", &["JOL"]),
    ("amos", &["AMO"]),
    ("obadiah", &["OBA"]), ("obad", &["OBA"]),
    ("jonah", &["JON"]),
    ("micah", &["MIC"]),
    ("nahum", &["NAM"]),
    ("habakkuk", &["HAB"]), ("hab", &["HAB"]),
    ("zephaniah", &["ZEP"]), ("zeph", &["ZEP"]),
    ("haggai", &["HAG"]), ("hag", &["HAG"]),
    ("zechariah", &["ZEC"]), ("zech", &["ZEC"]),
    ("malachi", &["MAL"]), ("mal", &["MAL"]),
    ("matthew", &["MAT"]), ("matt", &["MAT"]), ("mt", &["MAT"]),
    ("mark", &["MRK"]), ("mk", &["MRK"]),
    ("luke", &["LUK"]), ("lk", &["LUK"]),
    ("john", &["JHN"]), ("jn", &["JHN"]),
    ("acts", &["ACT"]),
    ("romans", &["ROM"]), ("rom", &["ROM"]),
    ("1 corinthians", &["1CO"]), ("1corinthians", &["1CO"]), ("1cor", &["1CO"]), ("1co", &["1CO"]),
    ("2 corinthians", &["2CO"]), ("2corinthians", &["2CO"]), ("2cor", &["2CO"]), ("2co", &["2CO"]),
    ("corinthians", &["1CO", "2CO"]),
    ("galatians", &["GAL"]), ("gal", &["GAL"]),
    ("ephesians", &["EPH"]), ("eph", &["EPH"]),
    ("philippians", &["PHP"]), ("phil", &["PHP"]), ("php", &["PHP"]),
    ("colossians", &["COL"]), ("col", &["COL"]),
    ("1 thessalonians", &["1TH"]), ("1thessalonians", &["1TH"]), ("1thess", &["1TH"]), ("1thes", &["1TH"]),
    ("2 thessalonians", &["2TH"]), ("2thessalonians", &["2TH"]), ("2thess", &["2TH"]), ("2thes", &["2TH"]),
    ("thessalonians", &["1TH", "2TH"]),
    ("1 timothy", &["1TI"]), ("1timothy", &["1TI"]), ("1tim", &["1TI"]), ("1ti", &["1TI"]),
    ("2 timothy", &["2TI"]), ("2timothy", &["2TI"]), ("2tim", &["2TI"]), ("2ti", &["2TI"]),
    ("timothy", &["1TI", "2TI"]),
    ("titus", &["TIT"]),
    ("philemon", &["PHM"]), ("phlm", &["PHM"]),
    ("hebrews", &["HEB"]), ("heb", &["HEB"]),
    ("james", &["JAS"]), ("jas", &["JAS"]),
    ("1 peter", &["1PE"]), ("1peter", &["1PE"]), ("1pet", &["1PE"]), ("1pe", &["1PE"]),
    ("2 peter", &["2PE"]), ("2peter", &["2PE"]), ("2pet", &["2PE"]), ("2pe", &["2PE"]),
    ("peter", &["1PE", "2PE"]),
    ("1 john", &["1JN"]), ("1john", &["1JN"]), ("1jn", &["1JN"]),
    ("2 john", &["2JN"]), ("2john", &["2JN"]), ("2jn", &["2JN"]),
    ("3 john", &["3JN"]), ("3john", &["3JN"]), ("3jn", &["3JN"]),
    ("jude", &["JUD"]),
    ("revelation", &["REV"]), ("revelations", &["REV"]), ("rev", &["REV"]),
];

fn lookup_book_alias(s: &str) -> Option<&'static [&'static str]> {
    for &(name, codes) in BOOK_ALIASES {
        if name == s {
            return Some(codes);
        }
    }
    None
}

fn is_unambiguous_trailing_book(s: &str) -> bool {
    matches!(
        s,
        "genesis" | "exodus" | "leviticus" | "deuteronomy" | "psalms" | "psalm" | "proverbs"
            | "ecclesiastes" | "isaiah" | "jeremiah" | "lamentations" | "ezekiel" | "habakkuk"
            | "zephaniah" | "haggai" | "zechariah" | "malachi" | "matthew" | "luke" | "romans"
            | "corinthians" | "galatians" | "ephesians" | "philippians" | "colossians"
            | "thessalonians" | "timothy" | "philemon" | "hebrews" | "revelation" | "revelations"
            | "1 corinthians" | "2 corinthians" | "1 thessalonians" | "2 thessalonians"
            | "1 timothy" | "2 timothy" | "1 peter" | "2 peter" | "1 john" | "2 john" | "3 john"
            | "1 samuel" | "2 samuel" | "1 kings" | "2 kings" | "1 chronicles" | "2 chronicles"
    )
}

fn is_common_english_book(s: &str) -> bool {
    matches!(
        s,
        "mark" | "acts" | "job" | "kings" | "numbers" | "judges" | "chronicles"
    )
}

fn is_ambiguous_lead_book(s: &str) -> bool {
    matches!(
        s,
        "ruth" | "peter" | "john" | "james" | "luke" | "matthew" | "daniel" | "jonah" | "samuel"
            | "joshua" | "esther" | "ezra" | "nehemiah" | "jude" | "titus"
    )
}

fn is_noun_or_subject_follower(s: &str) -> bool {
    matches!(
        s,
        "of" | "the" | "and" | "not" | "denies" | "denied" | "baptist" | "baptized"
            | "preached" | "walked" | "said" | "told" | "went" | "came" | "killed" | "kills"
            | "slew" | "prayed" | "prays" | "wept" | "cried" | "was" | "is" | "are" | "were" | "had"
            | "has" | "did" | "does" | "for" | "to" | "in" | "on" | "with" | "at" | "by" | "from"
            | "vows" | "vowed" | "rides" | "rode" | "turns" | "turned"
    )
}

fn is_character_keep_word(s: &str) -> bool {
    matches!(
        s,
        "jonah" | "daniel" | "ruth" | "esther" | "ezra" | "nehemiah" | "joshua" | "samuel"
    )
}

pub fn is_stopword(s: &str) -> bool {
    matches!(
        s,
        "a" | "an" | "the" | "and" | "or" | "for" | "of" | "to" | "in" | "on" | "at" | "by" | "as"
            | "is" | "it" | "be" | "am" | "are" | "was" | "were" | "been" | "being" | "do" | "does" | "did"
            | "has" | "have" | "had" | "that" | "this" | "these" | "those" | "with" | "from" | "into"
            | "you" | "your" | "yours" | "we" | "our" | "us" | "me" | "my" | "he" | "him" | "his" | "she"
            | "her" | "they" | "them" | "their" | "its" | "who" | "whom" | "what" | "which" | "where"
            | "when" | "why" | "how" | "will" | "would" | "could" | "should" | "can" | "may" | "might"
            | "shall" | "must" | "but" | "if" | "so" | "than" | "then" | "there" | "here" | "about"
            | "very" | "just" | "also" | "more" | "most" | "much" | "some" | "any" | "only" | "even"
            | "up" | "down" | "out" | "over" | "under" | "off" | "too" | "not" | "no" | "nor" | "dont"
            | "didnt" | "doesnt" | "cant" | "wont" | "isnt" | "arent" | "bible" | "verse" | "scripture"
            | "something" | "pretty" | "sure" | "really" | "actually" | "someone" | "people" | "guy"
            | "stuff" | "make" | "makes" | "made" | "let" | "lets" | "get" | "gets" | "got" | "going"
            | "say" | "says" | "said" | "like" | "dealing" | "feeling" | "feel"
            | "finding" | "staying" | "overcoming" | "controlling" | "because" | "through" | "god"
            | "lord" | "christ" | "jesus" | "caps" | "chapter" | "somewhere" | "near" | "end"
    )
}

#[inline]
fn is_query_stopword(s: &str) -> bool {
    matches!(
        s,
        "verses" | "passage" | "passages" | "chapters" | "mean" | "means" | "meaning"
            | "according" | "biblical" | "shouldnt" | "wouldnt" | "couldnt"
            | "havent" | "hasnt" | "hadnt" | "wasnt" | "werent"
    ) || is_stopword(s)
}

#[inline]
fn is_deity_term(s: &str) -> bool {
    matches!(s, "god" | "lord" | "jesus" | "christ")
}

#[inline]
fn is_phrase_skip(s: &str) -> bool {
    matches!(
        s,
        "the" | "and" | "of" | "in" | "on" | "at" | "by" | "as" | "is" | "for" | "with" | "from"
            | "that" | "this" | "a" | "an" | "to"
    )
}

fn number_word_equiv(s: &str) -> Option<&'static str> {
    match s {
        "one" => Some("1"),
        "two" => Some("2"),
        "three" => Some("3"),
        "four" => Some("4"),
        "five" => Some("5"),
        "six" => Some("6"),
        "seven" => Some("7"),
        "eight" => Some("8"),
        "nine" => Some("9"),
        "ten" => Some("10"),
        "twelve" => Some("12"),
        _ => None,
    }
}

fn irregular_stem(w: &str) -> Option<&'static str> {
    match w {
        "wept" | "weeping" => Some("weep"),
        "cried" | "crying" | "cries" => Some("cry"),
        "died" | "dying" | "dies" => Some("die"),
        "struck" | "stricken" | "strikes" | "striking" => Some("strik"),
        "forgave" | "forgiven" | "forgiving" => Some("forgiv"),
        "built" | "building" => Some("build"),
        "laid" | "laying" => Some("lay"),
        "knew" | "known" | "knowing" => Some("know"),
        "spoke" | "spoken" | "speaking" => Some("speak"),
        "wrote" | "written" | "writing" => Some("writ"),
        "fell" | "fallen" | "falling" => Some("fall"),
        "gave" | "given" | "giving" => Some("giv"),
        "took" | "taken" | "taking" => Some("tak"),
        "came" | "coming" => Some("com"),
        "saw" | "seen" | "seeing" => Some("see"),
        "heard" | "hearing" => Some("hear"),
        "taught" | "teaching" => Some("teach"),
        "thought" | "thinking" => Some("think"),
        "brought" | "bringing" => Some("bring"),
        "sought" | "seeking" => Some("seek"),
        "fought" | "fighting" => Some("fight"),
        "blew" | "blown" => Some("blow"),
        "swam" | "swimming" => Some("swim"),
        "denied" | "denies" | "denying" => Some("deny"),
        "replied" | "replies" => Some("reply"),
        "worried" | "worries" | "worrying" => Some("worry"),
        "anxious" => Some("anxiou"),
        "anxiety" => Some("anxiety"),
        "children" => Some("child"),
        "men" => Some("man"),
        "women" => Some("woman"),
        "feet" => Some("foot"),
        "wolves" => Some("wolf"),
        "lives" => Some("lif"),
        _ => None,
    }
}

fn is_protected_word(w: &str) -> bool {
    matches!(
        w,
        "nothing" | "anything" | "everything" | "something" | "morning" | "evening"
            | "spring" | "string" | "king" | "bring" | "sing" | "wing" | "ring" | "thing"
            | "this" | "his" | "jesus" | "moses" | "judas" | "thomas" | "barnabas" | "silas"
            | "lucas" | "titus" | "festus" | "pilate" | "blessing" | "offering" | "suffering"
            | "understanding" | "beginning" | "darkness" | "kindness" | "weakness" | "goodness"
            | "righteousness" | "forgiveness" | "loneliness" | "happiness" | "sadness" | "boldness"
            | "gentleness" | "meekness" | "stillness" | "witness"
    )
}

#[inline]
fn fold_latin_char(ch: char) -> Option<char> {
    if ch.is_ascii_alphanumeric() {
        return Some(ch.to_ascii_lowercase());
    }
    match ch {
        'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'Ā' | 'ā' => Some('a'),
        'Ç' | 'ç' => Some('c'),
        'È' | 'É' | 'Ê' | 'Ë' | 'è' | 'é' | 'ê' | 'ë' | 'Ē' | 'ē' => Some('e'),
        'Ì' | 'Í' | 'Î' | 'Ï' | 'ì' | 'í' | 'î' | 'ï' | 'Ī' | 'ī' => Some('i'),
        'Ñ' | 'ñ' => Some('n'),
        'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' | 'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'Ō' | 'ō' => Some('o'),
        'Ù' | 'Ú' | 'Û' | 'Ü' | 'ù' | 'ú' | 'û' | 'ü' | 'Ū' | 'ū' => Some('u'),
        'Ý' | 'ý' | 'ÿ' => Some('y'),
        _ => None,
    }
}

fn normalize_text_into(input: &str, out: &mut String) -> u16 {
    let mut prev_space = true;
    let mut tokens: u16 = 0;
    if input.is_ascii() {
        for &b in input.as_bytes() {
            if b == b'\'' || b == b'`' {
                continue;
            }
            if b.is_ascii_alphanumeric() {
                if prev_space {
                    tokens = tokens.saturating_add(1);
                    prev_space = false;
                }
                out.push(b.to_ascii_lowercase() as char);
            } else if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        }
    } else {
        for ch in input.chars() {
            if matches!(ch, '\'' | '`' | '\u{2018}' | '\u{2019}') {
                continue;
            }
            // Combining diacritical marks vanish cleanly (matches NFKD strip)
            if ('\u{0300}'..='\u{036F}').contains(&ch) {
                continue;
            }
            if let Some(folded) = fold_latin_char(ch) {
                if prev_space {
                    tokens = tokens.saturating_add(1);
                    prev_space = false;
                }
                out.push(folded);
            } else if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    tokens
}

pub fn normalize_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    normalize_text_into(input, &mut out);
    out
}

fn push_normalized_padded_into(input: &str, pool: &mut String) -> (u32, u16, u16) {
    let off = pool.len() as u32;
    pool.push(' ');
    let tokens = normalize_text_into(input, pool);
    pool.push(' ');
    let len = (pool.len() as u32 - off).min(u16::MAX as u32) as u16;
    (off, len, tokens)
}

pub fn raw_tokens(input: &str) -> Vec<String> {
    let norm = normalize_text(input);
    if norm.is_empty() {
        return Vec::new();
    }
    norm.split(' ')
        .filter(|w| w.len() >= 2)
        .map(String::from)
        .collect()
}

pub fn stem(word: &str) -> String {
    if word.len() <= 2 {
        return word.to_string();
    }
    if let Some(irr) = irregular_stem(word) {
        return irr.to_string();
    }
    if matches!(
        word,
        "nothing" | "anything" | "everything" | "something" | "this" | "his"
    ) {
        return word.to_string();
    }

    if word.ends_with("iness") && word.len() > 6 {
        let mut s = String::with_capacity(word.len() - 4);
        s.push_str(&word[..word.len() - 5]);
        s.push('y');
        return s;
    }

    let mut w: &str = word;
    if w.ends_with("ness") && w.len() > 6 {
        w = &w[..w.len() - 4];
    } else if w.ends_with("ment") && w.len() > 6 {
        w = &w[..w.len() - 4];
    } else if w.ends_with("ings") && w.len() > 6 && !is_protected_word(w) {
        w = &w[..w.len() - 4];
    } else if w.ends_with("ing") && w.len() > 5 && !is_protected_word(w) {
        let base = &w[..w.len() - 3];
        let b = base.as_bytes();
        w = if b.len() >= 3 && b[b.len() - 1] == b[b.len() - 2] {
            &base[..base.len() - 1]
        } else {
            base
        };
    } else if w.ends_with("ied") && w.len() > 4 {
        let mut s = String::with_capacity(w.len() - 2);
        s.push_str(&w[..w.len() - 3]);
        s.push('y');
        return s;
    } else if w.ends_with("ies") && w.len() > 4 {
        let mut s = String::with_capacity(w.len() - 2);
        s.push_str(&w[..w.len() - 3]);
        s.push('y');
        return s;
    } else if w.ends_with("ed") && w.len() > 4 {
        let base = &w[..w.len() - 2];
        let b = base.as_bytes();
        w = if b.len() >= 3 && b[b.len() - 1] == b[b.len() - 2] {
            &base[..base.len() - 1]
        } else {
            base
        };
    } else if w.ends_with("es")
        && w.len() > 4
        && (w.ends_with("shes")
            || w.ends_with("ches")
            || w.ends_with("xes")
            || w.ends_with("zes")
            || w.ends_with("ses"))
    {
        w = &w[..w.len() - 2];
    } else if w.ends_with('s')
        && w.len() > 3
        && !w.ends_with("ss")
        && !w.ends_with("us")
        && !w.ends_with("is")
        && !w.ends_with("ous")
    {
        w = &w[..w.len() - 1];
    }

    if w.len() >= 4
        && w.ends_with('e')
        && !w.ends_with("ee")
        && !w.ends_with("ye")
        && !w.ends_with("oe")
    {
        let prev = w.as_bytes()[w.len() - 2];
        if !matches!(prev, b'a' | b'e' | b'i' | b'o' | b'u') {
            w = &w[..w.len() - 1];
        }
    }

    w.to_string()
}

pub fn content_tokens(input: &str, keep_deity: bool) -> Vec<String> {
    let mut out = Vec::new();
    for raw in raw_tokens(input) {
        if raw.len() < 2 || (is_stopword(&raw) && !(keep_deity && is_deity_term(&raw))) {
            continue;
        }
        let st = stem(&raw);
        if st.len() >= 2 && (!is_stopword(&st) || (keep_deity && is_deity_term(&st))) {
            out.push(st);
        }
    }
    out
}

pub fn damerau_distance(a: &str, b: &str, max_d: usize) -> usize {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let n = ab.len();
    let m = bb.len();
    if n.abs_diff(m) > max_d {
        return max_d + 1;
    }
    if ab == bb {
        return 0;
    }
    if m >= 63 || n >= 63 {
        return max_d + 1;
    }

    let mut prev2 = [0u16; 64];
    let mut prev1 = [0u16; 64];
    let mut curr = [0u16; 64];
    for (j, slot) in prev1.iter_mut().enumerate().take(m + 1) {
        *slot = j as u16;
    }

    for i in 1..=n {
        curr[0] = i as u16;
        let mut row_min = i as u16;
        let ai = ab[i - 1];
        let ai_prev = if i > 1 { ab[i - 2] } else { 0 };

        for j in 1..=m {
            let bj = bb[j - 1];
            let cost = u16::from(ai != bj);
            let mut val = prev1[j] + 1;
            let ins = curr[j - 1] + 1;
            let sub = prev1[j - 1] + cost;
            if ins < val {
                val = ins;
            }
            if sub < val {
                val = sub;
            }
            if i > 1 && j > 1 && ai == bb[j - 2] && ai_prev == bj {
                let trans = prev2[j - 2] + cost;
                if trans < val {
                    val = trans;
                }
            }
            curr[j] = val;
            if val < row_min {
                row_min = val;
            }
        }
        if (row_min as usize) > max_d {
            return max_d + 1;
        }
        prev2[..=m].copy_from_slice(&prev1[..=m]);
        prev1[..=m].copy_from_slice(&curr[..=m]);
    }
    prev1[m] as usize
}

fn build_synonym_map(groups: &[Vec<String>]) -> HashMap<String, Vec<String>> {
    let mut map: HashMap<String, Vec<String>> = HashMap::default();
    let mut seen_sets: HashMap<String, HashSet<String>> = HashMap::default();
    for group in groups {
        let mut stemmed: Vec<String> = Vec::new();
        let mut uniq = HashSet::default();
        for w in group {
            let st = stem(&w.to_ascii_lowercase());
            if st.len() >= 2 && !is_stopword(&st) && uniq.insert(st.clone()) {
                stemmed.push(st);
            }
        }
        for w in &stemmed {
            let peers = seen_sets.entry(w.clone()).or_default();
            let list = map.entry(w.clone()).or_default();
            for peer in &stemmed {
                if peer != w && peers.insert(peer.clone()) {
                    list.push(peer.clone());
                }
            }
        }
    }
    map
}

fn default_synonym_groups_owned() -> Vec<Vec<String>> {
    DEFAULT_SYNONYM_GROUPS
        .iter()
        .map(|g| g.iter().map(|s| (*s).to_string()).collect())
        .collect()
}

fn detect_spoken_phrasals(norm_rem: &str) -> Vec<&'static str> {
    let words: Vec<&str> = norm_rem.split(' ').filter(|w| !w.is_empty()).collect();
    let mut out = Vec::new();
    let n = words.len();

    // 1. \blet\s+(?:\w+\s+)?down\b -> disappoint
    let mut has_let_down = false;
    for i in 0..n {
        if words[i] == "let"
            && ((i + 1 < n && words[i + 1] == "down") || (i + 2 < n && words[i + 2] == "down"))
        {
            has_let_down = true;
            break;
        }
    }
    if has_let_down {
        out.push("disappoint");
    }

    // 2. \bgiv(?:e|ing)\s+up\b -> weary
    if words.windows(2).any(|w| matches!(w[0], "give" | "giving") && w[1] == "up") {
        out.push("weary");
    }
    // 3. \bturns?\s+out\b -> good
    if words.windows(2).any(|w| matches!(w[0], "turn" | "turns") && w[1] == "out") {
        out.push("good");
    }
    // 4. \b(?:blew\s+it|mess(?:ed|es)?\s+up)\b -> sin
    if words.windows(2).any(|w| {
        (w[0] == "blew" && w[1] == "it")
            || (matches!(w[0], "mess" | "messed" | "messes") && w[1] == "up")
    }) {
        out.push("sin");
    }
    // 5. \bpay\s+back\b -> avenge
    if words.windows(2).any(|w| w[0] == "pay" && w[1] == "back") {
        out.push("avenge");
    }
    // 6. \bget\s+mad\b -> anger
    if words.windows(2).any(|w| w[0] == "get" && w[1] == "mad") {
        out.push("anger");
    }
    // 7. \bcalms?\s+down\b -> calm
    if words.windows(2).any(|w| matches!(w[0], "calm" | "calms") && w[1] == "down") {
        out.push("calm");
    }

    out
}

fn is_evaluative_question(raw: &str) -> bool {
    let norm = normalize_text(raw);
    if norm.is_empty() {
        return false;
    }
    let has_qmark = raw.contains('?');
    let mut parts = norm.split_whitespace();
    let Some(w0) = parts.next() else { return false };
    let w1 = parts.next().unwrap_or("");
    if matches!(w0, "should" | "can" | "could" | "may" | "must" | "why") {
        return true;
    }
    if matches!(
        (w0, w1),
        ("is", "it" | "there" | "god" | "jesus" | "christ" | "serving" | "praying" | "sin" | "a" | "an" | "the")
            | ("are", "we" | "christians" | "men" | "women" | "all" | "there")
            | ("was", "jesus" | "paul" | "david" | "god" | "it" | "there")
            | ("were", "there" | "the")
            | ("does", "god" | "the" | "jesus" | "scripture" | "praying" | "it")
            | ("do", "christians" | "we" | "you" | "people")
            | ("did", "god" | "jesus" | "any" | "the")
            | ("what", "does" | "did" | "should")
    ) {
        return true;
    }
    has_qmark
        && matches!(
            w0,
            "is" | "are" | "was" | "were" | "do" | "does" | "did" | "will" | "would" | "how" | "what"
        )
}

fn has_incompatible_abstract_suffix(raw: &str, cand: &str) -> bool {
    const SUFFIXES: &[&str] = &[
        "archy", "cracy", "ology", "phobia", "pathy", "graphy", "metry", "ism", "cide",
    ];
    for &suf in SUFFIXES {
        if raw.ends_with(suf) && !cand.ends_with(suf) {
            return true;
        }
    }
    false
}

fn is_who_what_query(raw: &str) -> bool {
    let mut it = raw.trim_start().split_whitespace();
    let Some(first) = it.next() else { return false };
    let Some(second) = it.next() else { return false };
    let has_third = it.next().is_some();
    if !has_third {
        return false;
    }
    let f = first.to_ascii_lowercase();
    let s = second.to_ascii_lowercase();
    matches!(f.as_str(), "who" | "what" | "where") && matches!(s.as_str(), "is" | "was" | "were" | "are")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookHintResult {
    pub book_codes: Option<Vec<&'static str>>,
    pub chapter_hint: Option<u16>,
    pub verse_hint: Option<u16>,
    pub verse_end_hint: Option<u16>,
    pub matched_name: Option<&'static str>,
    pub remainder: String,
    pub character_token: Option<String>,
}

fn normalize_ordinals(norm: &str) -> Vec<String> {
    let toks: Vec<&str> = norm.split(' ').filter(|w| !w.is_empty()).collect();
    let mut out = Vec::with_capacity(toks.len());
    let mut i = 0;
    while i < toks.len() {
        let w = toks[i];
        if i + 1 < toks.len() && toks[i + 1].bytes().all(|b| b.is_ascii_alphabetic()) {
            match w {
                "first" | "1st" => {
                    out.push("1".to_string());
                    out.push(toks[i + 1].to_string());
                    i += 2;
                    continue;
                }
                "second" | "2nd" => {
                    out.push("2".to_string());
                    out.push(toks[i + 1].to_string());
                    i += 2;
                    continue;
                }
                "third" | "3rd" => {
                    out.push("3".to_string());
                    out.push(toks[i + 1].to_string());
                    i += 2;
                    continue;
                }
                _ => {}
            }
        }
        out.push(w.to_string());
        i += 1;
    }
    out
}

fn resolve_book_name(
    raw_candidate: &str,
    use_fuzzy: bool,
    known_vocab: Option<&HashMap<String, u32>>,
) -> Option<(&'static [&'static str], &'static str, bool)> {
    let clean = raw_candidate.trim();
    if let Some(codes) = lookup_book_alias(clean) {
        // Find static name reference
        for &(name, c) in BOOK_ALIASES {
            if name == clean {
                return Some((c, name, true));
            }
        }
        return Some((codes, "", true));
    }
    if !use_fuzzy || clean.contains(' ') || clean.len() < 5 {
        return None;
    }
    if let Some(vocab) = known_vocab {
        if vocab.contains_key(&stem(clean)) {
            return None;
        }
    }
    let max_d = if clean.len() >= 7 { 2 } else { 1 };
    let c0 = clean.as_bytes()[0];
    let mut best: Option<(&'static [&'static str], &'static str, usize)> = None;
    for &(name, codes) in BOOK_ALIASES {
        if name.contains(' ') || name.len() < 5 {
            continue;
        }
        let nb = name.as_bytes();
        if nb[0] != c0 && nb[1] != c0 {
            continue;
        }
        let d = damerau_distance(clean, name, max_d);
        if d <= max_d && best.map_or(true, |b| d < b.2) {
            best = Some((codes, name, d));
        }
    }
    best.map(|(codes, name, _)| (codes, name, false))
}

fn parse_chapter_num(s: &str) -> Option<u16> {
    if s.is_empty() || s.len() > 3 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: u16 = s.parse().ok()?;
    if (1..=150).contains(&n) {
        Some(n)
    } else {
        None
    }
}

fn is_alpha_word(s: &str, min_len: usize, max_len: usize) -> bool {
    s.len() >= min_len && s.len() <= max_len && s.bytes().all(|b| b.is_ascii_alphabetic())
}

fn join_without_range(words: &[String], start: usize, end: usize) -> String {
    let mut out = String::new();
    for (idx, w) in words.iter().enumerate() {
        if idx >= start && idx < end {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    out
}

fn parse_verse_num(s: &str) -> Option<u16> {
    if s.is_empty() || s.len() > 3 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: u16 = s.parse().ok()?;
    if (1..=176).contains(&n) {
        Some(n)
    } else {
        None
    }
}

pub fn extract_book_hint(
    query: &str,
    use_fuzzy: bool,
    known_vocab: Option<&HashMap<String, u32>>,
) -> BookHintResult {
    let norm = normalize_text(query);
    if norm.is_empty() {
        return BookHintResult {
            book_codes: None,
            chapter_hint: None,
            verse_hint: None,
            verse_end_hint: None,
            matched_name: None,
            remainder: String::new(),
            character_token: None,
        };
    }
    let words = normalize_ordinals(&norm);
    let n = words.len();

    // 0. Explicit inline `<book> <ch> <v> [<v_end>]` anywhere in a natural question
    // (e.g. `(Deuteronomy 6:4)`, `meaning of Ephesians 2:8–9`).
    if n >= 3 {
        for i in 0..n {
            let candidates: [(Option<String>, usize); 3] = [
                (
                    if i + 3 < n
                        && words[i] == "song"
                        && words[i + 1] == "of"
                        && matches!(words[i + 2].as_str(), "solomon" | "songs")
                    {
                        Some(format!("song of {}", words[i + 2]))
                    } else {
                        None
                    },
                    i + 3,
                ),
                (
                    if i + 2 < n
                        && matches!(words[i].as_str(), "1" | "2" | "3")
                        && is_alpha_word(&words[i + 1], 2, 18)
                    {
                        Some(format!("{} {}", words[i], words[i + 1]))
                    } else {
                        None
                    },
                    i + 2,
                ),
                (
                    if is_alpha_word(&words[i], 3, 18) {
                        Some(words[i].clone())
                    } else {
                        None
                    },
                    i + 1,
                ),
            ];
            for (cand_opt, after_bk) in candidates {
                let Some(cand) = cand_opt else { continue };
                if after_bk + 1 >= n {
                    continue;
                }
                let Some(ch) = parse_chapter_num(&words[after_bk]) else { continue };
                let Some(v1) = parse_verse_num(&words[after_bk + 1]) else { continue };
                if let Some((codes, matched_name, true)) = resolve_book_name(&cand, false, None) {
                    let mut end_idx = after_bk + 2;
                    let mut v2_opt = None;
                    if end_idx < n {
                        if let Some(v2) = parse_verse_num(&words[end_idx]) {
                            if v2 >= v1 && v2 - v1 <= 30 {
                                v2_opt = Some(v2);
                                end_idx += 1;
                            }
                        }
                    }
                    return BookHintResult {
                        book_codes: Some(codes.to_vec()),
                        chapter_hint: Some(ch),
                        verse_hint: Some(v1),
                        verse_end_hint: v2_opt,
                        matched_name: Some(matched_name),
                        remainder: join_without_range(&words, i, end_idx),
                        character_token: None,
                    };
                }
            }
        }
    }

    // 1. Explicit preposition form: [i think/pretty sure/...] [its/it is] (in|from|book of) <book> [chapter N]
    for i in 0..n {
        let prep_end = if words[i] == "in" || words[i] == "from" {
            i + 1
        } else if words[i] == "book" && i + 1 < n && words[i + 1] == "of" {
            i + 2
        } else {
            continue;
        };
        if prep_end >= n {
            continue;
        }
        // Parse candidate: `([1-3] <word>)` or `<word>`
        let (cand, after_cand) = if matches!(words[prep_end].as_str(), "1" | "2" | "3")
            && prep_end + 1 < n
            && is_alpha_word(&words[prep_end + 1], 2, 18)
        {
            (format!("{} {}", words[prep_end], words[prep_end + 1]), prep_end + 2)
        } else if is_alpha_word(&words[prep_end], 2, 18) {
            (words[prep_end].clone(), prep_end + 1)
        } else {
            continue;
        };
        if let Some((codes, matched_name, _)) = resolve_book_name(&cand, use_fuzzy, known_vocab) {
            // Optional trailing `[chapter] <1..150>`
            let mut end_idx = after_cand;
            let mut ch_hint = None;
            if after_cand < n && words[after_cand] == "chapter" && after_cand + 1 < n {
                if let Some(ch) = parse_chapter_num(&words[after_cand + 1]) {
                    ch_hint = Some(ch);
                    end_idx = after_cand + 2;
                }
            } else if after_cand < n {
                if let Some(ch) = parse_chapter_num(&words[after_cand]) {
                    ch_hint = Some(ch);
                    end_idx = after_cand + 1;
                }
            }
            // Strip optional leading hedge/copula before preposition
            let mut start_idx = i;
            if start_idx >= 1 && words[start_idx - 1] == "its" {
                start_idx -= 1;
            } else if start_idx >= 2 && words[start_idx - 2] == "it" && words[start_idx - 1] == "is" {
                start_idx -= 2;
            }
            if start_idx >= 2
                && ((words[start_idx - 2] == "i" && words[start_idx - 1] == "think")
                    || (words[start_idx - 2] == "pretty" && words[start_idx - 1] == "sure"))
            {
                start_idx -= 2;
            } else if start_idx >= 1
                && matches!(words[start_idx - 1].as_str(), "probably" | "maybe" | "somewhere")
            {
                start_idx -= 1;
            }
            return BookHintResult {
                book_codes: Some(codes.to_vec()),
                chapter_hint: ch_hint,
                verse_hint: None,
                verse_end_hint: None,
                matched_name: Some(matched_name),
                remainder: join_without_range(&words, start_idx, end_idx),
                character_token: None,
            };
        }
    }

    // 2. Inline "<book> chapter|chap|ch <N>" anywhere in natural questions
    for i in 0..n {
        if !matches!(words[i].as_str(), "chapter" | "chap" | "ch") || i + 1 >= n {
            continue;
        }
        let Some(ch) = parse_chapter_num(&words[i + 1]) else {
            continue;
        };
        // Try "song of solomon" / "song of songs"
        if i >= 3
            && words[i - 3] == "song"
            && words[i - 2] == "of"
            && matches!(words[i - 1].as_str(), "solomon" | "songs")
        {
            let cand = format!("song of {}", words[i - 1]);
            if let Some((codes, matched_name, _)) = resolve_book_name(&cand, use_fuzzy, known_vocab) {
                return BookHintResult {
                    book_codes: Some(codes.to_vec()),
                    chapter_hint: Some(ch),
                    verse_hint: None,
                    verse_end_hint: None,
                    matched_name: Some(matched_name),
                    remainder: join_without_range(&words, i - 3, i + 2),
                    character_token: None,
                };
            }
        }
        // Try "[1-3] <word>"
        if i >= 2
            && matches!(words[i - 2].as_str(), "1" | "2" | "3")
            && is_alpha_word(&words[i - 1], 2, 18)
        {
            let cand = format!("{} {}", words[i - 2], words[i - 1]);
            if let Some((codes, matched_name, _)) = resolve_book_name(&cand, use_fuzzy, known_vocab) {
                return BookHintResult {
                    book_codes: Some(codes.to_vec()),
                    chapter_hint: Some(ch),
                    verse_hint: None,
                    verse_end_hint: None,
                    matched_name: Some(matched_name),
                    remainder: join_without_range(&words, i - 2, i + 2),
                    character_token: None,
                };
            }
        }
        // Try single "<word>"
        if i >= 1 && is_alpha_word(&words[i - 1], 2, 18) {
            if let Some((codes, matched_name, _)) = resolve_book_name(&words[i - 1], use_fuzzy, known_vocab) {
                return BookHintResult {
                    book_codes: Some(codes.to_vec()),
                    chapter_hint: Some(ch),
                    verse_hint: None,
                    verse_end_hint: None,
                    matched_name: Some(matched_name),
                    remainder: join_without_range(&words, i - 1, i + 2),
                    character_token: None,
                };
            }
        }
    }

    // 3. Leading numbered book: `1 corinthians [13] ...` or `1cor [13] ...`
    if n >= 2 && matches!(words[0].as_str(), "1" | "2" | "3") && is_alpha_word(&words[1], 2, 18) {
        let cand = format!("{} {}", words[0], words[1]);
        if let Some((codes, matched_name, _)) = resolve_book_name(&cand, use_fuzzy, known_vocab) {
            let mut end_idx = 2;
            let ch_hint = if n >= 3 {
                parse_chapter_num(&words[2]).inspect(|_| end_idx = 3)
            } else {
                None
            };
            return BookHintResult {
                book_codes: Some(codes.to_vec()),
                chapter_hint: ch_hint,
                verse_hint: None,
                verse_end_hint: None,
                matched_name: Some(matched_name),
                remainder: join_without_range(&words, 0, end_idx),
                character_token: None,
            };
        }
    }
    if n >= 1 {
        let w0 = &words[0];
        let b0 = w0.as_bytes();
        if b0.len() >= 3
            && b0.len() <= 15
            && matches!(b0[0], b'1'..=b'3')
            && b0[1..].iter().all(|b| b.is_ascii_alphabetic())
        {
            if let Some((codes, matched_name, _)) = resolve_book_name(w0, use_fuzzy, known_vocab) {
                let mut end_idx = 1;
                let ch_hint = if n >= 2 {
                    parse_chapter_num(&words[1]).inspect(|_| end_idx = 2)
                } else {
                    None
                };
                return BookHintResult {
                    book_codes: Some(codes.to_vec()),
                    chapter_hint: ch_hint,
                    verse_hint: None,
                    verse_end_hint: None,
                    matched_name: Some(matched_name),
                    remainder: join_without_range(&words, 0, end_idx),
                    character_token: None,
                };
            }
        }
    }

    // 4. Leading single-word book with anti-hijack guard
    if n >= 1 && is_alpha_word(&words[0], 2, 18) {
        let first_word = &words[0];
        if let Some((codes, matched_name, exact)) = resolve_book_name(first_word, use_fuzzy, known_vocab) {
            let mut end_idx = 1;
            let ch_hint = if n >= 2 {
                parse_chapter_num(&words[1]).inspect(|_| end_idx = 2)
            } else {
                None
            };
            let rest_empty = end_idx >= n;
            let next_word = if end_idx < n { words[end_idx].as_str() } else { "" };
            let blocked = !rest_empty
                && ch_hint.is_none()
                && (is_common_english_book(matched_name)
                    || (is_ambiguous_lead_book(matched_name) && is_noun_or_subject_follower(next_word)));
            if !blocked && (!rest_empty || exact) {
                let keep_char = is_character_keep_word(matched_name) && !rest_empty && ch_hint.is_none();
                return BookHintResult {
                    book_codes: Some(codes.to_vec()),
                    chapter_hint: ch_hint,
                    verse_hint: None,
                    verse_end_hint: None,
                    matched_name: Some(matched_name),
                    remainder: join_without_range(&words, 0, end_idx),
                    character_token: if keep_char { Some(stem(matched_name)) } else { None },
                };
            }
        }
    }

    // 5. Trailing or mid-query unambiguous book name (when >= 3 words)
    if n >= 3 {
        let last_two = format!("{} {}", words[n - 2], words[n - 1]);
        if is_unambiguous_trailing_book(&last_two) {
            if let Some((codes, matched_name, _)) = resolve_book_name(&last_two, false, None) {
                return BookHintResult {
                    book_codes: Some(codes.to_vec()),
                    chapter_hint: None,
                    verse_hint: None,
                    verse_end_hint: None,
                    matched_name: Some(matched_name),
                    remainder: join_without_range(&words, n - 2, n),
                    character_token: None,
                };
            }
        }
        let last_one = &words[n - 1];
        if is_unambiguous_trailing_book(last_one) {
            if let Some((codes, matched_name, _)) = resolve_book_name(last_one, false, None) {
                return BookHintResult {
                    book_codes: Some(codes.to_vec()),
                    chapter_hint: None,
                    verse_hint: None,
                    verse_end_hint: None,
                    matched_name: Some(matched_name),
                    remainder: join_without_range(&words, n - 1, n),
                    character_token: None,
                };
            }
        }
        let mid_end = (n - 1).min(4);
        for i in 1..mid_end {
            let w = &words[i];
            if w.len() >= 5 && is_unambiguous_trailing_book(w) {
                if let Some((codes, matched_name, _)) = resolve_book_name(w, false, None) {
                    return BookHintResult {
                        book_codes: Some(codes.to_vec()),
                        chapter_hint: None,
                        verse_hint: None,
                        verse_end_hint: None,
                        matched_name: Some(matched_name),
                        remainder: join_without_range(&words, i, i + 1),
                        character_token: None,
                    };
                }
            }
        }
    }

    BookHintResult {
        book_codes: None,
        chapter_hint: None,
        verse_hint: None,
        verse_end_hint: None,
        matched_name: None,
        remainder: words.join(" "),
        character_token: None,
    }
}

// ---------------------------------------------------------------------------
// Direct Streaming JSON Parser & Base64 Decoder for SearchPackV3 (Zero DOM)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct SearchPack {
    pub v: u8,
    pub n: usize,
    pub pop: Vec<u8>,
    pub prom: Option<Vec<u8>>,
    pub cg: Option<Vec<u8>>,
    pub syn: Option<Vec<Vec<String>>>,
    pub gold: Vec<(u16, String)>,
    pub topics: Vec<(String, Vec<u16>, u8)>,
    pub core: Vec<(u16, String, String)>,
    pub sp: Vec<(String, Vec<u16>)>,
    pub bi: Vec<(String, Vec<u16>)>,
    pub xr: Vec<(u16, Vec<u16>)>,
}

/// Flat-arena internal representation of `SearchPackV3` (backported from Blood `ground` canary):
/// eliminates ~58,674 per-entry `Vec<u16>` and ~100,000 per-entry `String` heap allocations during
/// streaming JSON parse and lazy index build, and is dropped immediately once indexed.
pub(crate) struct FlatSearchPack {
    pub(crate) v: u8,
    pub(crate) n: usize,
    pop: Vec<u8>,
    prom: Option<Vec<u8>>,
    cg: Option<Vec<u8>>,
    syn: Option<Vec<Vec<String>>>,
    str_pool: String,
    u16_pool: Vec<u16>,
    gold: Vec<(u16, u32, u32)>,
    topics: Vec<(u32, u32, u32, u32, u8)>,
    core: Vec<(u16, u32, u32, u32, u32)>,
    sp: Vec<(u32, u32, u32, u32)>,
    bi: Vec<(u32, u32, u32, u32)>,
    xr: Vec<(u16, u32, u32)>,
}

impl FlatSearchPack {
    #[inline]
    fn str_at(&self, off: u32, len: u32) -> &str {
        let s = off as usize;
        &self.str_pool[s..s + len as usize]
    }
    #[inline]
    fn u16_at(&self, off: u32, len: u32) -> &[u16] {
        let s = off as usize;
        &self.u16_pool[s..s + len as usize]
    }
    fn from_public(p: &SearchPack) -> Self {
        let mut str_pool = String::with_capacity(1_024 * 1024);
        let mut u16_pool = Vec::with_capacity(256 * 1024);
        let mut push_str = |s: &str| -> (u32, u32) {
            let off = str_pool.len() as u32;
            str_pool.push_str(s);
            (off, s.len() as u32)
        };
        let mut push_u16s = |xs: &[u16]| -> (u32, u32) {
            let off = u16_pool.len() as u32;
            u16_pool.extend_from_slice(xs);
            (off, xs.len() as u32)
        };
        let mut gold = Vec::with_capacity(p.gold.len());
        for (idx, s) in &p.gold {
            let (so, sl) = push_str(s);
            gold.push((*idx, so, sl));
        }
        let mut topics = Vec::with_capacity(p.topics.len());
        for (lbl, flat, kind) in &p.topics {
            let (lo, ll) = push_str(lbl);
            let (fo, fl) = push_u16s(flat);
            topics.push((lo, ll, fo, fl, *kind));
        }
        let mut core = Vec::with_capacity(p.core.len());
        for (idx, ts, qs) in &p.core {
            let (to, tl) = push_str(ts);
            let (qo, ql) = push_str(qs);
            core.push((*idx, to, tl, qo, ql));
        }
        let mut sp = Vec::with_capacity(p.sp.len());
        for (term, flat) in &p.sp {
            let (to, tl) = push_str(term);
            let (fo, fl) = push_u16s(flat);
            sp.push((to, tl, fo, fl));
        }
        let mut bi = Vec::with_capacity(p.bi.len());
        for (pair, flat) in &p.bi {
            let (po, pl) = push_str(pair);
            let (fo, fl) = push_u16s(flat);
            bi.push((po, pl, fo, fl));
        }
        let mut xr = Vec::with_capacity(p.xr.len());
        for (src, flat) in &p.xr {
            let (fo, fl) = push_u16s(flat);
            xr.push((*src, fo, fl));
        }
        Self {
            v: p.v,
            n: p.n,
            pop: p.pop.clone(),
            prom: p.prom.clone(),
            cg: p.cg.clone(),
            syn: p.syn.clone(),
            str_pool,
            u16_pool,
            gold,
            topics,
            core,
            sp,
            bi,
            xr,
        }
    }
}

fn decode_base64(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity((bytes.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for &b in bytes {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => continue,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    out
}

struct PackCursor<'a> {
    src: &'a str,
    b: &'a [u8],
    pos: usize,
}

impl<'a> PackCursor<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, b: src.as_bytes(), pos: 0 }
    }
    #[inline]
    fn skip_ws(&mut self) {
        while self.pos < self.b.len() && self.b[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }
    #[inline]
    fn peek(&self) -> Option<u8> {
        self.b.get(self.pos).copied()
    }
    fn expect(&mut self, byte: u8) -> Result<(), String> {
        self.skip_ws();
        if self.peek() == Some(byte) {
            self.pos += 1;
            Ok(())
        } else {
            Err(format!("Expected '{}' at {}", byte as char, self.pos))
        }
    }
    fn parse_usize(&mut self) -> Result<usize, String> {
        self.skip_ws();
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        let mut val: usize = 0;
        let mut digits = 0;
        while self.pos < self.b.len() && self.b[self.pos].is_ascii_digit() {
            val = val.saturating_mul(10).saturating_add((self.b[self.pos] - b'0') as usize);
            self.pos += 1;
            digits += 1;
        }
        // Skip optional fractional/exponent part cleanly if present
        if self.pos < self.b.len() && matches!(self.b[self.pos], b'.' | b'e' | b'E') {
            while self.pos < self.b.len()
                && matches!(self.b[self.pos], b'.' | b'e' | b'E' | b'+' | b'-' | b'0'..=b'9')
            {
                self.pos += 1;
            }
            let f: f64 = self.src[start..self.pos].parse().unwrap_or(0.0);
            return Ok(if f > 0.0 { f as usize } else { 0 });
        }
        if digits == 0 {
            return Err(format!("Expected integer at {}", self.pos));
        }
        Ok(val)
    }
    fn parse_string(&mut self) -> Result<String, String> {
        self.skip_ws();
        if self.peek() != Some(b'"') {
            return Err(format!("Expected string at {}", self.pos));
        }
        self.pos += 1;
        let start = self.pos;
        let mut has_esc = false;
        let mut out = String::new();
        let mut chunk_start = start;
        while self.pos < self.b.len() {
            match self.b[self.pos] {
                b'"' => {
                    let res = if !has_esc {
                        self.src[chunk_start..self.pos].to_string()
                    } else {
                        if self.pos > chunk_start {
                            out.push_str(&self.src[chunk_start..self.pos]);
                        }
                        out
                    };
                    self.pos += 1;
                    return Ok(res);
                }
                b'\\' => {
                    has_esc = true;
                    if self.pos > chunk_start {
                        out.push_str(&self.src[chunk_start..self.pos]);
                    }
                    self.pos += 1;
                    if self.pos >= self.b.len() {
                        return Err("Unterminated escape".into());
                    }
                    match self.b[self.pos] {
                        b'"' => { out.push('"'); self.pos += 1; }
                        b'\\' => { out.push('\\'); self.pos += 1; }
                        b'/' => { out.push('/'); self.pos += 1; }
                        b'n' => { out.push('\n'); self.pos += 1; }
                        b'r' => { out.push('\r'); self.pos += 1; }
                        b't' => { out.push('\t'); self.pos += 1; }
                        b'u' => {
                            self.pos += 1;
                            if self.pos + 4 <= self.b.len() {
                                if let Ok(code) = u32::from_str_radix(&self.src[self.pos..self.pos + 4], 16) {
                                    if let Some(ch) = char::from_u32(code) {
                                        out.push(ch);
                                    }
                                }
                                self.pos += 4;
                            }
                        }
                        _ => {
                            let ch = self.src[self.pos..].chars().next().unwrap();
                            out.push(ch);
                            self.pos += ch.len_utf8();
                        }
                    }
                    chunk_start = self.pos;
                }
                _ => self.pos += 1,
            }
        }
        Err("Unterminated string".into())
    }
    fn parse_string_into(&mut self, pool: &mut String) -> Result<(u32, u32), String> {
        self.skip_ws();
        if self.peek() != Some(b'"') {
            return Err(format!("Expected string at {}", self.pos));
        }
        self.pos += 1;
        let off = pool.len() as u32;
        let mut chunk_start = self.pos;
        while self.pos < self.b.len() {
            match self.b[self.pos] {
                b'"' => {
                    if self.pos > chunk_start {
                        pool.push_str(&self.src[chunk_start..self.pos]);
                    }
                    self.pos += 1;
                    return Ok((off, pool.len() as u32 - off));
                }
                b'\\' => {
                    if self.pos > chunk_start {
                        pool.push_str(&self.src[chunk_start..self.pos]);
                    }
                    self.pos += 1;
                    if self.pos >= self.b.len() {
                        return Err("Unterminated escape".into());
                    }
                    match self.b[self.pos] {
                        b'"' => { pool.push('"'); self.pos += 1; }
                        b'\\' => { pool.push('\\'); self.pos += 1; }
                        b'/' => { pool.push('/'); self.pos += 1; }
                        b'n' => { pool.push('\n'); self.pos += 1; }
                        b'r' => { pool.push('\r'); self.pos += 1; }
                        b't' => { pool.push('\t'); self.pos += 1; }
                        b'u' => {
                            self.pos += 1;
                            if self.pos + 4 <= self.b.len() {
                                if let Ok(code) = u32::from_str_radix(&self.src[self.pos..self.pos + 4], 16) {
                                    if let Some(ch) = char::from_u32(code) {
                                        pool.push(ch);
                                    }
                                }
                                self.pos += 4;
                            }
                        }
                        _ => {
                            let ch = self.src[self.pos..].chars().next().unwrap();
                            pool.push(ch);
                            self.pos += ch.len_utf8();
                        }
                    }
                    chunk_start = self.pos;
                }
                _ => self.pos += 1,
            }
        }
        Err("Unterminated string".into())
    }
    fn parse_u16_array_into(&mut self, pool: &mut Vec<u16>) -> Result<(u32, u32), String> {
        self.expect(b'[')?;
        let off = pool.len() as u32;
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok((off, 0));
        }
        loop {
            let v = self.parse_usize()?;
            pool.push(v.min(u16::MAX as usize) as u16);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok((off, pool.len() as u32 - off));
                }
                _ => return Err(format!("Expected ',' or ']' at {}", self.pos)),
            }
        }
    }
    fn parse_u16_array(&mut self) -> Result<Vec<u16>, String> {
        self.expect(b'[')?;
        let mut out = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(out);
        }
        loop {
            let v = self.parse_usize()?;
            out.push(v.min(u16::MAX as usize) as u16);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => { self.pos += 1; return Ok(out); }
                _ => return Err(format!("Expected ',' or ']' at {}", self.pos)),
            }
        }
    }
    fn skip_val(&mut self) -> Result<(), String> {
        self.skip_ws();
        match self.peek() {
            Some(b'"') => { let _ = self.parse_string()?; Ok(()) }
            Some(b'[') => {
                self.pos += 1;
                self.skip_ws();
                if self.peek() == Some(b']') { self.pos += 1; return Ok(()); }
                loop {
                    self.skip_val()?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b']') => { self.pos += 1; return Ok(()); }
                        _ => return Err(format!("Invalid array at {}", self.pos)),
                    }
                }
            }
            Some(b'{') => {
                self.pos += 1;
                self.skip_ws();
                if self.peek() == Some(b'}') { self.pos += 1; return Ok(()); }
                loop {
                    let _ = self.parse_string()?;
                    self.expect(b':')?;
                    self.skip_val()?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b'}') => { self.pos += 1; return Ok(()); }
                        _ => return Err(format!("Invalid object at {}", self.pos)),
                    }
                }
            }
            Some(b't') => { self.pos += 4; Ok(()) }
            Some(b'f') => { self.pos += 5; Ok(()) }
            Some(b'n') => { self.pos += 4; Ok(()) }
            Some(b'-') | Some(b'0'..=b'9') => { let _ = self.parse_usize()?; Ok(()) }
            _ => Err(format!("Unexpected token at {}", self.pos)),
        }
    }
}

pub fn parse_search_pack_json(raw: &str) -> Result<SearchPack, String> {
    let mut cur = PackCursor::new(raw);
    cur.expect(b'{')?;
    let mut v: u8 = 0;
    let mut n: usize = 0;
    let mut pop: Vec<u8> = Vec::new();
    let mut prom: Option<Vec<u8>> = None;
    let mut cg: Option<Vec<u8>> = None;
    let mut syn: Option<Vec<Vec<String>>> = None;
    let mut gold: Vec<(u16, String)> = Vec::new();
    let mut topics: Vec<(String, Vec<u16>, u8)> = Vec::new();
    let mut core: Vec<(u16, String, String)> = Vec::new();
    let mut sp: Vec<(String, Vec<u16>)> = Vec::new();
    let mut bi: Vec<(String, Vec<u16>)> = Vec::new();
    let mut xr: Vec<(u16, Vec<u16>)> = Vec::new();

    cur.skip_ws();
    if cur.peek() != Some(b'}') {
        loop {
            let key = cur.parse_string()?;
            cur.expect(b':')?;
            cur.skip_ws();
            match key.as_str() {
                "v" => v = cur.parse_usize()? as u8,
                "n" => n = cur.parse_usize()?,
                "pop" => {
                    let s = cur.parse_string()?;
                    pop = decode_base64(&s);
                }
                "prom" => {
                    if cur.peek() == Some(b'"') {
                        let s = cur.parse_string()?;
                        if !s.is_empty() {
                            prom = Some(decode_base64(&s));
                        }
                    } else {
                        cur.skip_val()?;
                    }
                }
                "cg" => {
                    if cur.peek() == Some(b'"') {
                        let s = cur.parse_string()?;
                        if !s.is_empty() {
                            cg = Some(decode_base64(&s));
                        }
                    } else {
                        cur.skip_val()?;
                    }
                }
                "syn" => {
                    if cur.peek() == Some(b'[') {
                        cur.pos += 1;
                        let mut groups = Vec::new();
                        cur.skip_ws();
                        if cur.peek() != Some(b']') {
                            loop {
                                cur.expect(b'[')?;
                                let mut g = Vec::new();
                                cur.skip_ws();
                                if cur.peek() != Some(b']') {
                                    loop {
                                        g.push(cur.parse_string()?);
                                        cur.skip_ws();
                                        match cur.peek() {
                                            Some(b',') => cur.pos += 1,
                                            Some(b']') => { cur.pos += 1; break; }
                                            _ => return Err("Invalid syn group".into()),
                                        }
                                    }
                                } else {
                                    cur.pos += 1;
                                }
                                groups.push(g);
                                cur.skip_ws();
                                match cur.peek() {
                                    Some(b',') => cur.pos += 1,
                                    Some(b']') => { cur.pos += 1; break; }
                                    _ => return Err("Invalid syn array".into()),
                                }
                            }
                        } else {
                            cur.pos += 1;
                        }
                        syn = Some(groups);
                    } else {
                        cur.skip_val()?;
                    }
                }
                "gold" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let idx = cur.parse_usize()? as u16;
                            cur.expect(b',')?;
                            let terms = cur.parse_string()?;
                            cur.expect(b']')?;
                            gold.push((idx, terms));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid gold array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "topics" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let label = cur.parse_string()?;
                            cur.expect(b',')?;
                            let flat = cur.parse_u16_array()?;
                            cur.skip_ws();
                            let kind = if cur.peek() == Some(b',') {
                                cur.pos += 1;
                                cur.parse_usize()? as u8
                            } else {
                                0
                            };
                            cur.expect(b']')?;
                            topics.push((label, flat, kind));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid topics array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "core" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let idx = cur.parse_usize()? as u16;
                            cur.expect(b',')?;
                            let t_str = cur.parse_string()?;
                            cur.expect(b',')?;
                            let q_str = cur.parse_string()?;
                            cur.expect(b']')?;
                            core.push((idx, t_str, q_str));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid core array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "sp" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let term = cur.parse_string()?;
                            cur.expect(b',')?;
                            let flat = cur.parse_u16_array()?;
                            cur.expect(b']')?;
                            sp.push((term, flat));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid sp array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "bi" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let pair = cur.parse_string()?;
                            cur.expect(b',')?;
                            let flat = cur.parse_u16_array()?;
                            cur.expect(b']')?;
                            bi.push((pair, flat));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid bi array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "xr" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let src_idx = cur.parse_usize()? as u16;
                            cur.expect(b',')?;
                            let flat = cur.parse_u16_array()?;
                            cur.expect(b']')?;
                            xr.push((src_idx, flat));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid xr array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                _ => cur.skip_val()?,
            }
            cur.skip_ws();
            match cur.peek() {
                Some(b',') => cur.pos += 1,
                Some(b'}') => break,
                _ => return Err(format!("Expected ',' or '}}' at {}", cur.pos)),
            }
        }
    }
    if !matches!(v, 1 | 2 | 3) || n == 0 || pop.is_empty() {
        return Err(format!("Invalid search pack header (v={v}, n={n})"));
    }
    Ok(SearchPack { v, n, pop, prom, cg, syn, gold, topics, core, sp, bi, xr })
}

/// Zero-DOM streaming parser into a compact flat-arena `FlatSearchPack` (2 pools total vs ~160k heap allocs).
pub(crate) fn parse_flat_search_pack_json(raw: &str) -> Result<FlatSearchPack, String> {
    let mut cur = PackCursor::new(raw);
    cur.expect(b'{')?;
    let mut v: u8 = 0;
    let mut n: usize = 0;
    let mut pop: Vec<u8> = Vec::new();
    let mut prom: Option<Vec<u8>> = None;
    let mut cg: Option<Vec<u8>> = None;
    let mut syn: Option<Vec<Vec<String>>> = None;
    let mut str_pool = String::with_capacity((raw.len() / 3).max(256));
    let mut u16_pool: Vec<u16> = Vec::with_capacity((raw.len() / 11).max(256));
    let mut gold: Vec<(u16, u32, u32)> = Vec::new();
    let mut topics: Vec<(u32, u32, u32, u32, u8)> = Vec::new();
    let mut core: Vec<(u16, u32, u32, u32, u32)> = Vec::new();
    let mut sp: Vec<(u32, u32, u32, u32)> = Vec::new();
    let mut bi: Vec<(u32, u32, u32, u32)> = Vec::new();
    let mut xr: Vec<(u16, u32, u32)> = Vec::new();

    cur.skip_ws();
    if cur.peek() != Some(b'}') {
        loop {
            let key = cur.parse_string()?;
            cur.expect(b':')?;
            cur.skip_ws();
            match key.as_str() {
                "v" => v = cur.parse_usize()? as u8,
                "n" => n = cur.parse_usize()?,
                "pop" => {
                    let s = cur.parse_string()?;
                    pop = decode_base64(&s);
                }
                "prom" => {
                    if cur.peek() == Some(b'"') {
                        let s = cur.parse_string()?;
                        if !s.is_empty() {
                            prom = Some(decode_base64(&s));
                        }
                    } else {
                        cur.skip_val()?;
                    }
                }
                "cg" => {
                    if cur.peek() == Some(b'"') {
                        let s = cur.parse_string()?;
                        if !s.is_empty() {
                            cg = Some(decode_base64(&s));
                        }
                    } else {
                        cur.skip_val()?;
                    }
                }
                "syn" => {
                    if cur.peek() == Some(b'[') {
                        cur.pos += 1;
                        let mut groups = Vec::new();
                        cur.skip_ws();
                        if cur.peek() != Some(b']') {
                            loop {
                                cur.expect(b'[')?;
                                let mut g = Vec::new();
                                cur.skip_ws();
                                if cur.peek() != Some(b']') {
                                    loop {
                                        g.push(cur.parse_string()?);
                                        cur.skip_ws();
                                        match cur.peek() {
                                            Some(b',') => cur.pos += 1,
                                            Some(b']') => { cur.pos += 1; break; }
                                            _ => return Err("Invalid syn group".into()),
                                        }
                                    }
                                } else {
                                    cur.pos += 1;
                                }
                                groups.push(g);
                                cur.skip_ws();
                                match cur.peek() {
                                    Some(b',') => cur.pos += 1,
                                    Some(b']') => { cur.pos += 1; break; }
                                    _ => return Err("Invalid syn array".into()),
                                }
                            }
                        } else {
                            cur.pos += 1;
                        }
                        syn = Some(groups);
                    } else {
                        cur.skip_val()?;
                    }
                }
                "gold" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let idx = cur.parse_usize()? as u16;
                            cur.expect(b',')?;
                            let (to, tl) = cur.parse_string_into(&mut str_pool)?;
                            cur.expect(b']')?;
                            gold.push((idx, to, tl));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid gold array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "topics" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let (lo, ll) = cur.parse_string_into(&mut str_pool)?;
                            cur.expect(b',')?;
                            let (fo, fl) = cur.parse_u16_array_into(&mut u16_pool)?;
                            cur.skip_ws();
                            let kind = if cur.peek() == Some(b',') {
                                cur.pos += 1;
                                cur.parse_usize()? as u8
                            } else {
                                0
                            };
                            cur.expect(b']')?;
                            topics.push((lo, ll, fo, fl, kind));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid topics array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "core" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let idx = cur.parse_usize()? as u16;
                            cur.expect(b',')?;
                            let (to, tl) = cur.parse_string_into(&mut str_pool)?;
                            cur.expect(b',')?;
                            let (qo, ql) = cur.parse_string_into(&mut str_pool)?;
                            cur.expect(b']')?;
                            core.push((idx, to, tl, qo, ql));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid core array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "sp" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let (to, tl) = cur.parse_string_into(&mut str_pool)?;
                            cur.expect(b',')?;
                            let (fo, fl) = cur.parse_u16_array_into(&mut u16_pool)?;
                            cur.expect(b']')?;
                            sp.push((to, tl, fo, fl));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid sp array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "bi" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let (po, pl) = cur.parse_string_into(&mut str_pool)?;
                            cur.expect(b',')?;
                            let (fo, fl) = cur.parse_u16_array_into(&mut u16_pool)?;
                            cur.expect(b']')?;
                            bi.push((po, pl, fo, fl));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid bi array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                "xr" => {
                    cur.expect(b'[')?;
                    cur.skip_ws();
                    if cur.peek() != Some(b']') {
                        loop {
                            cur.expect(b'[')?;
                            let src_idx = cur.parse_usize()? as u16;
                            cur.expect(b',')?;
                            let (fo, fl) = cur.parse_u16_array_into(&mut u16_pool)?;
                            cur.expect(b']')?;
                            xr.push((src_idx, fo, fl));
                            cur.skip_ws();
                            match cur.peek() {
                                Some(b',') => cur.pos += 1,
                                Some(b']') => { cur.pos += 1; break; }
                                _ => return Err("Invalid xr array".into()),
                            }
                        }
                    } else {
                        cur.pos += 1;
                    }
                }
                _ => cur.skip_val()?,
            }
            cur.skip_ws();
            match cur.peek() {
                Some(b',') => cur.pos += 1,
                Some(b'}') => break,
                _ => return Err(format!("Expected ',' or '}}' at {}", cur.pos)),
            }
        }
    }
    if !matches!(v, 1 | 2 | 3) || n == 0 || pop.is_empty() {
        return Err(format!("Invalid search pack header (v={v}, n={n})"));
    }
    Ok(FlatSearchPack { v, n, pop, prom, cg, syn, str_pool, u16_pool, gold, topics, core, sp, bi, xr })
}

// ---------------------------------------------------------------------------
// WAND-Unified Index (Flat Arenas) & Reusable Scratch Buffers
// ---------------------------------------------------------------------------

#[inline]
fn encode_cr_idx(cr: f32) -> u8 {
    if cr <= 0.58 {
        0 // 0.45
    } else if cr <= 0.75 {
        1 // 0.72
    } else if cr <= 0.80 {
        2 // 0.78
    } else if cr <= 0.835 {
        3 // 0.82
    } else if cr <= 0.865 {
        4 // 0.85
    } else if cr <= 0.89 {
        5 // 0.88
    } else if cr <= 0.925 {
        6 // 0.90
    } else if cr <= 0.975 {
        7 // 0.95
    } else {
        8 // 1.0
    }
}

/// 8-byte compact posting entry (down from 12 B via exact 9-entry `CR_LUT`) packed into
/// one contiguous `postings_pool` with zero per-term heap `Vec` allocations.
#[derive(Clone, Copy)]
struct PostingEntry {
    sc: f32,
    id: u16,
    sc2: u8,
    cr_idx: u8,
}

#[derive(Clone, Copy)]
struct UnifiedPostings {
    pool_off: u32,
    pool_len: u32,
    raw_df: u32,
    bsb_df: u32,
    dense_idx: i32,
    sc_scale: f32,
}

/// 16-byte compact label record (zero `Vec<String>` / per-label `Vec` heap allocs).
#[derive(Clone, Copy)]
struct LabelRecord {
    pool_off: u32,
    pool_len: u16,
    token_count: u16,
    boost_scale: f32,
    is_entity: bool,
}

struct RawVocabEntry {
    raw: String,
    st: String,
    freq: u32,
}

struct QuerySlot<'a> {
    label: String,
    df: usize,
    slot_idf: f64,
    cov_weight: f64,
    primary: Vec<(String, f64)>,
    syns: Option<&'a [String]>,
    weight: f64,
}

/// 20-byte compact doc metadata (zero per-doc `String` allocations; slices flat pools).
#[derive(Clone, Copy)]
struct SearchDoc {
    idx: u16,
    book_idx: u8, // 0..84 into crate::refs::BOOKS, 255 if unknown
    pop_byte: u8,
    prom: u8,
    chapter: u16,
    verse: u16,
    nt_off: u32,
    nq_off: u32,
    nt_len: u16,
    nq_len: u16,
}

#[derive(Debug, Clone)]
pub struct ScriptureSearchHit {
    pub idx: usize,
    pub canonical_ref: String,
    pub book: String,
    pub chapter: u16,
    pub verse: u16,
    pub text: String,
    pub score: f64,
    pub pop: u8,
}

#[derive(Debug, Clone)]
pub struct ScriptureSearchResponse {
    pub pack_loaded: bool,
    pub bare_book: bool,
    pub book_hint: Option<Vec<String>>,
    pub chapter_hint: Option<u16>,
    pub snapped: Vec<String>,
    /// Zero-ML Query Performance Prediction (QPP-NQC peakiness + coverage + phrase + canon-vocab)
    /// confidence score for cross-query abstention gating (higher = more likely genuine Scripture match).
    pub confidence: f64,
    pub results: Vec<ScriptureSearchHit>,
}

impl ScriptureSearchResponse {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.results.len() * 140 + 112);
        out.push_str("{\"ok\":true,\"packLoaded\":");
        out.push_str(if self.pack_loaded { "true" } else { "false" });
        out.push_str(",\"bareBook\":");
        out.push_str(if self.bare_book { "true" } else { "false" });
        out.push_str(",\"bookHint\":");
        match &self.book_hint {
            Some(list) => push_json_str_array(&mut out, list),
            None => out.push_str("null"),
        }
        out.push_str(",\"chapterHint\":");
        match self.chapter_hint {
            Some(ch) => push_json_usize(&mut out, ch as usize),
            None => out.push_str("null"),
        }
        out.push_str(",\"snapped\":");
        push_json_str_array(&mut out, &self.snapped);
        out.push_str(",\"confidence\":");
        let conf_safe = if self.confidence.is_finite() && self.confidence >= 0.0 {
            self.confidence
        } else {
            0.0
        };
        let conf_scaled = (conf_safe * 1000.0).round() / 1000.0;
        out.push_str(&format!("{conf_scaled:.3}"));
        out.push_str(",\"results\":[");
        for (i, r) in self.results.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"idx\":");
            push_json_usize(&mut out, r.idx);
            out.push_str(",\"ref\":");
            push_json_escaped(&mut out, &r.canonical_ref);
            out.push_str(",\"book\":");
            push_json_escaped(&mut out, &r.book);
            out.push_str(",\"chapter\":");
            push_json_usize(&mut out, r.chapter as usize);
            out.push_str(",\"verse\":");
            push_json_usize(&mut out, r.verse as usize);
            out.push_str(",\"text\":");
            push_json_escaped(&mut out, &r.text);
            out.push_str(",\"score\":");
            let score_scaled = (r.score * 1000.0).round() / 1000.0;
            out.push_str(&format!("{score_scaled:.3}"));
            out.push_str(",\"pop\":");
            push_json_usize(&mut out, r.pop as usize);
            out.push('}');
        }
        out.push_str("]}");
        out
    }
}

pub struct SearchScratch {
    doc_score: Vec<f32>,
    doc_cov: Vec<f32>,
    doc_direct_label: Vec<f32>,
    doc_slot_mask: Vec<u32>,
    doc_mark: Vec<u32>,
    touched: Vec<u16>,
    doc_gen: u32,

    slot_best: Vec<f32>,
    slot_second: Vec<f32>,
    slot_credit: Vec<f32>,
    slot_mark: Vec<u32>,
    slot_touched: Vec<u16>,
    slot_gen: u32,

    label_hit_score: Vec<f32>,
    label_hit_idf: Vec<f32>,
    label_hit_mark: Vec<u32>,
    label_touched: Vec<u32>,
    label_gen: u32,
}

impl SearchScratch {
    pub fn new(n_docs: usize, n_labels: usize) -> Self {
        let cap = n_labels.max(1);
        Self {
            doc_score: vec![0.0; n_docs],
            doc_cov: vec![0.0; n_docs],
            doc_direct_label: vec![0.0; n_docs],
            doc_slot_mask: vec![0; n_docs],
            doc_mark: vec![0; n_docs],
            touched: vec![0; n_docs],
            doc_gen: 1,
            slot_best: vec![0.0; n_docs],
            slot_second: vec![0.0; n_docs],
            slot_credit: vec![0.0; n_docs],
            slot_mark: vec![0; n_docs],
            slot_touched: vec![0; n_docs],
            slot_gen: 1,
            label_hit_score: vec![0.0; cap],
            label_hit_idf: vec![0.0; cap],
            label_hit_mark: vec![0; cap],
            label_touched: vec![0; cap],
            label_gen: 1,
        }
    }

    fn ensure_capacity(&mut self, n_docs: usize, n_labels: usize) {
        if self.doc_score.len() != n_docs {
            self.doc_score.resize(n_docs, 0.0);
            self.doc_cov.resize(n_docs, 0.0);
            self.doc_direct_label.resize(n_docs, 0.0);
            self.doc_slot_mask.resize(n_docs, 0);
            self.doc_mark.resize(n_docs, 0);
            self.touched.resize(n_docs, 0);
            self.slot_best.resize(n_docs, 0.0);
            self.slot_second.resize(n_docs, 0.0);
            self.slot_credit.resize(n_docs, 0.0);
            self.slot_mark.resize(n_docs, 0);
            self.slot_touched.resize(n_docs, 0);
        }
        let cap = n_labels.max(1);
        if self.label_hit_score.len() != cap {
            self.label_hit_score.resize(cap, 0.0);
            self.label_hit_idf.resize(cap, 0.0);
            self.label_hit_mark.resize(cap, 0);
            self.label_touched.resize(cap, 0);
        }
    }
}

pub struct ScriptureSearchEngine {
    docs: Vec<SearchDoc>,
    norm_text_pool: String,
    norm_q_pool: String,
    /// Maps canonical SearchPack index `0..n` -> caller's `verses[corpus_idx[i]]` index
    /// so SearchPackV3 positional indices stay 100% aligned regardless of shard load order.
    corpus_idx: Vec<usize>,
    doc_prior: Vec<f32>,
    chap_id_of: Vec<i32>,
    by_chapter: HashMap<String, (u32, u32)>,
    by_chapter_pool: Vec<u16>,
    top_by_book: HashMap<String, (u32, u32)>,
    top_by_book_pool: Vec<u16>,
    has_prom: bool,
    has_context_guard: bool,
    pack_aligned: bool,
    cg_risk: Vec<f32>,
    cg_bad_speaker: Vec<u8>,
    unified: HashMap<String, UnifiedPostings>,
    postings_pool: Vec<PostingEntry>,
    dense_packs_pool: Vec<u8>,
    vocab_freq: HashMap<String, u32>,
    raw_by_char_len: HashMap<(u8, u8), Vec<RawVocabEntry>>,
    label_list: Vec<LabelRecord>,
    label_ids_pool: Vec<u16>,
    label_ws_pool: Vec<f32>,
    label_by_token: HashMap<String, (u32, u32)>,
    label_tok_pool: Vec<u32>,
    sparse_pair_map: HashMap<String, (u32, u32)>,
    pair_pool: Vec<u16>,
    xref_map: HashMap<u16, (u32, u32)>,
    xref_pool: Vec<u16>,
    synonym_map: HashMap<String, Vec<String>>,
}

const CHAN_BSB: u8 = 0;
const CHAN_TOPIC: u8 = 1;
const CHAN_GOLD: u8 = 2;
const CHAN_CORE_T: u8 = 3;
const CHAN_CORE_Q: u8 = 4;
const CHAN_ENT_EV: u8 = 5;
const CHAN_NAVES: u8 = 6;
const CHAN_SPARSE: u8 = 7;
const CHAN_KJV: u8 = 8;

#[derive(Clone, Copy)]
struct RawPosting {
    tid: u32,
    weight: f32,
    doc_idx: u16,
    chan: u8,
}

struct TermInterner {
    map: HashMap<String, u32>,
    terms: Vec<String>,
}

impl TermInterner {
    fn with_capacity(cap: usize) -> Self {
        Self {
            map: HashMap::with_capacity_and_hasher(cap, Default::default()),
            terms: Vec::with_capacity(cap),
        }
    }

    #[inline]
    fn intern_str(&mut self, s: &str) -> u32 {
        if let Some(&id) = self.map.get(s) {
            return id;
        }
        let id = self.terms.len() as u32;
        let owned = s.to_string();
        self.map.insert(owned.clone(), id);
        self.terms.push(owned);
        id
    }

    #[inline]
    fn intern_owned(&mut self, s: String) -> u32 {
        if let Some(&id) = self.map.get(s.as_str()) {
            return id;
        }
        let id = self.terms.len() as u32;
        self.map.insert(s.clone(), id);
        self.terms.push(s);
        id
    }
}

#[inline]
fn resolve_raw_word(
    raw_cache: &mut HashMap<String, (u32, u32)>,
    interner: &mut TermInterner,
    rw: &str,
    freq_delta: u32,
) -> u32 {
    if let Some(entry) = raw_cache.get_mut(rw) {
        entry.0 += freq_delta;
        return entry.1;
    }
    let st = stem(rw);
    let stem_tid = if st.len() >= 2 {
        interner.intern_owned(st)
    } else {
        u32::MAX
    };
    raw_cache.insert(rw.to_string(), (freq_delta, stem_tid));
    stem_tid
}

#[inline]
fn resolve_stem_tid_no_freq(
    raw_cache: &HashMap<String, (u32, u32)>,
    interner: &mut TermInterner,
    rw: &str,
) -> u32 {
    if let Some(&(_, stem_tid)) = raw_cache.get(rw) {
        return stem_tid;
    }
    let st = stem(rw);
    if st.len() >= 2 {
        interner.intern_owned(st)
    } else {
        u32::MAX
    }
}

#[inline]
fn encode_credit_code(cr: f32) -> u8 {
    if cr >= 0.98 {
        3
    } else if cr >= 0.89 {
        2
    } else if cr >= 0.65 {
        1
    } else {
        0
    }
}

#[inline]
fn parse_bcv_slices(ref_str: &str) -> (&str, u16, u16) {
    let mut it = ref_str.split('.');
    let book = it.next().unwrap_or("");
    let ch = it.next().and_then(|s| s.parse::<u16>().ok()).unwrap_or(0);
    let v = it.next().and_then(|s| s.parse::<u16>().ok()).unwrap_or(0);
    (book, ch, v)
}

#[inline]
fn lookup_book_order_cached<'a>(
    book: &'a str,
    last_book: &mut &'a str,
    last_order: &mut u16,
) -> u16 {
    if book == *last_book {
        return *last_order;
    }
    let order = lookup_book(book).map_or(999, |b| b.order as u16);
    *last_book = book;
    *last_order = order;
    order
}

impl ScriptureSearchEngine {
    pub fn build(verses: &[CorpusVerse], pack: Option<&SearchPack>) -> Self {
        let flat = pack.map(FlatSearchPack::from_public);
        Self::build_from_flat(verses, flat.as_ref())
    }

    pub(crate) fn build_from_flat(verses: &[CorpusVerse], pack: Option<&FlatSearchPack>) -> Self {
        let n = verses.len().min(u16::MAX as usize);
        let mut corpus_idx: Vec<usize> = (0..n).collect();
        let mut already_canonical = true;
        let mut prev_key = (0u16, 0u16, 0u16);
        let mut last_book: &str = "";
        let mut last_order: u16 = 999;
        for (i, v) in verses.iter().take(n).enumerate() {
            let (bk, ch, vn) = parse_bcv_slices(&v.ref_str);
            let order = lookup_book_order_cached(bk, &mut last_book, &mut last_order);
            let key = (order, ch, vn);
            if i > 0 && key < prev_key {
                already_canonical = false;
                break;
            }
            prev_key = key;
        }
        if !already_canonical {
            let mut sort_keys: Vec<(u16, u16, u16)> = Vec::with_capacity(n);
            last_book = "";
            last_order = 999;
            for v in verses.iter().take(n) {
                let (bk, ch, vn) = parse_bcv_slices(&v.ref_str);
                let order = lookup_book_order_cached(bk, &mut last_book, &mut last_order);
                sort_keys.push((order, ch, vn));
            }
            corpus_idx.sort_by_key(|&ci| sort_keys[ci]);
        }

        let pack_aligned = pack.as_ref().map_or(false, |p| p.n == n && n > 0);
        let has_prom = pack_aligned && pack.as_ref().and_then(|p| p.prom.as_ref()).is_some();
        let pop_weight: f64 = if has_prom { 0.42 } else { 0.55 };

        let mut docs: Vec<SearchDoc> = Vec::with_capacity(n);
        let mut norm_text_pool = String::with_capacity(if n > 1000 { 3_950_000 } else { n * 96 });
        let mut norm_q_pool = String::with_capacity(if pack_aligned && n > 1000 { 650_000 } else { 256 });
        let mut doc_prior: Vec<f32> = vec![1.0; n];
        let mut chap_id_of: Vec<i32> = vec![0; n];
        let mut by_chapter_tmp: HashMap<String, Vec<u16>> =
            HashMap::with_capacity_and_hasher(if n > 1000 { 1200 } else { 32 }, Default::default());
        let mut chap_key_to_id: HashMap<String, i32> =
            HashMap::with_capacity_and_hasher(if n > 1000 { 1200 } else { 32 }, Default::default());

        let est_terms = if n > 1000 { 24_576 } else { 256 };
        let mut interner = TermInterner::with_capacity(est_terms);
        let mut raw_cache: HashMap<String, (u32, u32)> =
            HashMap::with_capacity_and_hasher(if n > 1000 { 32_768 } else { 256 }, Default::default());
        let mut postings: Vec<RawPosting> =
            Vec::with_capacity(if n > 1000 { 1_750_000 } else { n * 16 });

        // First pass: normalize BSB text directly into one contiguous `norm_text_pool` (0 per-verse String allocs!)
        let mut sum_len: usize = 0;
        let mut nt_spans: Vec<(u32, u16, u16)> = Vec::with_capacity(n);
        for &ci in &corpus_idx {
            let (off, len, tc) = push_normalized_padded_into(&verses[ci].text, &mut norm_text_pool);
            sum_len += tc as usize;
            nt_spans.push((off, len, tc));
        }
        let avg_len = (sum_len as f64 / (n.max(1) as f64)).max(1.0);

        let pop_bytes = pack.as_ref().filter(|_| pack_aligned).map(|p| p.pop.as_slice());
        let prom_bytes = pack.as_ref().filter(|_| pack_aligned).and_then(|p| p.prom.as_deref());

        // Generation-stamped per-verse TF table (0 allocations per verse)
        let mut tf_mark: Vec<u32> = Vec::with_capacity(est_terms);
        let mut tf_count: Vec<u32> = Vec::with_capacity(est_terms);
        let mut tf_ids: Vec<u32> = Vec::with_capacity(64);
        let mut tf_gen: u32 = 0;
        let mut kjv_norm = String::with_capacity(256);
        let mut seen_kjv: Vec<u32> = Vec::with_capacity(32);

        let mut prev_book_str = String::new();
        let mut prev_chap_num: u16 = u16::MAX;
        let mut prev_chap_key = String::new();
        let mut prev_cid: i32 = -1;
        let mut last_bk_in: &str = "";
        let mut last_bk_idx: u8 = 255;

        for (i, (&ci, &(nt_off, nt_len, tc))) in corpus_idx.iter().zip(nt_spans.iter()).enumerate() {
            let v = &verses[ci];
            let token_count = tc as usize;
            let len_norm = 1.0 / (1.0 - BM25_B + BM25_B * (token_count as f64 / avg_len));

            if token_count > 0 {
                tf_gen = tf_gen.wrapping_add(1);
                if tf_gen == 0 {
                    tf_mark.fill(0);
                    tf_gen = 1;
                }
                tf_ids.clear();
                let s = nt_off as usize;
                let e = s + nt_len as usize;
                let norm = &norm_text_pool[s + 1..e - 1];
                for rw in norm.split(' ') {
                    if rw.len() < 2 {
                        continue;
                    }
                    let stem_tid = resolve_raw_word(&mut raw_cache, &mut interner, rw, 1);
                    if stem_tid != u32::MAX {
                        let ut = stem_tid as usize;
                        if ut >= tf_mark.len() {
                            let new_len = (ut + 1).max(tf_mark.len() + 1024);
                            tf_mark.resize(new_len, 0);
                            tf_count.resize(new_len, 0);
                        }
                        if tf_mark[ut] != tf_gen {
                            tf_mark[ut] = tf_gen;
                            tf_count[ut] = 1;
                            tf_ids.push(stem_tid);
                        } else {
                            tf_count[ut] += 1;
                        }
                    }
                }
                for &tid in &tf_ids {
                    let c = tf_count[tid as usize];
                    let w = ((1.0 + (c as f64).ln()).min(1.4) * len_norm) as f32;
                    postings.push(RawPosting {
                        tid,
                        weight: w,
                        doc_idx: i as u16,
                        chan: CHAN_BSB,
                    });
                }
            }

            // Corpus-intrinsic KJV-diff channel: indexes archaic/KJV-only stems absent from
            // this verse's BSB text (0 extra SearchPack bytes).
            if let Some((_, kjv_txt)) = v.translations.iter().find(|(tr, _)| tr.eq_ignore_ascii_case("KJV")) {
                if !kjv_txt.is_empty() {
                    kjv_norm.clear();
                    normalize_text_into(kjv_txt, &mut kjv_norm);
                    seen_kjv.clear();
                    for rw in kjv_norm.split(' ') {
                        if rw.len() < 2 {
                            continue;
                        }
                        let stem_tid = resolve_raw_word(&mut raw_cache, &mut interner, rw, 1);
                        if stem_tid == u32::MAX {
                            continue;
                        }
                        let ut = stem_tid as usize;
                        if ut >= tf_mark.len() {
                            let new_len = (ut + 1).max(tf_mark.len() + 1024);
                            tf_mark.resize(new_len, 0);
                            tf_count.resize(new_len, 0);
                        }
                        if tf_mark[ut] == tf_gen || seen_kjv.contains(&stem_tid) {
                            continue;
                        }
                        seen_kjv.push(stem_tid);
                        postings.push(RawPosting {
                            tid: stem_tid,
                            weight: len_norm as f32,
                            doc_idx: i as u16,
                            chan: CHAN_KJV,
                        });
                    }
                }
            }

            let pop_byte = pop_bytes.and_then(|b| b.get(i).copied()).unwrap_or(0);
            let prom = prom_bytes.and_then(|b| b.get(i).copied()).unwrap_or(2);
            let prom_mult = if has_prom {
                *PROM_MULT.get(prom as usize).unwrap_or(&1.0) as f64
            } else {
                1.0
            };
            doc_prior[i] = ((1.0 + (pop_byte as f64 / 255.0) * pop_weight) * prom_mult) as f32;

            let (bk_slice, chapter, verse) = parse_bcv_slices(&v.ref_str);
            let book_idx = if bk_slice == last_bk_in {
                last_bk_idx
            } else {
                last_bk_in = bk_slice;
                last_bk_idx = lookup_book(bk_slice).map_or(255u8, |b| b.order as u8);
                last_bk_idx
            };
            let book_code: &str = if (book_idx as usize) < BOOKS.len() {
                BOOKS[book_idx as usize].code
            } else {
                bk_slice
            };
            let cid = if chapter == prev_chap_num && book_code == prev_book_str {
                prev_cid
            } else {
                prev_book_str.clear();
                prev_book_str.push_str(book_code);
                prev_chap_num = chapter;
                prev_chap_key.clear();
                prev_chap_key.push_str(book_code);
                prev_chap_key.push('.');
                push_json_usize(&mut prev_chap_key, chapter as usize);
                if let Some(&existing) = chap_key_to_id.get(prev_chap_key.as_str()) {
                    prev_cid = existing;
                } else {
                    let next_cid = chap_key_to_id.len() as i32;
                    chap_key_to_id.insert(prev_chap_key.clone(), next_cid);
                    prev_cid = next_cid;
                }
                prev_cid
            };
            chap_id_of[i] = cid;

            docs.push(SearchDoc {
                idx: i as u16,
                book_idx,
                pop_byte,
                prom,
                chapter,
                verse,
                nt_off,
                nq_off: 0,
                nt_len,
                nq_len: 0,
            });
            if let Some(list) = by_chapter_tmp.get_mut(prev_chap_key.as_str()) {
                list.push(i as u16);
            } else {
                by_chapter_tmp.insert(prev_chap_key.clone(), vec![i as u16]);
            }
        }
        drop(nt_spans);
        drop(tf_mark);
        drop(tf_count);
        drop(tf_ids);
        drop(chap_key_to_id);

        // Flatten `by_chapter` into one contiguous pool
        let mut by_chapter: HashMap<String, (u32, u32)> =
            HashMap::with_capacity_and_hasher(by_chapter_tmp.len(), Default::default());
        let mut by_chapter_pool: Vec<u16> = Vec::with_capacity(n);
        for (k, v) in by_chapter_tmp {
            let off = by_chapter_pool.len() as u32;
            let len = v.len() as u32;
            by_chapter_pool.extend_from_slice(&v);
            by_chapter.insert(k, (off, len));
        }

        // Context Guard (`cg`): 1 byte/verse `(risk7 << 1) | badSpeaker`
        let mut cg_risk = vec![0.0_f32; n];
        let mut cg_bad_speaker = vec![0_u8; n];
        let mut has_context_guard = false;
        if let Some(cg_bytes) = pack.as_ref().filter(|_| pack_aligned).and_then(|p| p.cg.as_deref()) {
            let lim = n.min(cg_bytes.len());
            for i in 0..lim {
                let packed = cg_bytes[i];
                if packed != 0 {
                    cg_bad_speaker[i] = packed & 1;
                    cg_risk[i] = ((packed >> 1) as f32) / 127.0;
                    has_context_guard = true;
                }
            }
        }

        // Unified Label Index (flat arenas) + Pack Channels
        let mut label_list: Vec<LabelRecord> = Vec::with_capacity(
            pack.as_ref().filter(|_| pack_aligned).map_or(0, |p| p.topics.len()),
        );
        let mut label_ids_pool: Vec<u16> = Vec::with_capacity(
            pack.as_ref().filter(|_| pack_aligned).map_or(0, |p| p.topics.len() * 6),
        );
        let mut label_ws_pool: Vec<f32> = Vec::with_capacity(
            pack.as_ref().filter(|_| pack_aligned).map_or(0, |p| p.topics.len() * 6),
        );
        let mut label_by_tid: Vec<Vec<u32>> = Vec::new();
        let mut sparse_pair_map: HashMap<String, (u32, u32)> = HashMap::with_capacity_and_hasher(
            pack.as_ref().filter(|_| pack_aligned).map_or(0, |p| p.bi.len()),
            Default::default(),
        );
        let mut pair_pool: Vec<u16> = Vec::with_capacity(
            pack.filter(|_| pack_aligned).map_or(0, |p| p.bi.len() * 4),
        );
        let mut xref_map: HashMap<u16, (u32, u32)> = HashMap::with_capacity_and_hasher(
            pack.filter(|_| pack_aligned).map_or(0, |p| p.xr.len()),
            Default::default(),
        );
        let mut xref_pool: Vec<u16> = Vec::with_capacity(
            pack.filter(|_| pack_aligned).map_or(0, |p| p.xr.len() * 4),
        );

        let syn_groups = if let Some(p) = pack.filter(|_| pack_aligned) {
            let mut topic_triples: Vec<(u16, u16, u32)> = Vec::with_capacity(p.topics.len() * 10);
            let mut norm_buf = String::with_capacity(128);
            let mut t_tids: Vec<u32> = Vec::with_capacity(8);

            for &(lo, ll, fo, fl, kind_code) in &p.topics {
                let flat = p.u16_at(fo, fl);
                if flat.len() < 2 {
                    continue;
                }
                let label = p.str_at(lo, ll);
                norm_buf.clear();
                let tc = normalize_text_into(label, &mut norm_buf);
                if tc == 0 {
                    continue;
                }
                t_tids.clear();
                for rw in norm_buf.split(' ') {
                    if rw.len() < 2 || is_stopword(rw) {
                        continue;
                    }
                    let tid = resolve_stem_tid_no_freq(&raw_cache, &mut interner, rw);
                    if tid == u32::MAX || is_stopword(&interner.terms[tid as usize]) {
                        continue;
                    }
                    if !t_tids.contains(&tid) {
                        t_tids.push(tid);
                    }
                }
                if t_tids.is_empty() {
                    for rw in norm_buf.split(' ') {
                        if is_deity_term(rw) {
                            let tid = resolve_stem_tid_no_freq(&raw_cache, &mut interner, rw);
                            if tid != u32::MAX && !t_tids.contains(&tid) {
                                t_tids.push(tid);
                            }
                        }
                    }
                }
                if t_tids.is_empty() {
                    continue;
                }

                if kind_code == 0 {
                    for rw in norm_buf.split(' ') {
                        if rw.len() >= 2 {
                            resolve_raw_word(&mut raw_cache, &mut interner, rw, 3);
                        }
                    }
                    let count = (flat.len() >> 1).min(10);
                    let pool_off = label_ids_pool.len() as u32;
                    let mut pushed = 0usize;
                    let mut k = 0;
                    while k + 1 < flat.len() {
                        let idx = flat[k];
                        let w_byte = flat[k + 1];
                        k += 2;
                        if (idx as usize) >= n {
                            continue;
                        }
                        if pushed < count {
                            label_ids_pool.push(idx);
                            label_ws_pool.push((1.0 / (1.0 + (pushed as f64) * 0.25)) as f32);
                            pushed += 1;
                        }
                        for &tid in &t_tids {
                            topic_triples.push((idx, w_byte, tid));
                        }
                    }
                    if pushed > 0 {
                        let rec_idx = label_list.len() as u32;
                        if label_by_tid.len() < interner.terms.len() {
                            label_by_tid.resize_with(interner.terms.len(), Vec::new);
                        }
                        for &tid in &t_tids {
                            label_by_tid[tid as usize].push(rec_idx);
                        }
                        label_list.push(LabelRecord {
                            pool_off,
                            pool_len: pushed as u16,
                            token_count: t_tids.len() as u16,
                            boost_scale: 5.2,
                            is_entity: false,
                        });
                    }
                } else {
                    if kind_code == 1 {
                        for rw in norm_buf.split(' ') {
                            if rw.len() >= 2 {
                                resolve_raw_word(&mut raw_cache, &mut interner, rw, 2);
                            }
                        }
                    }
                    let count = (flat.len() >> 1).min(5);
                    let pool_off = label_ids_pool.len() as u32;
                    let mut pushed = 0usize;
                    let inv_sqrt_tok = 1.0 / (t_tids.len() as f64).sqrt();
                    let rank_decay = if kind_code == 3 { 0.24 } else { 0.22 };
                    let base_w = match kind_code {
                        1 => 0.6,
                        2 => 0.5,
                        _ => 0.42,
                    };
                    let slope_w = if kind_code == 1 { 0.8 } else { 0.72 };
                    let chan_w = if kind_code == 3 { NAVES_W } else { ENT_EV_W };
                    let boost_scale = match kind_code {
                        1 => (5.6 * ENT_EV_W) as f32,
                        2 => (4.6 * ENT_EV_W) as f32,
                        _ => (4.0 * NAVES_W) as f32,
                    };
                    let target_chan = if kind_code == 3 { CHAN_NAVES } else { CHAN_ENT_EV };

                    let mut k = 0;
                    while k + 1 < flat.len() && pushed < count {
                        let idx = flat[k];
                        let sb = flat[k + 1] as f64;
                        k += 2;
                        if (idx as usize) >= n {
                            continue;
                        }
                        let sc = sb / 255.0;
                        label_ids_pool.push(idx);
                        label_ws_pool.push((sc / (1.0 + (pushed as f64) * rank_decay)) as f32);
                        pushed += 1;
                        let posting_w = ((base_w + sc * slope_w) * chan_w * inv_sqrt_tok) as f32;
                        for &tid in &t_tids {
                            postings.push(RawPosting {
                                tid,
                                weight: posting_w,
                                doc_idx: idx,
                                chan: target_chan,
                            });
                        }
                    }
                    if pushed > 0 {
                        let rec_idx = label_list.len() as u32;
                        if label_by_tid.len() < interner.terms.len() {
                            label_by_tid.resize_with(interner.terms.len(), Vec::new);
                        }
                        for &tid in &t_tids {
                            label_by_tid[tid as usize].push(rec_idx);
                        }
                        label_list.push(LabelRecord {
                            pool_off,
                            pool_len: pushed as u16,
                            token_count: t_tids.len() as u16,
                            boost_scale,
                            is_entity: kind_code == 1,
                        });
                    }
                }
            }

            // Aggregate per-verse topic bags in O(T) via compact 8-byte counting sort by doc_idx
            if !topic_triples.is_empty() {
                let mut doc_counts = vec![0u32; n];
                for &(idx, _, _) in &topic_triples {
                    doc_counts[idx as usize] += 1;
                }
                let mut doc_offsets = vec![0u32; n + 1];
                let mut acc_t: u32 = 0;
                for i in 0..n {
                    doc_offsets[i] = acc_t;
                    acc_t += doc_counts[i];
                }
                doc_offsets[n] = acc_t;
                let mut doc_cursor = doc_offsets[..n].to_vec();
                let mut by_doc: Vec<(u32, u16)> = vec![(0, 0); topic_triples.len()];
                for (idx, wb, tid) in topic_triples {
                    let dst = doc_cursor[idx as usize] as usize;
                    doc_cursor[idx as usize] = (dst + 1) as u32;
                    by_doc[dst] = (tid, wb);
                }
                drop(doc_cursor);
                drop(doc_counts);

                let t_cap = interner.terms.len();
                let mut t_mark = vec![0u32; t_cap];
                let mut t_sum = vec![0.0_f64; t_cap];
                let mut t_touched: Vec<u32> = Vec::with_capacity(64);
                let mut t_gen: u32 = 0;

                for idx in 0..n {
                    let s = doc_offsets[idx] as usize;
                    let e = doc_offsets[idx + 1] as usize;
                    if s == e {
                        continue;
                    }
                    t_gen = t_gen.wrapping_add(1);
                    if t_gen == 0 {
                        t_mark.fill(0);
                        t_gen = 1;
                    }
                    t_touched.clear();
                    for &(tid, wb) in &by_doc[s..e] {
                        let w = (wb as f64) / 35.0;
                        let ut = tid as usize;
                        if t_mark[ut] != t_gen {
                            t_mark[ut] = t_gen;
                            t_sum[ut] = w;
                            t_touched.push(tid);
                        } else {
                            t_sum[ut] += w;
                        }
                    }
                    let breadth_norm = 1.0 / (1.0 + (t_touched.len() as f64).ln_1p() * 0.1);
                    for &tid in &t_touched {
                        let lw = t_sum[tid as usize].ln_1p();
                        let val = ((lw / (1.0 + 0.18 * lw)) * breadth_norm) as f32;
                        postings.push(RawPosting {
                            tid,
                            weight: val,
                            doc_idx: idx as u16,
                            chan: CHAN_TOPIC,
                        });
                    }
                }
            }

            for &(idx, to, tl) in &p.gold {
                let term_str = p.str_at(to, tl);
                if (idx as usize) >= n || term_str.is_empty() {
                    continue;
                }
                for tok in term_str.split(' ') {
                    if tok.len() >= 2 {
                        let tid = interner.intern_str(tok);
                        postings.push(RawPosting {
                            tid,
                            weight: 1.35,
                            doc_idx: idx,
                            chan: CHAN_GOLD,
                        });
                    }
                }
            }

            let mut q_tids: Vec<u32> = Vec::with_capacity(16);
            for &(idx, to, tl, qo, ql) in &p.core {
                let ui = idx as usize;
                if ui >= n {
                    continue;
                }
                let t_str = p.str_at(to, tl);
                let q_str = p.str_at(qo, ql);
                let is_high = docs[ui].prom >= 3;
                if !t_str.is_empty() {
                    let tok_count = t_str.as_bytes().iter().filter(|&&b| b == b' ').count() + 1;
                    let nw = (1.0 / (1.0 + (tok_count.saturating_sub(5) as f64) * 0.06)) as f32;
                    for tok in t_str.split(' ') {
                        if tok.len() >= 2 {
                            let tid = interner.intern_str(tok);
                            postings.push(RawPosting {
                                tid,
                                weight: nw,
                                doc_idx: idx,
                                chan: CHAN_CORE_T,
                            });
                        }
                    }
                }
                if !q_str.is_empty() {
                    if is_high {
                        let nq_off = norm_q_pool.len() as u32;
                        norm_q_pool.push(' ');
                        norm_q_pool.push_str(q_str);
                        norm_q_pool.push(' ');
                        docs[ui].nq_off = nq_off;
                        docs[ui].nq_len = (norm_q_pool.len() as u32 - nq_off).min(u16::MAX as u32) as u16;
                        norm_buf.clear();
                        normalize_text_into(q_str, &mut norm_buf);
                        q_tids.clear();
                        for rw in norm_buf.split(' ') {
                            if rw.len() < 2 || is_stopword(rw) {
                                continue;
                            }
                            let tid = resolve_stem_tid_no_freq(&raw_cache, &mut interner, rw);
                            if tid == u32::MAX || is_stopword(&interner.terms[tid as usize]) {
                                continue;
                            }
                            if !q_tids.contains(&tid) {
                                q_tids.push(tid);
                            }
                        }
                        let nw = (1.0 / (1.0 + (q_tids.len().saturating_sub(7) as f64) * 0.05)) as f32;
                        for &tid in &q_tids {
                            postings.push(RawPosting {
                                tid,
                                weight: nw,
                                doc_idx: idx,
                                chan: CHAN_CORE_Q,
                            });
                        }
                        for rw in q_str.split(' ') {
                            if rw.len() >= 4 {
                                resolve_raw_word(&mut raw_cache, &mut interner, rw, 1);
                            }
                        }
                    } else {
                        let tok_count = q_str.as_bytes().iter().filter(|&&b| b == b' ').count() + 1;
                        let nw = (1.0 / (1.0 + (tok_count.saturating_sub(7) as f64) * 0.05)) as f32;
                        for tok in q_str.split(' ') {
                            if tok.len() >= 2 {
                                let tid = interner.intern_str(tok);
                                postings.push(RawPosting {
                                    tid,
                                    weight: nw,
                                    doc_idx: idx,
                                    chan: CHAN_CORE_Q,
                                });
                            }
                        }
                    }
                }
            }

            let inv_sp = inv_log_sp();
            for &(to, tl, fo, fl) in &p.sp {
                let raw_term = p.str_at(to, tl);
                let tid = resolve_stem_tid_no_freq(&raw_cache, &mut interner, raw_term);
                if tid == u32::MAX {
                    continue;
                }
                let flat = p.u16_at(fo, fl);
                let mut k = 0;
                while k + 1 < flat.len() {
                    let idx = flat[k];
                    let qb = flat[k + 1] as f64;
                    k += 2;
                    if (idx as usize) >= n {
                        continue;
                    }
                    let w = ((qb / 12.0).ln_1p() * inv_sp * 1.45 * SPARSE_UNI_W) as f32;
                    postings.push(RawPosting {
                        tid,
                        weight: w,
                        doc_idx: idx,
                        chan: CHAN_SPARSE,
                    });
                }
            }

            for &(po, pl, fo, fl) in &p.bi {
                let pk = p.str_at(po, pl);
                let Some(sp_idx) = pk.find(' ') else { continue };
                if sp_idx == 0 {
                    continue;
                }
                let raw_a = &pk[..sp_idx];
                let raw_b = &pk[sp_idx + 1..];
                let a_owned;
                let a: &str = match raw_cache.get(raw_a) {
                    Some(&(_, stid)) if stid != u32::MAX => interner.terms[stid as usize].as_str(),
                    _ => {
                        a_owned = stem(raw_a);
                        a_owned.as_str()
                    }
                };
                let b_owned;
                let b: &str = match raw_cache.get(raw_b) {
                    Some(&(_, stid)) if stid != u32::MAX => interner.terms[stid as usize].as_str(),
                    _ => {
                        b_owned = stem(raw_b);
                        b_owned.as_str()
                    }
                };
                let mut key = String::with_capacity(a.len() + b.len() + 1);
                if a < b {
                    key.push_str(a);
                    key.push(' ');
                    key.push_str(b);
                } else {
                    key.push_str(b);
                    key.push(' ');
                    key.push_str(a);
                }
                if !sparse_pair_map.contains_key(&key) {
                    let flat = p.u16_at(fo, fl);
                    let off = pair_pool.len() as u32;
                    let len = flat.len() as u32;
                    pair_pool.extend_from_slice(flat);
                    sparse_pair_map.insert(key, (off, len));
                }
            }

            for &(src_idx, fo, fl) in &p.xr {
                let flat = p.u16_at(fo, fl);
                if (src_idx as usize) < n && flat.len() >= 2 {
                    let off = xref_pool.len() as u32;
                    let len = flat.len() as u32;
                    xref_pool.extend_from_slice(flat);
                    xref_map.insert(src_idx, (off, len));
                }
            }
            p.syn.clone().unwrap_or_else(default_synonym_groups_owned)
        } else {
            default_synonym_groups_owned()
        };

        // Convert `label_by_tid` -> flat `label_tok_pool` + `label_by_token`
        let total_ltoks: usize = label_by_tid.iter().map(Vec::len).sum();
        let mut label_tok_pool: Vec<u32> = Vec::with_capacity(total_ltoks);
        let mut label_by_token: HashMap<String, (u32, u32)> =
            HashMap::with_capacity_and_hasher(label_by_tid.len(), Default::default());
        for (tid, list) in label_by_tid.into_iter().enumerate() {
            if !list.is_empty() {
                let off = label_tok_pool.len() as u32;
                let len = list.len() as u32;
                label_tok_pool.extend_from_slice(&list);
                label_by_token.insert(interner.terms[tid].clone(), (off, len));
            }
        }

        // 2-level cache-oblivious block sort by `tid` (zero ~18 MB `grouped` clone + L1/L2 friendly!):
        // Pass 1: in-place American-flag partition over only ~64 coarse blocks of 256 terms (fits L1).
        // Pass 2: per-block O(K) counting sort into a tiny reusable ~250 KB slice buffer + immediate merge.
        const BLOCK_SHIFT: u32 = 8;
        const BLOCK_SIZE: usize = 1 << BLOCK_SHIFT;
        let num_terms = interner.terms.len();
        let num_blocks = (num_terms + BLOCK_SIZE - 1) >> BLOCK_SHIFT;
        let mut block_counts = vec![0u32; num_blocks];
        for p in &postings {
            block_counts[(p.tid >> BLOCK_SHIFT) as usize] += 1;
        }
        let mut block_offsets = vec![0u32; num_blocks + 1];
        let mut acc_b: u32 = 0;
        let mut max_block_len: usize = 0;
        for b in 0..num_blocks {
            block_offsets[b] = acc_b;
            let bc = block_counts[b] as usize;
            if bc > max_block_len {
                max_block_len = bc;
            }
            acc_b += block_counts[b];
        }
        block_offsets[num_blocks] = acc_b;

        let mut block_cursor = block_offsets[..num_blocks].to_vec();
        for b in 0..num_blocks {
            let end = block_offsets[b + 1] as usize;
            while (block_cursor[b] as usize) < end {
                let pos = block_cursor[b] as usize;
                let dst_b = (postings[pos].tid >> BLOCK_SHIFT) as usize;
                if dst_b == b {
                    block_cursor[b] += 1;
                } else {
                    let dst = block_cursor[dst_b] as usize;
                    block_cursor[dst_b] += 1;
                    postings.swap(pos, dst);
                }
            }
        }
        drop(block_cursor);
        drop(block_counts);

        // Drop interner map early before building final flat pools
        let mut terms_iter = interner.terms.into_iter();
        drop(interner.map);

        // Pre-merge all 9 channels into flat `postings_pool` + `dense_packs_pool`
        let idf = |df: usize| -> f64 { (((n + 1) as f64) / ((df + 1) as f64)).ln() + 0.5 };
        let mut unified: HashMap<String, UnifiedPostings> =
            HashMap::with_capacity_and_hasher(num_terms, Default::default());
        let mut postings_pool: Vec<PostingEntry> =
            Vec::with_capacity(if n > 1000 { 1_150_000 } else { postings.len() });
        let mut dense_count: i32 = 0;
        let mut vocab_freq: HashMap<String, u32> =
            HashMap::with_capacity_and_hasher(num_terms, Default::default());
        let mut has_canon_vocab = vec![false; num_terms];

        let mut acc_b1 = vec![0.0_f32; n];
        let mut acc_b2 = vec![0.0_f32; n];
        let mut acc_cr = vec![0.0_f32; n];
        let mut acc_mark = vec![0_u32; n];
        let mut acc_ids = vec![0_u16; n];
        let mut acc_gen: u32 = 1;

        let mut dedup_mark = vec![0_u32; n];
        let mut dedup_val = vec![0.0_f32; n];
        let mut dedup_ids: Vec<u16> = Vec::with_capacity(256);
        let mut dedup_gen: u32 = 1;
        let mut chan_buckets: [Vec<(u16, f32)>; 9] = Default::default();
        let mut sort_buf: Vec<(f32, u16, f32, u8, u8)> = Vec::with_capacity(256);
        let mut block_sorted: Vec<RawPosting> = vec![
            RawPosting { tid: 0, weight: 0.0, doc_idx: 0, chan: 0 };
            max_block_len
        ];
        let mut local_counts = [0u32; BLOCK_SIZE];
        let mut local_offsets = [0u32; BLOCK_SIZE + 1];
        let mut local_cursor = [0u32; BLOCK_SIZE];

        for b in 0..num_blocks {
            let b_start = block_offsets[b] as usize;
            let b_end = block_offsets[b + 1] as usize;
            let tid_base = b << BLOCK_SHIFT;
            let tid_limit = (tid_base + BLOCK_SIZE).min(num_terms);
            let local_n = tid_limit - tid_base;
            let slice = &postings[b_start..b_end];

            if !slice.is_empty() {
                local_counts[..local_n].fill(0);
                for p in slice {
                    local_counts[(p.tid as usize) - tid_base] += 1;
                }
                let mut acc_l: u32 = 0;
                for lt in 0..local_n {
                    local_offsets[lt] = acc_l;
                    local_cursor[lt] = acc_l;
                    acc_l += local_counts[lt];
                }
                local_offsets[local_n] = acc_l;
                for &p in slice {
                    let lt = (p.tid as usize) - tid_base;
                    let dst = local_cursor[lt] as usize;
                    local_cursor[lt] = (dst + 1) as u32;
                    block_sorted[dst] = p;
                }
            } else {
                local_offsets[..=local_n].fill(0);
            }

            for lt in 0..local_n {
                let tid = tid_base + lt;
                let term = terms_iter.next().unwrap();
                let start = local_offsets[lt] as usize;
                let end = local_offsets[lt + 1] as usize;
                if start == end {
                    continue;
                }
                for cb in &mut chan_buckets {
                    cb.clear();
                }
                for p in &block_sorted[start..end] {
                    chan_buckets[p.chan as usize].push((p.doc_idx, p.weight));
                }

            acc_gen = acc_gen.wrapping_add(1);
            if acc_gen == 0 {
                acc_mark.fill(0);
                acc_gen = 1;
            }
            let mut len = 0usize;
            let mut push = |idx: u16, s: f32, cr: f32| {
                let ui = idx as usize;
                if acc_mark[ui] != acc_gen {
                    acc_mark[ui] = acc_gen;
                    acc_b1[ui] = s;
                    acc_b2[ui] = 0.0;
                    acc_cr[ui] = cr;
                    acc_ids[len] = idx;
                    len += 1;
                    return;
                }
                let prev = acc_b1[ui];
                if s > prev {
                    if prev > acc_b2[ui] {
                        acc_b2[ui] = prev;
                    }
                    acc_b1[ui] = s;
                } else if s > acc_b2[ui] {
                    acc_b2[ui] = s;
                }
                if cr > acc_cr[ui] {
                    acc_cr[ui] = cr;
                }
            };

            let mut bsb_df: usize = 0;
            let mut canon_freq: usize = 0;

            if !chan_buckets[CHAN_BSB as usize].is_empty() {
                bsb_df = chan_buckets[CHAN_BSB as usize].len();
                canon_freq += bsb_df;
                let k = idf(bsb_df) as f32;
                for &(idx, w) in &chan_buckets[CHAN_BSB as usize] {
                    push(idx, k * w, 1.0);
                }
            }

            if !chan_buckets[CHAN_TOPIC as usize].is_empty() {
                let df = chan_buckets[CHAN_TOPIC as usize].len();
                canon_freq += df;
                let k = (idf(df) * 0.9) as f32;
                for &(idx, w) in &chan_buckets[CHAN_TOPIC as usize] {
                    push(idx, k * w, if w >= 0.65 { 0.85 } else { 0.45 });
                }
            }

            for c in 2..9usize {
                if chan_buckets[c].is_empty() {
                    continue;
                }
                dedup_gen = dedup_gen.wrapping_add(1);
                if dedup_gen == 0 {
                    dedup_mark.fill(0);
                    dedup_gen = 1;
                }
                dedup_ids.clear();
                for &(idx, w) in &chan_buckets[c] {
                    let ui = idx as usize;
                    if dedup_mark[ui] != dedup_gen {
                        dedup_mark[ui] = dedup_gen;
                        dedup_val[ui] = w;
                        dedup_ids.push(idx);
                    } else if w > dedup_val[ui] {
                        dedup_val[ui] = w;
                    }
                }
                let df = dedup_ids.len();
                if c < CHAN_SPARSE as usize || c == CHAN_KJV as usize {
                    canon_freq += df;
                }
                let (k, cr) = match c as u8 {
                    CHAN_GOLD => ((idf(df) * 0.92) as f32, 0.9_f32),
                    CHAN_CORE_T => ((idf(df) * 0.82) as f32, 0.82_f32),
                    CHAN_CORE_Q => (idf(df) as f32, 0.95_f32),
                    CHAN_ENT_EV => ((idf(df) * 0.88) as f32, 0.88_f32),
                    CHAN_NAVES => ((idf(df) * 0.72) as f32, 0.72_f32),
                    CHAN_KJV => ((idf(df) * 0.90) as f32, 0.92_f32),
                    _ => {
                        let eff_df = (df * 3).max(bsb_df + df);
                        ((idf(eff_df).min(7.2) * 0.84) as f32, 0.78_f32)
                    }
                };
                for &idx in &dedup_ids {
                    push(idx, k * dedup_val[idx as usize], cr);
                }
            }

            if canon_freq > 0 {
                has_canon_vocab[tid] = true;
                vocab_freq.insert(term.clone(), canon_freq as u32);
            }

            sort_buf.clear();
            let mut max_sc: f32 = 0.0;
            for j in 0..len {
                let doc_idx = acc_ids[j];
                let idx = doc_idx as usize;
                let b1 = acc_b1[idx];
                let b2 = acc_b2[idx];
                let combined = b1 + b2 * 0.22;
                let q2 = if b1 > 0.0 && b2 > 0.0 {
                    ((b2 / b1) * 255.0).round().clamp(0.0, 255.0) as u8
                } else {
                    0
                };
                let impact = combined * doc_prior[idx];
                if combined > max_sc {
                    max_sc = combined;
                }
                sort_buf.push((impact, doc_idx, b1, q2, encode_cr_idx(acc_cr[idx])));
            }
            sort_buf.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

            let pool_off = postings_pool.len() as u32;
            for &(_, doc_idx, b1, q2, cr_idx) in &sort_buf {
                postings_pool.push(PostingEntry {
                    sc: b1,
                    id: doc_idx,
                    sc2: q2,
                    cr_idx,
                });
            }

            let mut dense_idx: i32 = -1;
            let mut sc_scale: f32 = 0.0;
            if len > DENSE_DF_THRESHOLD && max_sc > 0.0 {
                dense_idx = dense_count;
                dense_count += 1;
                sc_scale = max_sc / 63.0;
            }

                unified.insert(
                    term,
                    UnifiedPostings {
                        pool_off,
                        pool_len: len as u32,
                        raw_df: len as u32,
                        bsb_df: bsb_df as u32,
                        dense_idx,
                        sc_scale,
                    },
                );
            }
        }

        // Release `postings` + block scratch BEFORE allocating `dense_packs_pool` (~7.7 MB)
        // so the WASM allocator reuses the freed hole instead of calling `memory.grow`!
        drop(postings);
        drop(block_offsets);
        drop(block_sorted);
        drop(acc_b1);
        drop(acc_b2);
        drop(acc_cr);
        drop(acc_mark);
        drop(acc_ids);
        drop(dedup_mark);
        drop(dedup_val);
        drop(dedup_ids);
        drop(chan_buckets);
        drop(sort_buf);

        // Allocate ONE exact-sized `dense_packs_pool` (zero doubling realloc!) from `postings_pool`
        let mut dense_packs_pool: Vec<u8> = vec![0u8; (dense_count as usize) * n];
        if dense_count > 0 {
            for up in unified.values() {
                if up.dense_idx >= 0 && up.sc_scale > 0.0 {
                    let inv = 1.0 / up.sc_scale;
                    let base = (up.dense_idx as usize) * n;
                    let dp = &mut dense_packs_pool[base..base + n];
                    let p_off = up.pool_off as usize;
                    let p_len = up.pool_len as usize;
                    for e in &postings_pool[p_off..p_off + p_len] {
                        let comb = e.sc * (1.0 + (e.sc2 as f32 * 0.22) / 255.0);
                        let q_sc = (comb * inv).round().clamp(1.0, 63.0) as u8;
                        dp[e.id as usize] = (q_sc << 2) | encode_credit_code(CR_LUT[e.cr_idx as usize]);
                    }
                }
            }
        }

        // Length-bucketed raw vocabulary for fast Damerau-Levenshtein typo snapping
        let mut raw_by_char_len: HashMap<(u8, u8), Vec<RawVocabEntry>> = HashMap::default();
        for (raw, (freq, stem_tid)) in raw_cache {
            if raw.len() < 4 || raw.len() > 22 || freq < 2 {
                continue;
            }
            let st = if stem_tid != u32::MAX && (stem_tid as usize) < has_canon_vocab.len() {
                if !has_canon_vocab[stem_tid as usize] {
                    continue;
                }
                stem(&raw)
            } else {
                continue;
            };
            let key = (raw.as_bytes()[0], raw.len() as u8);
            raw_by_char_len.entry(key).or_default().push(RawVocabEntry { raw, st, freq });
        }
        for list in raw_by_char_len.values_mut() {
            list.sort_by(|a, b| b.freq.cmp(&a.freq).then_with(|| a.raw.cmp(&b.raw)));
        }

        // Precompute top-30 popular verses per book for instant bare-book browse (flat pool)
        let mut by_book_tmp: HashMap<String, Vec<u16>> =
            HashMap::with_capacity_and_hasher(66, Default::default());
        for (i, d) in docs.iter().enumerate() {
            let b_str: &str = if (d.book_idx as usize) < BOOKS.len() {
                BOOKS[d.book_idx as usize].code
            } else {
                parse_bcv_slices(&verses[corpus_idx[i]].ref_str).0
            };
            if let Some(list) = by_book_tmp.get_mut(b_str) {
                list.push(d.idx);
            } else {
                by_book_tmp.insert(b_str.to_ascii_uppercase(), vec![d.idx]);
            }
        }
        let mut top_by_book: HashMap<String, (u32, u32)> =
            HashMap::with_capacity_and_hasher(by_book_tmp.len(), Default::default());
        let mut top_by_book_pool: Vec<u16> = Vec::with_capacity(by_book_tmp.len() * 30);
        for (b, mut arr) in by_book_tmp {
            arr.sort_unstable_by(|&a, &c| {
                docs[c as usize]
                    .pop_byte
                    .cmp(&docs[a as usize].pop_byte)
                    .then_with(|| a.cmp(&c))
            });
            arr.truncate(30);
            let off = top_by_book_pool.len() as u32;
            let len = arr.len() as u32;
            top_by_book_pool.extend_from_slice(&arr);
            top_by_book.insert(b, (off, len));
        }

        let synonym_map = build_synonym_map(&syn_groups);

        Self {
            docs,
            norm_text_pool,
            norm_q_pool,
            corpus_idx,
            doc_prior,
            chap_id_of,
            by_chapter,
            by_chapter_pool,
            top_by_book,
            top_by_book_pool,
            has_prom,
            has_context_guard,
            pack_aligned,
            cg_risk,
            cg_bad_speaker,
            unified,
            postings_pool,
            dense_packs_pool,
            vocab_freq,
            raw_by_char_len,
            label_list,
            label_ids_pool,
            label_ws_pool,
            label_by_token,
            label_tok_pool,
            sparse_pair_map,
            pair_pool,
            xref_map,
            xref_pool,
            synonym_map,
        }
    }

    #[inline]
    fn doc_book_code<'a>(&self, doc: &SearchDoc, verses: &'a [CorpusVerse]) -> &'a str {
        if (doc.book_idx as usize) < BOOKS.len() {
            BOOKS[doc.book_idx as usize].code
        } else {
            verses
                .get(self.corpus_idx[doc.idx as usize])
                .map(|v| parse_bcv_slices(&v.ref_str).0)
                .unwrap_or("")
        }
    }

    #[inline]
    fn doc_canonical_ref(&self, idx: usize, verses: &[CorpusVerse]) -> String {
        let Some(v) = verses.get(self.corpus_idx[idx]) else {
            return String::new();
        };
        if v.ref_str.bytes().all(|b| !b.is_ascii_lowercase()) {
            v.ref_str.clone()
        } else {
            v.ref_str.to_ascii_uppercase()
        }
    }

    pub fn doc_count(&self) -> usize {
        self.docs.len()
    }

    pub fn label_count(&self) -> usize {
        self.label_list.len()
    }

    pub fn is_pack_aligned(&self) -> bool {
        self.pack_aligned
    }

    #[inline]
    fn idf(&self, df: usize) -> f64 {
        (((self.docs.len() + 1) as f64) / ((df + 1) as f64)).ln() + 0.5
    }

    fn snap_token(&self, raw_word: &str) -> Vec<(String, Option<String>, usize)> {
        let st = stem(raw_word);
        if self.vocab_freq.contains_key(&st) || raw_word.len() < 4 {
            return vec![(st, None, 0)];
        }
        let max_d = if raw_word.len() >= 7 { 2 } else { 1 };
        let b = raw_word.as_bytes();
        let chars: Vec<u8> = if b.len() >= 2 && b[1] != b[0] {
            vec![b[0], b[1]]
        } else {
            vec![b[0]]
        };
        let mut candidates: Vec<(&str, &str, usize, u32)> = Vec::new();
        let min_len = raw_word.len().saturating_sub(max_d).max(4);
        let max_len = (raw_word.len() + max_d).min(22);
        for ch in chars {
            for len in min_len..=max_len {
                if let Some(list) = self.raw_by_char_len.get(&(ch, len as u8)) {
                    for item in list {
                        if has_incompatible_abstract_suffix(raw_word, &item.raw) {
                            continue;
                        }
                        let d = damerau_distance(raw_word, &item.raw, max_d);
                        if d <= max_d {
                            if d == 2 {
                                let rb = item.raw.as_bytes();
                                let same_prefix2 = b.len() >= 2 && rb.len() >= 2 && b[0] == rb[0] && b[1] == rb[1];
                                let same_edges = !b.is_empty() && !rb.is_empty() && b[0] == rb[0] && b[b.len() - 1] == rb[rb.len() - 1];
                                if !same_prefix2 && !same_edges {
                                    continue;
                                }
                            }
                            candidates.push((&item.st, &item.raw, d, item.freq));
                        }
                    }
                }
            }
        }
        candidates.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| b.3.cmp(&a.3)).then_with(|| a.1.cmp(b.1)));
        let mut dedup: Vec<(String, Option<String>, usize)> = Vec::new();
        let mut seen = HashSet::default();
        for (word, raw, dist, _) in candidates {
            if !seen.insert(word) {
                continue;
            }
            dedup.push((word.to_string(), Some(raw.to_string()), dist));
            if dedup.len() >= 2 {
                break;
            }
        }
        if dedup.is_empty() {
            vec![(st, None, 0)]
        } else {
            dedup
        }
    }

    fn browse_book_or_chapter(
        &self,
        verses: &[CorpusVerse],
        active_tr: &str,
        book_set: &HashSet<&'static str>,
        chapter_hint: Option<u16>,
        verse_hint: Option<u16>,
        verse_end_hint: Option<u16>,
        limit: usize,
    ) -> Vec<ScriptureSearchHit> {
        let mut out: Vec<ScriptureSearchHit> = Vec::new();
        let v_end = verse_end_hint.or(verse_hint);
        for &b in book_set {
            if let Some(ch) = chapter_hint {
                let key = format!("{b}.{ch}");
                if let Some(&(off, len)) = self.by_chapter.get(&key) {
                    let ch_ids = &self.by_chapter_pool[off as usize..off as usize + len as usize];
                    for &idx in ch_ids {
                        let doc = &self.docs[idx as usize];
                        if let (Some(vh), Some(ve)) = (verse_hint, v_end) {
                            if doc.verse < vh || doc.verse > ve {
                                continue;
                            }
                        }
                        let text = verses
                            .get(self.corpus_idx[idx as usize])
                            .map(|v| v.text_for(active_tr).to_string())
                            .unwrap_or_default();
                        out.push(ScriptureSearchHit {
                            idx: idx as usize,
                            canonical_ref: self.doc_canonical_ref(idx as usize, verses),
                            book: self.doc_book_code(doc, verses).to_string(),
                            chapter: doc.chapter,
                            verse: doc.verse,
                            text,
                            score: (doc.pop_byte as f64) + 1.0 + if doc.verse == 1 { 0.5 } else { 0.0 },
                            pop: doc.pop_byte,
                        });
                    }
                }
            } else if let Some(&(off, len)) = self.top_by_book.get(b) {
                let ids = &self.top_by_book_pool[off as usize..off as usize + len as usize];
                for &idx in ids {
                    let doc = &self.docs[idx as usize];
                    if let (Some(vh), Some(ve)) = (verse_hint, v_end) {
                        if doc.verse < vh || doc.verse > ve {
                            continue;
                        }
                    }
                    let text = verses
                        .get(self.corpus_idx[idx as usize])
                        .map(|v| v.text_for(active_tr).to_string())
                        .unwrap_or_default();
                    out.push(ScriptureSearchHit {
                        idx: idx as usize,
                        canonical_ref: self.doc_canonical_ref(idx as usize, verses),
                        book: self.doc_book_code(doc, verses).to_string(),
                        chapter: doc.chapter,
                        verse: doc.verse,
                        text,
                        score: (doc.pop_byte as f64) + 1.0,
                        pop: doc.pop_byte,
                    });
                }
            }
        }
        out.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.idx.cmp(&b.idx)));
        out.truncate(limit);
        out
    }

    fn make_slot<'a>(
        &'a self,
        label: String,
        primary: Vec<(String, f64)>,
        syns: Option<&'a [String]>,
        weight: f64,
    ) -> QuerySlot<'a> {
        let (df, bsb_df) = self
            .unified
            .get(&label)
            .map_or((99_999, 0), |u| (u.raw_df as usize, u.bsb_df as usize));
        let eff_df = if bsb_df > 0 {
            df.min(bsb_df + 15)
        } else {
            df.min(40)
        };
        let s_idf = self.idf(eff_df).clamp(0.1, 9.0);
        let cov_w = s_idf.powf(1.35) * weight;
        QuerySlot {
            label,
            df,
            slot_idf: s_idf,
            cov_weight: cov_w,
            primary,
            syns,
            weight,
        }
    }

    pub fn search(
        &self,
        verses: &[CorpusVerse],
        query: &str,
        active_tr: &str,
        limit: usize,
        ignore_book_hint: bool,
        scratch: &mut SearchScratch,
    ) -> ScriptureSearchResponse {
        let limit = limit.clamp(1, 50);
        let n = self.docs.len();
        if n == 0 {
            return ScriptureSearchResponse {
                pack_loaded: self.pack_aligned,
                bare_book: false,
                book_hint: None,
                chapter_hint: None,
                snapped: Vec::new(),
                confidence: 0.0,
                results: Vec::new(),
            };
        }
        scratch.ensure_capacity(n, self.label_list.len());

        let is_who_what = is_who_what_query(query);
        let is_eval_q = is_evaluative_question(query);
        let hint = extract_book_hint(query, true, Some(&self.vocab_freq));
        let book_set: Option<HashSet<&'static str>> = if !ignore_book_hint {
            hint.book_codes.as_ref().map(|v| v.iter().copied().collect())
        } else {
            None
        };
        let chapter_hint = if !ignore_book_hint { hint.chapter_hint } else { None };
        let book_hint_strings = hint
            .book_codes
            .as_ref()
            .map(|v| v.iter().map(|s| (*s).to_string()).collect::<Vec<String>>());

        let mut verse_hint: Option<u16> = if !ignore_book_hint { hint.verse_hint } else { None };
        let mut verse_end_hint: Option<u16> = if !ignore_book_hint { hint.verse_end_hint } else { None };
        let mut effective_remainder = hint.remainder.clone();
        if chapter_hint.is_some() && verse_hint.is_none() {
            let trimmed = hint.remainder.trim();
            if let Some(first_tok) = trimmed.split_whitespace().next() {
                if first_tok.len() <= 3 && first_tok.bytes().all(|b| b.is_ascii_digit()) {
                    if let Ok(vn) = first_tok.parse::<u16>() {
                        if (1..=176).contains(&vn) {
                            verse_hint = Some(vn);
                            verse_end_hint = Some(vn);
                            effective_remainder = trimmed[first_tok.len()..].trim().to_string();
                        }
                    }
                }
            }
        }

        if let Some(ref bset) = book_set {
            if effective_remainder.is_empty() {
                let results = self.browse_book_or_chapter(
                    verses,
                    active_tr,
                    bset,
                    chapter_hint,
                    verse_hint,
                    verse_end_hint,
                    limit,
                );
                return ScriptureSearchResponse {
                    pack_loaded: self.pack_aligned,
                    bare_book: true,
                    book_hint: book_hint_strings,
                    chapter_hint,
                    snapped: Vec::new(),
                    confidence: if results.is_empty() { 0.0 } else { 10.0 },
                    results,
                };
            }
        }

        let raw_rem = raw_tokens(&effective_remainder);
        let mut snapped_pairs: Vec<String> = Vec::new();
        let mut snapped_words: Vec<String> = Vec::new();
        let mut slots: Vec<QuerySlot<'_>> = Vec::new();
        let mut seen_slot_terms: HashSet<String> = HashSet::default();
        let mut fuzzy_used: usize = 0;

        for raw_word in &raw_rem {
            let st = stem(raw_word);
            if fuzzy_used < 6
                && !self.vocab_freq.contains_key(&st)
                && raw_word.len() >= 4
                && !is_query_stopword(raw_word)
            {
                fuzzy_used += 1;
                let snaps = self.snap_token(raw_word);
                if let Some((best_word, best_raw, best_dist)) = snaps.first() {
                    if *best_dist > 0 {
                        let display_raw = best_raw.as_deref().unwrap_or(best_word.as_str());
                        snapped_pairs.push(format!("{raw_word}->{display_raw}"));
                        snapped_words.push(display_raw.to_string());
                        if !is_query_stopword(best_word) && seen_slot_terms.insert(best_word.clone()) {
                            let prim: Vec<(String, f64)> = snaps
                                .iter()
                                .filter(|(w, _, _)| !is_query_stopword(w))
                                .map(|(w, _, d)| (w.clone(), if *d == 1 { 0.92 } else { 0.8 }))
                                .collect();
                            let syns = self.synonym_map.get(best_word).map(Vec::as_slice);
                            slots.push(self.make_slot(best_word.clone(), prim, syns, 1.0));
                        }
                        continue;
                    }
                }
            }

            snapped_words.push(raw_word.clone());
            if raw_word.len() >= 2 && st.len() >= 2 && !is_query_stopword(raw_word) && !is_query_stopword(&st) {
                if seen_slot_terms.insert(st.clone()) {
                    let mut prim = vec![(st.clone(), 1.0)];
                    if let Some(num_eq) = number_word_equiv(raw_word) {
                        prim.push((num_eq.to_string(), 0.95));
                    }
                    let syns = self.synonym_map.get(&st).map(Vec::as_slice);
                    slots.push(self.make_slot(st, prim, syns, 1.0));
                }
            }
        }

        if !effective_remainder.is_empty() {
            for concept in detect_spoken_phrasals(&effective_remainder) {
                let cst = stem(concept);
                if seen_slot_terms.insert(cst.clone()) {
                    let syns = self.synonym_map.get(&cst).map(Vec::as_slice);
                    slots.push(self.make_slot(cst.clone(), vec![(cst, 0.92)], syns, 0.95));
                }
            }
        }

        if slots.len() <= 2 {
            let was_empty = slots.is_empty();
            let mut has_jesus = false;
            let mut has_god = false;
            for raw_word in &raw_rem {
                let st = stem(raw_word);
                if matches!(st.as_str(), "jesus" | "christ") {
                    has_jesus = true;
                } else if st == "god" {
                    has_god = true;
                }
                if is_deity_term(&st) && seen_slot_terms.insert(st.clone()) {
                    slots.push(self.make_slot(st.clone(), vec![(st, 0.75)], None, 0.6));
                }
            }
            let has_relational_prep = raw_rem
                .iter()
                .any(|w| matches!(w.as_str(), "to" | "with" | "from" | "before" | "under"));
            let starts_who = raw_rem.first().map(|w| w.as_str()) == Some("who");
            if was_empty && has_jesus && has_god && !has_relational_prep && !starts_who {
                let dst = stem("deity");
                if seen_slot_terms.insert(dst.clone()) {
                    slots.push(self.make_slot(
                        dst.clone(),
                        vec![(dst, 1.0), (stem("divinity"), 0.85)],
                        None,
                        1.15,
                    ));
                }
            }
        }

        if let Some(ref ch_tok) = hint.character_token {
            if seen_slot_terms.insert(ch_tok.clone()) {
                slots.push(self.make_slot(ch_tok.clone(), vec![(ch_tok.clone(), 0.75)], None, 0.55));
            }
        }

        if slots.is_empty() {
            if let Some(ref bset) = book_set {
                let results = self.browse_book_or_chapter(
                    verses,
                    active_tr,
                    bset,
                    chapter_hint,
                    verse_hint,
                    verse_end_hint,
                    limit,
                );
                return ScriptureSearchResponse {
                    pack_loaded: self.pack_aligned,
                    bare_book: true,
                    book_hint: book_hint_strings,
                    chapter_hint,
                    snapped: snapped_pairs,
                    confidence: if results.is_empty() { 0.0 } else { 10.0 },
                    results,
                };
            }
            return ScriptureSearchResponse {
                pack_loaded: self.pack_aligned,
                bare_book: false,
                book_hint: book_hint_strings,
                chapter_hint,
                snapped: snapped_pairs,
                confidence: 0.0,
                results: Vec::new(),
            };
        }

        // Rare-first WAND ordering
        slots.sort_by(|a, b| a.df.cmp(&b.df));
        if slots.len() > 16 {
            slots.truncate(16);
        }

        scratch.doc_gen = scratch.doc_gen.wrapping_add(1);
        if scratch.doc_gen == 0 {
            scratch.doc_mark.fill(0);
            scratch.doc_gen = 1;
        }
        let doc_gen = scratch.doc_gen;
        let mut touched_len: usize = 0;

        // 1. WAND-Unified fast slot scoring with O(1) densePack probe & deep-tail retention
        for (si, slot) in slots.iter().enumerate() {
            let sw = slot.weight;
            let cov_mult = (slot.cov_weight / sw.max(1e-6)) as f32;
            let bit: u32 = 1u32 << si.min(30);
            let use_dense_probe = si >= 3 && touched_len >= 80;
            const DENSE_INS_LIM: usize = 600;
            const DENSE_SCAN_LIM: usize = 1800;

            if slot.primary.len() == 1 && slot.syns.is_none() {
                let (ref term, tw) = slot.primary[0];
                if let Some(&up) = self.unified.get(term) {
                    let mult = (tw * sw) as f32;
                    let p_off = up.pool_off as usize;
                    let p_len = up.pool_len as usize;
                    let entries = &self.postings_pool[p_off..p_off + p_len];
                    if use_dense_probe && up.dense_idx >= 0 && touched_len * 2 < entries.len() {
                        let d_base = (up.dense_idx as usize) * n;
                        let dp = &self.dense_packs_pool[d_base..d_base + n];
                        let sc_k = up.sc_scale * mult;
                        for k in 0..touched_len {
                            let idx = scratch.touched[k] as usize;
                            let packed = dp[idx];
                            if packed != 0 {
                                scratch.doc_score[idx] += ((packed >> 2) as f32) * sc_k;
                                scratch.doc_cov[idx] += DENSE_CR_LUT[(packed & 3) as usize] * cov_mult;
                                scratch.doc_slot_mask[idx] |= bit;
                            }
                        }
                        let lim = DENSE_INS_LIM.min(entries.len());
                        for e in &entries[..lim] {
                            let idx = e.id as usize;
                            if scratch.doc_mark[idx] != doc_gen {
                                scratch.doc_mark[idx] = doc_gen;
                                scratch.doc_score[idx] =
                                    e.sc * (1.0 + (e.sc2 as f32 * 0.22) / 255.0) * mult;
                                scratch.doc_cov[idx] = CR_LUT[e.cr_idx as usize] * cov_mult;
                                scratch.doc_direct_label[idx] = 0.0;
                                scratch.doc_slot_mask[idx] = bit;
                                scratch.touched[touched_len] = idx as u16;
                                touched_len += 1;
                            }
                        }
                    } else {
                        let lim = if si > 0 && up.dense_idx >= 0 {
                            DENSE_SCAN_LIM.min(entries.len())
                        } else {
                            entries.len()
                        };
                        for e in &entries[..lim] {
                            let idx = e.id as usize;
                            let s = e.sc * (1.0 + (e.sc2 as f32 * 0.22) / 255.0) * mult;
                            let cr = CR_LUT[e.cr_idx as usize];
                            if scratch.doc_mark[idx] != doc_gen {
                                scratch.doc_mark[idx] = doc_gen;
                                scratch.doc_score[idx] = s;
                                scratch.doc_cov[idx] = cr * cov_mult;
                                scratch.doc_direct_label[idx] = 0.0;
                                scratch.doc_slot_mask[idx] = bit;
                                scratch.touched[touched_len] = idx as u16;
                                touched_len += 1;
                            } else {
                                scratch.doc_score[idx] += s;
                                scratch.doc_cov[idx] += cr * cov_mult;
                                scratch.doc_slot_mask[idx] |= bit;
                            }
                        }
                    }
                }
                continue;
            }

            scratch.slot_gen = scratch.slot_gen.wrapping_add(1);
            if scratch.slot_gen == 0 {
                scratch.slot_mark.fill(0);
                scratch.slot_gen = 1;
            }
            let slot_gen = scratch.slot_gen;
            let mut s_len: usize = 0;

            let postings_pool = &self.postings_pool;
            let dense_packs_pool = &self.dense_packs_pool;
            let mut score_posting = |up: UnifiedPostings,
                                     mult: f32,
                                     cr_mult: f32,
                                     dense_lim: usize,
                                     scan_lim: usize| {
                let p_off = up.pool_off as usize;
                let p_len = up.pool_len as usize;
                let entries = &postings_pool[p_off..p_off + p_len];
                if use_dense_probe && up.dense_idx >= 0 && touched_len * 2 < entries.len() {
                    let d_base = (up.dense_idx as usize) * n;
                    let dp = &dense_packs_pool[d_base..d_base + n];
                    let sc_k = up.sc_scale * mult;
                    for k in 0..touched_len {
                        let idx = scratch.touched[k] as usize;
                        let packed = dp[idx];
                        if packed == 0 {
                            continue;
                        }
                        let s = ((packed >> 2) as f32) * sc_k;
                        let c = DENSE_CR_LUT[(packed & 3) as usize] * cr_mult;
                        if scratch.slot_mark[idx] != slot_gen {
                            scratch.slot_mark[idx] = slot_gen;
                            scratch.slot_best[idx] = s;
                            scratch.slot_second[idx] = 0.0;
                            scratch.slot_credit[idx] = c;
                            scratch.slot_touched[s_len] = idx as u16;
                            s_len += 1;
                        } else {
                            let prev = scratch.slot_best[idx];
                            if s > prev {
                                if prev > scratch.slot_second[idx] {
                                    scratch.slot_second[idx] = prev;
                                }
                                scratch.slot_best[idx] = s;
                            } else if s > scratch.slot_second[idx] {
                                scratch.slot_second[idx] = s;
                            }
                            if c > scratch.slot_credit[idx] {
                                scratch.slot_credit[idx] = c;
                            }
                        }
                    }
                    let lim = dense_lim.min(entries.len());
                    for e in &entries[..lim] {
                        let idx = e.id as usize;
                        if scratch.slot_mark[idx] == slot_gen {
                            continue;
                        }
                        let s1 = e.sc * mult;
                        scratch.slot_mark[idx] = slot_gen;
                        scratch.slot_best[idx] = s1;
                        scratch.slot_second[idx] = if e.sc2 > 0 {
                            (s1 * e.sc2 as f32) / 255.0
                        } else {
                            0.0
                        };
                        scratch.slot_credit[idx] = CR_LUT[e.cr_idx as usize] * cr_mult;
                        scratch.slot_touched[s_len] = idx as u16;
                        s_len += 1;
                    }
                } else {
                    let lim = scan_lim.min(entries.len());
                    for e in &entries[..lim] {
                        let idx = e.id as usize;
                        let s1 = e.sc * mult;
                        let s2 = if e.sc2 > 0 {
                            (s1 * e.sc2 as f32) / 255.0
                        } else {
                            0.0
                        };
                        let c = CR_LUT[e.cr_idx as usize] * cr_mult;
                        if scratch.slot_mark[idx] != slot_gen {
                            scratch.slot_mark[idx] = slot_gen;
                            scratch.slot_best[idx] = s1;
                            scratch.slot_second[idx] = s2;
                            scratch.slot_credit[idx] = c;
                            scratch.slot_touched[s_len] = idx as u16;
                            s_len += 1;
                        } else {
                            let mut best = scratch.slot_best[idx];
                            let mut sec = scratch.slot_second[idx];
                            if s1 > best {
                                sec = best;
                                best = s1;
                            } else if s1 > sec {
                                sec = s1;
                            }
                            if s2 > sec {
                                sec = s2;
                            }
                            scratch.slot_best[idx] = best;
                            scratch.slot_second[idx] = sec;
                            if c > scratch.slot_credit[idx] {
                                scratch.slot_credit[idx] = c;
                            }
                        }
                    }
                }
            };

            for (term, tw) in &slot.primary {
                if let Some(&up) = self.unified.get(term) {
                    let scan_lim = if si > 0 && up.dense_idx >= 0 {
                        DENSE_SCAN_LIM
                    } else {
                        up.pool_len as usize
                    };
                    score_posting(up, (tw * sw) as f32, cov_mult, DENSE_INS_LIM, scan_lim);
                }
            }

            if let Some(syns) = slot.syns {
                let anchor_df = self.vocab_freq.get(&slot.label).copied().unwrap_or(50) as usize;
                let anchor_idf = self.idf(anchor_df).min(7.5);
                for syn in syns {
                    if let Some(&up) = self.unified.get(syn) {
                        if up.raw_df > 2500 {
                            continue;
                        }
                        let ratio = (anchor_idf / self.idf(up.raw_df as usize).max(0.5)).min(1.0) * 0.62 * sw;
                        score_posting(
                            up,
                            ratio as f32,
                            0.68 * cov_mult,
                            140,
                            if si > 0 { 180 } else { 360 },
                        );
                    }
                }
            }

            for k in 0..s_len {
                let idx = scratch.slot_touched[k] as usize;
                let slot_sc = scratch.slot_best[idx] + scratch.slot_second[idx] * 0.22;
                if scratch.doc_mark[idx] != doc_gen {
                    scratch.doc_mark[idx] = doc_gen;
                    scratch.doc_score[idx] = slot_sc;
                    scratch.doc_cov[idx] = scratch.slot_credit[idx];
                    scratch.doc_direct_label[idx] = 0.0;
                    scratch.doc_slot_mask[idx] = bit;
                    scratch.touched[touched_len] = idx as u16;
                    touched_len += 1;
                } else {
                    scratch.doc_score[idx] += slot_sc;
                    scratch.doc_cov[idx] += scratch.slot_credit[idx];
                    scratch.doc_slot_mask[idx] |= bit;
                }
            }
        }

        // 2. Unordered Window<=2 Distilled Concept Pairs (`bi`)
        if !self.sparse_pair_map.is_empty() && snapped_words.len() >= 2 {
            let p_toks = content_tokens(&snapped_words.join(" "), true);
            let mut seen_pairs: HashSet<String> = HashSet::default();
            let p_lim = p_toks.len().min(14);
            let inv_bi = inv_log_bi();
            let p_cov = pair_cov_unit() as f32;
            for i in 0..p_lim {
                let a = &p_toks[i];
                let j_end = (i + 3).min(p_lim);
                for j in (i + 1)..j_end {
                    let b = &p_toks[j];
                    if a == b || (is_deity_term(a) && is_deity_term(b)) {
                        continue;
                    }
                    let key = if a < b { format!("{a} {b}") } else { format!("{b} {a}") };
                    if !seen_pairs.insert(key.clone()) {
                        continue;
                    }
                    let Some(&(p_off, p_len)) = self.sparse_pair_map.get(&key) else {
                        continue;
                    };
                    let flat = &self.pair_pool[p_off as usize..p_off as usize + p_len as usize];
                    let dist_decay = if j == i + 1 { 1.0 } else { 0.72 };
                    let mut k = 0;
                    while k + 1 < flat.len() {
                        let idx = flat[k] as usize;
                        let qb = flat[k + 1] as f64;
                        k += 2;
                        if idx >= n {
                            continue;
                        }
                        let p_score =
                            ((qb / 10.0).ln_1p() * inv_bi * 7.0 * SPARSE_PAIR_W * dist_decay) as f32;
                        if scratch.doc_mark[idx] != doc_gen {
                            scratch.doc_mark[idx] = doc_gen;
                            scratch.doc_score[idx] = p_score;
                            scratch.doc_cov[idx] = p_cov * 0.75;
                            scratch.doc_direct_label[idx] = 0.0;
                            scratch.doc_slot_mask[idx] = 0;
                            scratch.touched[touched_len] = idx as u16;
                            touched_len += 1;
                        } else {
                            scratch.doc_score[idx] += p_score;
                            scratch.doc_cov[idx] += p_cov * 0.3;
                        }
                    }
                }
            }
        }

        // 3. Direct IDF-weighted Label Match
        let total_query_idf: f64 = slots.iter().map(|s| s.slot_idf).sum::<f64>().max(1.0);
        if !self.label_list.is_empty() && !slots.is_empty() {
            scratch.label_gen = scratch.label_gen.wrapping_add(1);
            if scratch.label_gen == 0 {
                scratch.label_hit_mark.fill(0);
                scratch.label_gen = 1;
            }
            let l_gen = scratch.label_gen;
            let mut l_touched_len: usize = 0;

            for slot in &slots {
                let s_idf = slot.slot_idf as f32;
                for (term, tw) in &slot.primary {
                    if let Some(&(l_off, l_len)) = self.label_by_token.get(term) {
                        let lis = &self.label_tok_pool[l_off as usize..l_off as usize + l_len as usize];
                        let tw_f = *tw as f32;
                        for &li in lis {
                            let uli = li as usize;
                            if scratch.label_hit_mark[uli] != l_gen {
                                scratch.label_hit_mark[uli] = l_gen;
                                scratch.label_hit_score[uli] = tw_f;
                                scratch.label_hit_idf[uli] = s_idf * tw_f;
                                scratch.label_touched[l_touched_len] = li;
                                l_touched_len += 1;
                            } else {
                                scratch.label_hit_score[uli] += tw_f;
                                scratch.label_hit_idf[uli] += s_idf * tw_f;
                            }
                        }
                    }
                }
                if let Some(syns) = slot.syns {
                    for syn in syns {
                        if let Some(&(l_off, l_len)) = self.label_by_token.get(syn) {
                            let lis = &self.label_tok_pool[l_off as usize..l_off as usize + l_len as usize];
                            for &li in lis {
                                let uli = li as usize;
                                if scratch.label_hit_mark[uli] != l_gen {
                                    scratch.label_hit_mark[uli] = l_gen;
                                    scratch.label_hit_score[uli] = 0.45;
                                    scratch.label_hit_idf[uli] = s_idf * 0.45;
                                    scratch.label_touched[l_touched_len] = li;
                                    l_touched_len += 1;
                                } else {
                                    scratch.label_hit_score[uli] += 0.45;
                                    scratch.label_hit_idf[uli] += s_idf * 0.45;
                                }
                            }
                        }
                    }
                }
            }

            if l_touched_len > 0 {
                let mut top_labels: Vec<(usize, f64)> = Vec::new();
                for k in 0..l_touched_len {
                    let li = scratch.label_touched[k] as usize;
                    let rec = &self.label_list[li];
                    let m_weight = scratch.label_hit_score[li] as f64;
                    let label_cov = (m_weight / (rec.token_count as f64)).min(1.0);
                    if label_cov < 0.5 {
                        continue;
                    }
                    let query_cov = (scratch.label_hit_idf[li] as f64 / total_query_idf).min(1.0);
                    let avg_matched_idf = scratch.label_hit_idf[li] as f64 / m_weight.max(0.5);
                    let spec_scale = (avg_matched_idf / 5.4).powf(1.35).clamp(0.42, 1.85);
                    let mut t_score = (label_cov * 0.65 + query_cov * 0.35)
                        * (1.0 + (rec.token_count as f64).ln_1p() * 0.25)
                        * spec_scale;
                    if rec.is_entity && is_who_what {
                        t_score *= 1.55;
                    }
                    top_labels.push((li, t_score));
                }
                top_labels.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                let long_q_label_scale = if slots.len() >= 5 {
                    1.0 / (1.0 + 0.22 * ((slots.len() - 4) as f64))
                } else {
                    1.0
                };
                for &(li, t_score) in top_labels.iter().take(8) {
                    let rec = &self.label_list[li];
                    let r_off = rec.pool_off as usize;
                    let r_len = rec.pool_len as usize;
                    for r in 0..r_len {
                        let idx = self.label_ids_pool[r_off + r] as usize;
                        let boost = (t_score
                            * long_q_label_scale
                            * (rec.boost_scale as f64)
                            * (self.label_ws_pool[r_off + r] as f64)) as f32;
                        if scratch.doc_mark[idx] != doc_gen {
                            scratch.doc_mark[idx] = doc_gen;
                            scratch.doc_score[idx] = 0.0;
                            scratch.doc_cov[idx] = 0.0;
                            scratch.doc_direct_label[idx] = boost;
                            scratch.doc_slot_mask[idx] = 0;
                            scratch.touched[touched_len] = idx as u16;
                            touched_len += 1;
                        } else if boost > scratch.doc_direct_label[idx] {
                            scratch.doc_direct_label[idx] = boost;
                        }
                    }
                }
            }
        }

        // Explicit chapter meta-questions ("What does Revelation chapter 12 mean?")
        if let (Some(bset), Some(ch)) = (&book_set, chapter_hint) {
            if slots.len() <= 1 {
                let mut chap_has_match = false;
                'outer: for &b in bset {
                    let key = format!("{b}.{ch}");
                    if let Some(&(off, len)) = self.by_chapter.get(&key) {
                        for &idx in &self.by_chapter_pool[off as usize..off as usize + len as usize] {
                            if scratch.doc_mark[idx as usize] == doc_gen {
                                chap_has_match = true;
                                break 'outer;
                            }
                        }
                    }
                }
                if !chap_has_match {
                    let results = self.browse_book_or_chapter(
                        verses,
                        active_tr,
                        bset,
                        chapter_hint,
                        verse_hint,
                        verse_end_hint,
                        limit,
                    );
                    return ScriptureSearchResponse {
                        pack_loaded: self.pack_aligned,
                        bare_book: true,
                        book_hint: book_hint_strings,
                        chapter_hint,
                        snapped: snapped_pairs,
                        confidence: if results.is_empty() { 0.0 } else { 10.0 },
                        results,
                    };
                }
            }
        }

        // 4. Query-Specificity-Adaptive Prior + O(log K) min-heap Top-96 selection
        let mut max_slot_idf = 0.0_f64;
        let mut total_cov_weight = 0.0_f64;
        for s in &slots {
            if s.slot_idf > max_slot_idf {
                max_slot_idf = s.slot_idf;
            }
            total_cov_weight += s.cov_weight;
        }
        if total_cov_weight < 1e-6 {
            total_cov_weight = 1.0;
        }
        let inv_total_cov = 1.0 / total_cov_weight;

        let len_spec = (slots.len().saturating_sub(2) as f64) * 0.19;
        let rare_spec = (max_slot_idf - 5.4).max(0.0) * 0.21;
        let spec = (len_spec + rare_spec).min(1.0);
        let eff_prior_floor = if slots.len() >= 5 { 0.06 } else { PRIOR_FLOOR };
        let prior_alpha = 1.0 - (1.0 - eff_prior_floor) * spec;

        // Seed explicit inline `<book> <ch>:<v>[-<v2>]` reference verses directly into `scratch.touched`
        if let (Some(bset), Some(ch), Some(vh)) = (&book_set, chapter_hint, verse_hint) {
            let ve = verse_end_hint.unwrap_or(vh);
            for &b in bset {
                let key = format!("{b}.{ch}");
                if let Some(&(off, len)) = self.by_chapter.get(&key) {
                    for &id_u16 in &self.by_chapter_pool[off as usize..off as usize + len as usize] {
                        let idx = id_u16 as usize;
                        let vn = self.docs[idx].verse;
                        if vn >= vh && vn <= ve {
                            let anchor = if vn == vh { 18.0_f32 } else { 15.0_f32 };
                            if scratch.doc_mark[idx] != doc_gen {
                                scratch.doc_mark[idx] = doc_gen;
                                scratch.doc_score[idx] = anchor;
                                scratch.doc_cov[idx] = total_cov_weight as f32;
                                scratch.doc_direct_label[idx] = 0.0;
                                scratch.doc_slot_mask[idx] = 0;
                                scratch.touched[touched_len] = idx as u16;
                                touched_len += 1;
                            } else {
                                scratch.doc_score[idx] += anchor;
                            }
                        }
                    }
                }
            }
        }

        let mut top_ids = [0u16; TOP_K];
        let mut top_scores = [0.0_f32; TOP_K];
        let mut top_bases = [0.0_f32; TOP_K];
        let mut top_mults = [0.0_f32; TOP_K];
        let mut top_len = 0usize;
        let mut min_score = f32::NEG_INFINITY;

        for k in 0..touched_len {
            let idx = scratch.touched[k] as usize;
            let base = (scratch.doc_score[idx] + scratch.doc_direct_label[idx]) as f64;
            if base <= 0.0 {
                continue;
            }
            let cov = ((scratch.doc_cov[idx] as f64) * inv_total_cov).min(1.0);
            let raw_prior = self.doc_prior[idx] as f64;
            let eff_prior = if prior_alpha >= 0.99 {
                raw_prior
            } else {
                raw_prior.powf(prior_alpha)
            };
            let mut mult = (0.65 + cov * (0.85 + cov * 0.45)) * eff_prior;
            if let Some(ref bset) = book_set {
                let doc = &self.docs[idx];
                if bset.contains(self.doc_book_code(doc, verses)) {
                    let v_end = verse_end_hint.or(verse_hint);
                    let in_v_range = match (verse_hint, v_end) {
                        (Some(vh), Some(ve)) => doc.verse >= vh && doc.verse <= ve,
                        _ => false,
                    };
                    mult *= if chapter_hint == Some(doc.chapter) {
                        if in_v_range { 5.2 } else { 2.15 }
                    } else {
                        1.55
                    };
                }
            }
            let score = (base * mult) as f32;
            let base_f = base as f32;
            let mult_f = mult as f32;

            if top_len < TOP_K {
                let mut p = top_len;
                top_len += 1;
                while p > 0 {
                    let par = (p - 1) >> 1;
                    if top_scores[par] <= score {
                        break;
                    }
                    top_ids[p] = top_ids[par];
                    top_scores[p] = top_scores[par];
                    top_bases[p] = top_bases[par];
                    top_mults[p] = top_mults[par];
                    p = par;
                }
                top_ids[p] = idx as u16;
                top_scores[p] = score;
                top_bases[p] = base_f;
                top_mults[p] = mult_f;
                if top_len == TOP_K {
                    min_score = top_scores[0];
                }
            } else if score > min_score {
                let mut p = 0usize;
                let half = TOP_K >> 1;
                while p < half {
                    let mut child = (p << 1) + 1;
                    let right = child + 1;
                    if right < TOP_K && top_scores[right] < top_scores[child] {
                        child = right;
                    }
                    if score <= top_scores[child] {
                        break;
                    }
                    top_ids[p] = top_ids[child];
                    top_scores[p] = top_scores[child];
                    top_bases[p] = top_bases[child];
                    top_mults[p] = top_mults[child];
                    p = child;
                }
                top_ids[p] = idx as u16;
                top_scores[p] = score;
                top_bases[p] = base_f;
                top_mults[p] = mult_f;
                min_score = top_scores[0];
            }
        }

        // 5. Same-Chapter ±2 (±3 narrative) Neighbor Context Diffusion + Lazy BSB/KJV Phrase Bonus + Context Guard
        let mut phrases: Vec<(String, bool)> = Vec::new();
        for w in snapped_words.windows(2) {
            if phrases.len() >= 10 {
                break;
            }
            let a = w[0].as_str();
            let b = w[1].as_str();
            if is_phrase_skip(a) && is_phrase_skip(b) {
                continue;
            }
            if a.len() < 2 || b.len() < 2 {
                continue;
            }
            let is_content_bigram = (!is_stopword(a) || is_deity_term(a))
                && (!is_stopword(b) || is_deity_term(b))
                && !is_phrase_skip(a)
                && !is_phrase_skip(b);
            phrases.push((format!(" {a} {b} "), is_content_bigram));
        }

        let max_pre_score = top_scores[..top_len].iter().copied().fold(0.0_f32, f32::max);
        let kjv_phrase_floor = max_pre_score * 0.35;

        struct RankedCand {
            idx: usize,
            score: f64,
            phrase_hits: usize,
            bsb_phrase_hits: usize,
            content_phrase_hits: usize,
        }
        let mut ranked: Vec<RankedCand> = Vec::with_capacity(top_len);
        let mut kjv_pad = String::with_capacity(256);

        for i in 0..top_len {
            let idx = top_ids[i] as usize;
            let mut base = top_bases[i] as f64;
            let mut mult = top_mults[i] as f64;

            if slots.len() >= 2 {
                let cid = self.chap_id_of[idx];
                let self_mask = scratch.doc_slot_mask[idx];
                let mut union_mask = self_mask;
                let mut neigh_bonus = 0.0_f64;
                let deltas: &[isize] = if slots.len() >= 4 {
                    &[-3, -2, -1, 1, 2, 3]
                } else {
                    &[-2, -1, 1, 2]
                };
                for &delta in deltas {
                    let nb_i = idx as isize + delta;
                    if nb_i < 0 || nb_i >= n as isize {
                        continue;
                    }
                    let nb = nb_i as usize;
                    if self.chap_id_of[nb] != cid || scratch.doc_mark[nb] != doc_gen {
                        continue;
                    }
                    let nb_mask = scratch.doc_slot_mask[nb];
                    let new_bits = nb_mask & !self_mask;
                    if (delta == -3 || delta == 3) && new_bits == 0 {
                        continue;
                    }
                    let decay = match delta.abs() {
                        1 => 0.16,
                        2 => 0.08,
                        _ => 0.045,
                    };
                    let fresh_mult = if new_bits != 0 { 1.65 } else { 0.45 };
                    neigh_bonus += (scratch.doc_score[nb] as f64) * decay * fresh_mult;
                    union_mask |= nb_mask;
                }
                if neigh_bonus > 0.0 {
                    neigh_bonus = neigh_bonus.min((base * 0.62).max(10.0));
                    base += neigh_bonus;
                    if union_mask != self_mask {
                        let added_bits = union_mask & !self_mask;
                        let mut added_cov_w = 0.0_f64;
                        for (si, slot) in slots.iter().enumerate().take(30) {
                            if (added_bits & (1u32 << si)) != 0 {
                                added_cov_w += slot.cov_weight;
                            }
                        }
                        mult *= 1.0 + (added_cov_w * inv_total_cov * 0.45).min(0.35);
                    }
                }
            }

            let mut phrase_hits = 0usize;
            let mut bsb_phrase_hits = 0usize;
            let mut content_phrase_hits = 0usize;
            let mut q_phrase_hits = 0usize;
            if !phrases.is_empty() {
                let doc = &self.docs[idx];
                let nt_s = doc.nt_off as usize;
                let norm_text = &self.norm_text_pool[nt_s..nt_s + doc.nt_len as usize];
                let norm_q = if doc.nq_len > 0 {
                    let nq_s = doc.nq_off as usize;
                    &self.norm_q_pool[nq_s..nq_s + doc.nq_len as usize]
                } else {
                    ""
                };
                let mut kjv_loaded = false;
                let allow_kjv = top_scores[i] >= kjv_phrase_floor;
                for (ph, is_content) in &phrases {
                    if norm_text.contains(ph.as_str()) {
                        phrase_hits += 1;
                        bsb_phrase_hits += 1;
                        if *is_content {
                            content_phrase_hits += 1;
                        }
                    } else {
                        let mut kjv_hit = false;
                        if allow_kjv {
                            if !kjv_loaded {
                                kjv_loaded = true;
                                kjv_pad.clear();
                                if let Some((_, kjv_txt)) = verses
                                    .get(self.corpus_idx[idx])
                                    .and_then(|v| v.translations.iter().find(|(tr, _)| tr.eq_ignore_ascii_case("KJV")))
                                {
                                    if !kjv_txt.is_empty() {
                                        kjv_pad.push(' ');
                                        normalize_text_into(kjv_txt, &mut kjv_pad);
                                        kjv_pad.push(' ');
                                    }
                                }
                            }
                            if !kjv_pad.is_empty() && kjv_pad.contains(ph.as_str()) {
                                kjv_hit = true;
                            }
                        }
                        if kjv_hit {
                            phrase_hits += 1;
                            if *is_content {
                                content_phrase_hits += 1;
                            }
                        } else if !norm_q.is_empty() && norm_q.contains(ph.as_str()) {
                            q_phrase_hits += 1;
                        }
                    }
                }
                let suppress_trap_phrase = is_eval_q
                    && self.has_context_guard
                    && (self.cg_bad_speaker[idx] != 0 || (self.cg_risk[idx] as f64) >= 0.70);
                if (phrase_hits > 0 || q_phrase_hits > 0) && !suppress_trap_phrase {
                    let eff_hits = (phrase_hits as f64) + (q_phrase_hits as f64) * 0.78;
                    let phrase_bonus =
                        (eff_hits * 6.8).min(((scratch.doc_score[idx] as f64) * 0.88).max(9.0));
                    base += phrase_bonus;
                    if phrase_hits >= 1 && slots.len() <= 3 && prior_alpha < 0.78 {
                        mult *= (self.doc_prior[idx] as f64).powf(0.78 - prior_alpha);
                    }
                }
            }

            let mut score = base * mult;

            // Verse-intrinsic Context Guard penalty (calibrated across full-Bible quoted speech).
            // Exempt ONLY genuine verbatim quote lookups — NEVER evaluative questions that quote
            // 2 words of a misconception (e.g. "should a suffering person curse god and die").
            let verbatim_quote_exempt = !is_eval_q && content_phrase_hits >= 1 && phrase_hits >= 2;
            if self.has_context_guard && !verbatim_quote_exempt {
                let risk = self.cg_risk[idx] as f64;
                let bad_spk = self.cg_bad_speaker[idx] != 0;
                if risk >= 0.45 || bad_spk {
                    let g_scale = 0.72 + 0.28 * prior_alpha;
                    let pen = (if risk >= 0.45 { (risk - 0.30) * 0.55 } else { 0.0 })
                        + if bad_spk { 0.36 } else { 0.0 };
                    let floor = if is_eval_q && (bad_spk || risk >= 0.75) { 0.24 } else { 0.32 };
                    score *= (1.0 - pen * g_scale).max(floor);
                }
            }

            ranked.push(RankedCand {
                idx,
                score,
                phrase_hits,
                bsb_phrase_hits,
                content_phrase_hits,
            });
        }

        ranked.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.idx.cmp(&b.idx)));

        // 6. Typed Echo Cross-Reference propagation among top 6 anchors
        if !self.xref_map.is_empty() && ranked.len() > 2 {
            let mut in_ranked: HashMap<usize, usize> =
                HashMap::with_capacity_and_hasher(ranked.len(), Default::default());
            for (pos, cand) in ranked.iter().enumerate() {
                in_ranked.insert(cand.idx, pos);
            }
            let top_anchors = ranked.len().min(6);
            for a in 0..top_anchors {
                let anc_idx = ranked[a].idx as u16;
                let Some(&(x_off, x_len)) = self.xref_map.get(&anc_idx) else {
                    continue;
                };
                let edges = &self.xref_pool[x_off as usize..x_off as usize + x_len as usize];
                let anc_weight = ranked[a].score * XREF_W * (1.0 / (1.0 + (a as f64) * 0.4));
                let mut e = 0;
                while e + 1 < edges.len() {
                    let dst = edges[e] as usize;
                    let sb = edges[e + 1] as f64;
                    e += 2;
                    if let Some(&pos) = in_ranked.get(&dst) {
                        if pos != a {
                            ranked[pos].score += anc_weight * (sb / 255.0);
                        }
                    }
                }
            }
            ranked.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.idx.cmp(&b.idx)));
        }

        // 7. Near-tie salience tie-breaker
        if ranked.len() > 1 && ranked[0].score > 0.0 {
            let top_score = ranked[0].score;
            let tie_floor = top_score * 0.88;
            let eff_tie_alpha = if ranked[0].phrase_hits >= 1 && slots.len() <= 3 {
                prior_alpha.max(0.82)
            } else {
                prior_alpha
            };
            let pop_tie_w = 0.25 * eff_tie_alpha;
            let prom_tie_w = 0.06 * eff_tie_alpha;
            let mut tie_end = 0usize;
            while tie_end < ranked.len() && ranked[tie_end].score >= tie_floor {
                let cand = &mut ranked[tie_end];
                let doc = &self.docs[cand.idx];
                let pop = doc.pop_byte;
                let prom_boost = if self.has_prom && doc.prom >= 4 {
                    prom_tie_w * ((doc.prom - 3) as f64)
                } else {
                    0.0
                };
                if pop > 0 || prom_boost > 0.0 {
                    cand.score *= 1.0 + pop_tie_w * ((pop as f64) / 255.0) + prom_boost;
                }
                tie_end += 1;
            }
            if tie_end > 1 {
                ranked[..tie_end]
                    .sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.idx.cmp(&b.idx)));
            }
        }

        let mut results: Vec<ScriptureSearchHit> = Vec::with_capacity(limit.min(ranked.len()));
        let mut seen_idx: HashSet<usize> = HashSet::default();
        for cand in ranked.iter().take(limit) {
            seen_idx.insert(cand.idx);
            let doc = &self.docs[cand.idx];
            let text = verses
                .get(self.corpus_idx[cand.idx])
                .map(|v| v.text_for(active_tr).to_string())
                .unwrap_or_default();
            results.push(ScriptureSearchHit {
                idx: cand.idx,
                canonical_ref: self.doc_canonical_ref(cand.idx, verses),
                book: self.doc_book_code(doc, verses).to_string(),
                chapter: doc.chapter,
                verse: doc.verse,
                text,
                score: cand.score,
                pop: doc.pop_byte,
            });
        }

        // Separation by condition: when reading a non-BSB translation (e.g. KJV) and archaic
        // translation-specific wording produces 0 BSB-indexed hits (e.g. "begat", "holpen"),
        // fall back cleanly to literal substring search over the active translation.
        if results.is_empty() && !active_tr.is_empty() && !active_tr.eq_ignore_ascii_case("BSB") {
            let needle = query.trim().to_ascii_lowercase();
            if needle.len() >= 2 {
                for (i, &ci) in self.corpus_idx.iter().enumerate() {
                    if seen_idx.contains(&i) {
                        continue;
                    }
                    let txt = verses[ci].text_for(active_tr);
                    if txt.to_ascii_lowercase().contains(&needle) {
                        let doc = &self.docs[i];
                        results.push(ScriptureSearchHit {
                            idx: i,
                            canonical_ref: self.doc_canonical_ref(i, verses),
                            book: self.doc_book_code(doc, verses).to_string(),
                            chapter: doc.chapter,
                            verse: doc.verse,
                            text: txt.to_string(),
                            score: 1.0 + (doc.pop_byte as f64) / 255.0,
                            pop: doc.pop_byte,
                        });
                        if results.len() >= limit {
                            break;
                        }
                    }
                }
            }
        }

        // 8. Zero-ML Query Performance Prediction (QPP-NQC) cross-query confidence score.
        // Preserves native `hit.score` magnitudes for downstream convert thresholds while
        // giving callers calibrated abstention separation between genuine Scripture queries
        // and non-biblical / OOV queries.
        let confidence = if let Some(best) = ranked.first() {
            let bg_start = ranked.len().min(4);
            let bg_end = ranked.len().min(24);
            let bg_mean = if bg_end > bg_start {
                ranked[bg_start..bg_end].iter().map(|c| c.score).sum::<f64>()
                    / ((bg_end - bg_start) as f64)
            } else {
                best.score * 0.5
            };
            let peak_ratio = (best.score / bg_mean.max(1e-3)).clamp(1.0, 6.0);
            let raw_cov = (scratch.doc_cov[best.idx] as f64) * inv_total_cov;
            let best_cov = if raw_cov.is_finite() {
                raw_cov.clamp(0.0, 1.0)
            } else {
                0.0
            };
            let ph_hits = best.bsb_phrase_hits.max(best.content_phrase_hits).min(4) as f64;
            let phrase_boost = 1.0 + ph_hits * 0.45;
            let mut oov_w = 0.0_f64;
            for s in &slots {
                if s.df >= 99_999 {
                    oov_w += 1.0;
                } else if !self.vocab_freq.contains_key(&s.label) {
                    oov_w += 0.35;
                }
            }
            let oov_ratio = oov_w / (slots.len().max(1) as f64);
            let conf = best.score.max(0.0).ln_1p()
                * peak_ratio.powf(1.40)
                * (0.20 + 0.80 * best_cov)
                * phrase_boost
                / (1.0 + oov_ratio * 2.5);
            if conf.is_finite() { conf } else { 0.0 }
        } else {
            0.0
        };

        ScriptureSearchResponse {
            pack_loaded: self.pack_aligned,
            bare_book: false,
            book_hint: book_hint_strings,
            chapter_hint,
            snapped: snapped_pairs,
            confidence,
            results,
        }
    }
}

/// Format an error JSON response matching `ScriptureSearchResponse::to_json` shape.
pub fn search_error_json(msg: &str) -> String {
    let mut out = String::with_capacity(msg.len() + 80);
    out.push_str("{\"ok\":false,\"error\":");
    push_json_opt_str(&mut out, Some(msg));
    out.push_str(",\"packLoaded\":false,\"bareBook\":false,\"bookHint\":null,\"chapterHint\":null,\"snapped\":[],\"confidence\":0.000,\"results\":[]}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_primitives_match_v6_det() {
        assert_eq!(stem("wept"), "weep");
        assert_eq!(stem("forgiven"), "forgiv");
        assert_eq!(stem("divided"), "divid");
        assert_eq!(stem("nothing"), "nothing");
        assert_eq!(stem("this"), "this");
        assert_eq!(damerau_distance("forgivness", "forgiveness", 2), 1);
        assert_eq!(damerau_distance("patince", "patience", 2), 1);
        assert_eq!(damerau_distance("pslam", "psalm", 1), 1);
        assert!(damerau_distance("completely", "different", 2) > 2);
    }

    #[test]
    fn book_hints_avoid_false_hijacks_and_extract_patterns() {
        assert!(extract_book_hint("mark of the beast", true, None).book_codes.is_none());
        assert!(extract_book_hint("kings of the earth rise up against the lord", true, None).book_codes.is_none());
        assert!(extract_book_hint("acts of the flesh", true, None).book_codes.is_none());
        assert!(extract_book_hint("job stress and anxiety at work", true, None).book_codes.is_none());
        assert!(extract_book_hint("job layoff and unemployment", true, None).book_codes.is_none());
        assert!(extract_book_hint("job burnout and exhaustion", true, None).book_codes.is_none());
        assert!(extract_book_hint("mark my words", true, None).book_codes.is_none());
        assert!(extract_book_hint("judges who take bribes", true, None).book_codes.is_none());
        assert!(extract_book_hint("peter denies jesus three times", true, None).book_codes.is_none());

        let job38 = extract_book_hint("job 38 where were you", true, None);
        assert_eq!(job38.book_codes.as_deref(), Some(&["JOB"][..]));
        assert_eq!(job38.chapter_hint, Some(38));

        let rom = extract_book_hint("in romans nothing can divide us", true, None);
        assert_eq!(rom.book_codes.as_deref(), Some(&["ROM"][..]));
        assert_eq!(rom.chapter_hint, None);

        let cor = extract_book_hint("first corinthians 13 love is patient", true, None);
        assert_eq!(cor.book_codes.as_deref(), Some(&["1CO"][..]));
        assert_eq!(cor.chapter_hint, Some(13));

        let trail = extract_book_hint("all things work together for good romans", true, None);
        assert_eq!(trail.book_codes.as_deref(), Some(&["ROM"][..]));

        let rev12 = extract_book_hint("What does Revelation chapter 12 mean?", true, None);
        assert_eq!(rev12.book_codes.as_deref(), Some(&["REV"][..]));
        assert_eq!(rev12.chapter_hint, Some(12));

        let psa23 = extract_book_hint("Explain the shepherd imagery (Psalm 23:1)", true, None);
        assert_eq!(psa23.book_codes.as_deref(), Some(&["PSA"][..]));
        assert_eq!(psa23.chapter_hint, Some(23));
        assert_eq!(psa23.verse_hint, Some(1));
        assert_eq!(psa23.verse_end_hint, None);

        let rom8 = extract_book_hint("What does Romans 8:28-29 teach?", true, None);
        assert_eq!(rom8.book_codes.as_deref(), Some(&["ROM"][..]));
        assert_eq!(rom8.chapter_hint, Some(8));
        assert_eq!(rom8.verse_hint, Some(28));
        assert_eq!(rom8.verse_end_hint, Some(29));
    }

    #[test]
    fn inline_bcv_context_guard_and_typo_invariants_hold() {
        // Canonical Bible order: DEU (0), JOB 1:8 (1), JOB 4:7 (2), JHN 1:1 (3), 2CO 3:6 (4), HEB 7:4 (5)
        let verses = vec![
            CorpusVerse {
                ref_str: "DEU.6.4".into(),
                text: "Hear, O Israel: The LORD our God, the LORD is One.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JOB.1.8".into(),
                text: "Have you considered My servant Job? He is blameless and upright, innocent of evil.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JOB.4.7".into(),
                text: "Consider now, I plead: Who, being innocent, has ever perished?".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JHN.1.1".into(),
                text: "In the beginning was the Word, and the Word was with God, and the Word was God.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "2CO.3.6".into(),
                text: "For the letter kills, but the Spirit gives life; the letter and the shepherd tend the shepherd flock.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "HEB.7.4".into(),
                text: "Consider how great this man was, to whom Abraham the patriarch gave a tenth as patriarch.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
        ];
        // pop=[200, 205, 210, 220, 200, 200] -> "yM3S3MjI", cg=[0, 0, (105<<1)|1=211, 0, 0, 0] -> "AADTAAAA"
        let pack_json = r#"{"v":3,"n":6,"pop":"yM3S3MjI","cg":"AADTAAAA","gold":[[3,"deity divinity"]],"topics":[["jesus",[3,140]],["deity of christ",[3,145]]]}"#;
        let pack = parse_search_pack_json(pack_json).expect("valid pack");
        let engine = ScriptureSearchEngine::build(&verses, Some(&pack));
        let mut scratch = SearchScratch::new(engine.doc_count(), engine.label_count());

        // 1. Inline parenthetical BCV reference in a natural question
        let shema = engine.search(&verses, "Explain the command (Deuteronomy 6:4)", "BSB", 5, false, &mut scratch);
        assert_eq!(shema.results[0].canonical_ref, "DEU.6.4");

        // 2. Context Guard suppresses JOB.4.7 on evaluative questions EVEN WITH 2-word overlap ("ever perish"),
        //    while still exempting genuine verbatim quote lookup.
        let eval_q = engine.search(&verses, "Can an innocent upright servant ever perish?", "BSB", 5, false, &mut scratch);
        assert_eq!(eval_q.results[0].canonical_ref, "JOB.1.8");
        let verbatim = engine.search(&verses, "being innocent has ever perished", "BSB", 5, false, &mut scratch);
        assert_eq!(verbatim.results[0].canonical_ref, "JOB.4.7");

        // 3. Structural typo-snap safety: blocks lottery->letter & patriarchy->patriarch, keeps shepard->shepherd
        let lot = engine.search(&verses, "lottery", "BSB", 5, false, &mut scratch);
        assert!(lot.snapped.is_empty(), "lottery must not false-snap: {:?}", lot.snapped);
        let pat = engine.search(&verses, "patriarchy", "BSB", 5, false, &mut scratch);
        assert!(pat.snapped.is_empty(), "patriarchy must not false-snap: {:?}", pat.snapped);
        let shep = engine.search(&verses, "shepard", "BSB", 5, false, &mut scratch);
        assert!(shep.snapped.iter().any(|s| s.contains("shepherd")), "shepard should snap to shepherd: {:?}", shep.snapped);
    }

    #[test]
    fn parses_compact_pack_and_ranks_without_ml() {
        let verses = vec![
            CorpusVerse {
                ref_str: "GEN.3.6".into(),
                text: "When the woman saw that the tree was good for food and pleasing to the eyes, she took some of its fruit and ate it.".into(),
                translations: vec![("KJV".into(), "And when the woman saw that the tree was good for food, she took of the fruit thereof, and did eat.".into())],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "ROM.8.28".into(),
                text: "And we know that God works all things together for the good of those who love Him.".into(),
                translations: vec![("KJV".into(), "And we know that all things work together for good to them that love God.".into())],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JHN.3.16".into(),
                text: "For God so loved the world that He gave His one and only Son.".into(),
                translations: vec![("KJV".into(), "For God so loved the world, that he gave his only begotten Son.".into())],
                strongs: vec![],
                entities: vec![],
            },
        ];
        // base64([120, 240, 255]) = "ePD/"
        let pack_json = r#"{"v":3,"n":3,"pop":"ePD/","gold":[[0,"eve appl forbidden"]],"topics":[["providence",[1,220]]],"core":[[0,"temptation fall","eve eats apple"]]}"#;
        let pack = parse_search_pack_json(pack_json).expect("valid pack");
        assert_eq!(pack.v, 3);
        assert_eq!(pack.n, 3);
        let engine = ScriptureSearchEngine::build(&verses, Some(&pack));
        let mut scratch = SearchScratch::new(engine.doc_count(), engine.label_count());

        let eve = engine.search(&verses, "eve eats apple", "BSB", 5, false, &mut scratch);
        assert!(eve.pack_loaded);
        assert_eq!(eve.results[0].canonical_ref, "GEN.3.6");

        let rom = engine.search(&verses, "in romans god redeems all things", "KJV", 5, false, &mut scratch);
        assert_eq!(rom.results[0].canonical_ref, "ROM.8.28");
        assert!(rom.results[0].text.contains("work together for good"));
        assert!(rom.confidence.is_finite());
        assert!(crate::json::parse_json(&rom.to_json()).is_ok());

        // Archaic KJV-only match works in BOTH KJV and default BSB via corpus-intrinsic CHAN_KJV
        let begotten_kjv = engine.search(&verses, "begotten", "KJV", 5, false, &mut scratch);
        assert_eq!(begotten_kjv.results[0].canonical_ref, "JHN.3.16");
        let begotten_bsb = engine.search(&verses, "only begotten son", "BSB", 5, false, &mut scratch);
        assert_eq!(begotten_bsb.results[0].canonical_ref, "JHN.3.16");

        // QPP-NQC confidence cleanly separates real Scripture matches from OOV non-biblical queries
        let oov = engine.search(&verses, "kubernetes terraform container", "BSB", 5, false, &mut scratch);
        assert!(eve.confidence > oov.confidence);
        assert!(eve.to_json().contains("\"confidence\":"));
    }
}
