#!/usr/bin/env python3
"""Generate a high-diversity, leakage-free multi-domain training & validation dataset
for Interleaf's tiny pure-Rust extraction & virtual-border model (`il-bert-q8-v1`).

Combines:
  - All 31,086 BSB + KJV verses + SearchPackV3 synonym swaps + archaic/digit/shorthand perturbations
  - Large compositional commentary, sermon shorthand, continuation, errand, prayer-list,
    biblical-name hard-negative, email, and date/header generators (>50k distinct surface forms)
  - Optional `--hf-augment` on Colab pulling real human English & Bible commentary sentences
    from tiny fast-downloading HuggingFace Parquet datasets (strictly split train vs val!).
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import random
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

from tokenizer_spec import (
    BORDER_CLAUSE,
    BORDER_NONE,
    BORDER_THOUGHT,
    BORDER_TOPIC,
    REL_ALLUDES,
    REL_CONTRASTS,
    REL_FULFILLS,
    REL_PARALLEL,
    REL_QUOTES,
    REL_SEE,
    ROLE_COMMENTARY,
    ROLE_DATE_META,
    ROLE_NOISE,
    ROLE_PARAPHRASE,
    ROLE_REF_CUE,
    split_raw_words,
)

ROOT = Path(__file__).resolve().parents[2]
CORPUS_PATH = ROOT / "src" / "data" / "corpus.json"
SUGGESTIONS_PATH = ROOT / "src" / "data" / "route-bible-suggestions.json"
CANON_CACHE_PATH = ROOT / "scripts" / "ml" / ".cache" / "canon_and_pack.json"


@dataclass
class Segment:
    text: str
    role: int
    border_after: int = BORDER_NONE
    continues_prev: int = 0
    rel: int = REL_SEE
    joiner_after: str = " "


def is_val_key(key: str) -> bool:
    """Deterministic ~10% holdout hash."""
    h = int(hashlib.md5(key.encode("utf-8")).hexdigest()[:8], 16)
    return (h % 10) == 7


def is_val_verse(ref: str) -> bool:
    parts = ref.split(".")
    if len(parts) < 2:
        return False
    return is_val_key(f"{parts[0]}.{parts[1]}")


# ---------------------------------------------------------------------------
# Compositional Generators (thousands of distinct real-feeling sentences, strictly split)
# ---------------------------------------------------------------------------

MONTHS = [
    ("Jan", "January"), ("Feb", "February"), ("Mar", "March"), ("Apr", "April"),
    ("May", "May"), ("Jun", "June"), ("Jul", "July"), ("Aug", "August"),
    ("Sep", "September"), ("Oct", "October"), ("Nov", "November"), ("Dec", "December"),
]
WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sun", "Wed", "Thu"]
NOTEBOOK_TITLES_TRAIN = [
    "HV Sermon Notes Bible", "Grace Church — Sunday AM", "Sunday Evening Service",
    "Men's Bible Study", "Small Group Notes", "Morning Quiet Time", "Evening Devotions",
    "Bible Study Notes", "Midweek Teaching", "Youth Group Study",
]
NOTEBOOK_TITLES_VAL = [
    "Chapel Notes", "Supernote Margin Notes", "reMarkable Study Notebook",
    "Fall Sermon Series", "Sunday AM Study Journal",
]
SUBJECTS_TRAIN = [
    "Sunday sermon notes", "Morning reading notes", "Bible study reflections",
    "Study thoughts", "Small group prep", "Wednesday night study",
]
SUBJECTS_VAL = [
    "Quiet time notes", "Weekend teaching summary", "Scripture meditation",
]

EMAIL_SIGNATURES_TRAIN = [
    "Sent from my reMarkable", "Sent from my iPhone", "Sent from my iPad",
    "Sent via Supernote", "Get Outlook for iOS", "Get Outlook for Android",
    "This email was sent from a reMarkable paper tablet.",
    "Unsubscribe from these notifications", "View this message in your browser",
    "Best, Dylan", "Thanks!", "Talk soon,", "Warmly, Matt", "See you Sunday!",
]
EMAIL_SIGNATURES_VAL = [
    "Sent from my Android", "Sent from Mail for Windows", "Sent from my Pixel",
    "Manage your email preferences here", "Cheers, Alex", "Sent from Proton Mail",
]

PEOPLE_NAMES_TRAIN = [
    # Deliberately mixes biblical homonyms with ordinary names!
    "Mark", "John", "Luke", "Ruth", "James", "Peter", "Joshua", "Samuel",
    "Esther", "Hannah", "Daniel", "David", "Paul", "Sarah", "Rachel", "Ben",
    "Tim", "Grace", "Hope", "Faith", "Mike", "Emily", "Chris", "Katie", "Mom", "Dad",
]
PEOPLE_NAMES_VAL = [
    "Matthew", "Andrew", "Mary", "Martha", "Philip", "Thomas", "Caleb",
    "Nathan", "Claire", "Megan", "Ryan", "Scott", "Lauren", "Aaron",
]

ERRAND_ACTIONS_TRAIN = [
    "Buy", "Pick up", "Grab", "Order", "Return", "Drop off", "Remember to buy",
    "Need to grab", "Don't forget to pick up", "Stop by and get",
]
ERRAND_ITEMS_TRAIN = [
    "coffee filters", "milk and eggs", "paper towels", "dishwasher pods",
    "ink cartridges", "dry cleaning", "prescription at CVS", "Amazon package at UPS",
    "extra folding chairs", "bagels and cream cheese", "birthday gift", "groceries",
    "light bulbs", "spark plugs", "garbage bags", "dog food", "laundry detergent",
    "printer paper", "AA batteries", "gas on the way home", "snacks for soccer",
    "dessert for Friday potluck", "two gallons of paint at Home Depot",
]
ERRAND_ACTIONS_VAL = [
    "Pick up", "Order", "Bring", "Remember to grab", "Return", "Buy",
]
ERRAND_ITEMS_VAL = [
    "dish soap at Target", "library books before closing", "tire rotation",
    "new windshield wipers", "packing tape and boxes", "iced coffee on the way",
    "extra extension cords", "fresh bread from the bakery", "sparkling water",
]

WORK_TASKS_TRAIN = [
    "Remember to email {person} about {day}'s budget meeting",
    "Send {person} the updated invoice before {time}",
    "Check with {person} about carpooling to the conference",
    "Ask {person} if they can bring extra chairs to small group",
    "Text {person} about dinner {when}",
    "Schedule car oil change for {day} {time}",
    "Fix the wasm build script before cutting the release",
    "Need to prepare slides for Sunday morning worship",
    "Submitted two job applications and checked the Q4 numbers",
    "Follow up with {person} on the contractor quote",
    "Send {person} the Zoom link for {day}'s call",
    "Renew car registration before the end of the month",
    "Book flights before prices go up next week",
    "Clean out the garage {day} morning",
    "Check dentist appointment time for {day}",
    "Update spreadsheet with last month's numbers",
    "Acts of kindness at the office really lifted everyone's mood today",
    "The judges on that cooking show were brutal last night",
    "Take the dog to the vet at {time}",
    "Pay electric bill and water bill {when}",
    "Need to mow the lawn before it rains {day}",
    "Charge the reMarkable tablet {when}",
    "Test the new microphone settings before recording",
    "Call {person} back after lunch about the trailer",
    "RSVP for {person}'s wedding before {day}",
    "Review pull request and merge hotfix after standup",
    "Print boarding passes and check luggage weight",
    "Confirm hotel reservation for next weekend",
]
WORK_TASKS_VAL = [
    "Remember to text {person} about the {day} hike",
    "Email {person} the updated floor plan {when}",
    "Check the quarterly numbers before the {day} standup",
    "Call the plumber back about the kitchen sink leak",
    "Fix that CSS padding bug on mobile Safari",
    "Remind {person} to lock the fellowship hall doors",
    "Ask {person} if they need a ride to church {day}",
    "Forward the receipt to {person} for reimbursement",
    "Schedule annual checkup for {day} {time}",
    "Swap winter tires before the trip {when}",
]

PRAYER_REQUESTS_TRAIN = [
    "Pray for {person}'s knee surgery on {day} morning",
    "Pray for {person} and a quick recovery after the procedure",
    "Pray for {person}'s job interview on {day} afternoon",
    "Pray for {person}'s family traveling back from out of town",
    "Please keep {person} in prayer during chemo this week",
    "Praying for {person}'s new baby and safe delivery",
    "Prayer request: {person} is waiting on test results {day}",
    "Remember to pray for {person}'s mom in the hospital",
]
PRAYER_REQUESTS_VAL = [
    "Pray for {person}'s recovery from shoulder surgery",
    "Pray for {person}'s family while they travel overseas",
    "Keep {person} in prayer for their final exams {day}",
    "Praying for {person}'s housing search this month",
]

VAGUE_DEVOTIONAL_TRAIN = [
    "God is faithful even when life feels heavy.",
    "Prayer is really important every day.",
    "I should read my Bible more consistently this week.",
    "Feeling grateful for our small group tonight.",
    "Church was encouraging this morning and the worship team sounded great.",
    "Good sermon today lol",
    "Really needed that encouragement this morning.",
    "So thankful for community and fellowship this season.",
    "Need to slow down and make more time for quiet reflection.",
]
VAGUE_DEVOTIONAL_VAL = [
    "Feeling really blessed after tonight's small group.",
    "I want to spend more quiet time in prayer this month.",
    "Worship felt especially meaningful this morning.",
    "Grateful for good friends who walk alongside us.",
]

STUDY_OPENERS_TRAIN = [
    "Notice how", "Look at how", "Why does", "What does it mean that",
    "Wild to see how", "Key point:", "Takeaway:", "Huge contrast:",
    "Important observation:", "Question for group:", "Don't miss how", "",
]
STUDY_OPENERS_VAL = [
    "Watch how", "Hard truth:", "Big theme here:", "Worth noting:", "",
]
STUDY_OBSERVATIONS_TRAIN = [
    "{entity} responds with fear instead of trusting God's promise here.",
    "{entity} panics waiting for help instead of standing firm in obedience.",
    "the tone shifts abruptly from warning to comfort between verses {v1} and {v2}.",
    "legal verdict comes before emotional assurance.",
    "conscience matters, yet conscience is never the final master.",
    "Can != Should — Christian liberty is governed by love for the weaker brother.",
    "we prefer rigid rules because rules don't require living faith.",
    "every ordinary decision comes under scrutiny: does this bring glory to God?",
    "quiet courage moves first when institutional leadership stalls.",
    "plans are good, yet we over-index on control instead of humble dependence.",
    "God's power shows up clearest when our own strength runs completely dry.",
    "Paul's confidence isn't wishful thinking or stoic detachment.",
    "grace never treats sin lightly; it breaks sin's dominion over us.",
    "identity precedes ethics — indicative always grounds the imperative.",
    "the LORD stirred up their spirits before the rebuilding even began.",
    "the contrast between human pride and humble reliance on God is sharp.",
    "leadership fails whenever we care more about optics than obedience.",
    "suffering isn't wasted inside God's redemptive purpose.",
    "{entity} exposes the hidden idol underneath the surface behavior.",
    "true repentance isn't merely feeling sorry about getting caught.",
    "God always takes the initiative first before we ever move toward Him.",
    "are you in sin or tempted to sin? Don't negotiate with it — flee.",
    "this dismantles the illusion that religious performance earns God's favor.",
    "the real battle is won in quiet trust long before the public crisis hits.",
    "{entity} projects personal insecurity onto the people around him.",
    "our anxiety exposes where we try to carry what belongs to God alone.",
    "worship comes before warfare in the narrative structure.",
    "faith isn't blind optimism; it rests on God's unchanging covenant character.",
    "God gives just enough light for the next faithful step rather than the whole map.",
    "the hospitality of God flips every human status ladder upside down.",
    "every shortcut away from patient trust ends up costing far more.",
    "peace here isn't the absence of trouble — it is the presence of the Shepherd.",
    "heart posture matters far more than outward religious compliance.",
    "this warns directly against spiritual drift when life feels comfortable.",
    "God's mercy never cancels His holiness; both meet squarely at the cross.",
    "the corporate pronouns ('we', 'us') cut right against isolated individualism.",
    "Scripture measures faithfulness by obedience, not visible metrics.",
    "there is zero room for boasting when salvation is entirely a gift.",
    "sin always promises autonomy and delivers slavery.",
    "the point isn't minor self-improvement — it's new creation.",
    "delay in obedience usually grows straight out of misplaced fear.",
    "{topic} runs as a golden thread through the entire argument.",
    "grace ≠ license; freedom in Christ leads to joyful service.",
    "the weak instrument shames human strength so God alone gets the glory.",
    "{entity}'s actions directly contradict his own words two verses later.",
    "remembering past deliverance fuels courage for present obedience.",
]
STUDY_OBSERVATIONS_VAL = [
    "{entity} hesitates even though the command was already crystal clear.",
    "the structural chiasm centers on covenant faithfulness rather than human merit.",
    "gospel freedom ≠ self-indulgence; it frees us to love without fear.",
    "we crave predictability, yet Scripture trains us in daily dependence.",
    "underneath {entity}'s anger sits wounded pride and unbelief.",
    "the apostle anchors practical endurance directly in resurrection hope.",
    "spiritual maturity doesn't mean pretending we never feel weak.",
    "God's presence is promised inside the valley, not merely after leaving it.",
    "outward compliance without love empties the command of its meaning.",
    "{topic} matures when we stop micromanaging outcomes.",
    "{entity} appeals to covenant mercy rather than personal track record.",
    "repeating that verb three times hammers home absolute certainty.",
    "true wisdom begins with reverence rather than clever strategy.",
    "this confronts how fast we rationalize compromise under social pressure.",
    "lament here isn't unbelief — it is faith bringing honest grief to God.",
]

# Modern casual, conversational 1st-person personal Bible study reflections
# (strictly disjoint train vs val; prevents formal-only commentary register shortcuts!)
CASUAL_REFLECTIONS_TRAIN = [
    "Man, this hits hard — {entity} is reacting the exact same way I do under pressure.",
    "Honestly I feel called out reading this because I still try to control the outcome.",
    "Wait — why does {entity} keep questioning God right after seeing a miracle?",
    "Not gonna lie, I relate way too much to {entity} dragging his feet here.",
    "Wild how the writer doesn't sugarcoat {entity}'s failure at all.",
    "Super convicting: I act like I trust God until plans actually get disrupted.",
    "This hits different when you read the whole chapter in one sitting.",
    "I used to read this backwards — it's about God's loyalty, not my performance.",
    "Whoa, never noticed how blunt {entity} is with God in verse {v1}.",
    "I love how raw and unfiltered the psalmist's honesty is here.",
    "Low-key terrifying how fast comfort turns into spiritual autopilot.",
    "Oof, that line about {topic} stings because I rationalize the exact same thing.",
    "Makes way more sense when you remember what happened two chapters earlier.",
    "Seriously refreshing to see Scripture admit that waiting feels exhausting.",
    "I keep forgetting this isn't a self-help tip — it's a rescue.",
    "Crazy how {entity} looks totally confident in public while panicking inside.",
    "Wait a second, God doesn't even scold {entity} first — He feeds him and lets him sleep.",
    "Honestly this wrecks my excuse that I need all the answers before obeying.",
    "Feels weird at first, until you realize ancient covenants worked like a blood oath.",
    "I definitely missed this detail before: {entity} never even asks God before acting.",
    "So encouraging that God still works through people who stumble badly.",
    "That contrast between verse {v1} and verse {v2} just blew my mind.",
    "I always skim past this part, but it's actually the hinge of the whole argument.",
    "Reminds me how easy it is to envy people who seem totally unbothered by compromise.",
    "Pretty humbling that Jesus welcomes questions from honest doubters.",
    "My default reaction is anxiety, yet the text points straight back to God's character.",
    "Funny how the disciples completely miss the point right after hearing the parable.",
    "Hard not to see myself in the older brother standing outside the party mad.",
    "I need to stop reading {topic} as a burden and start reading it as a gift.",
    "Whoa — the narrator literally slows down the camera on this single conversation.",
    "Honestly I would have reacted just like {entity} if I were standing there.",
    "Really struck me this morning that faithfulness looks ordinary most days.",
    "Kinda shocking how casual the crowd is right before judgment hits.",
    "I love that the Bible doesn't hide how messy real faith actually feels.",
    "Wait — this totally flips how we measure success in ministry and work.",
    "Super helpful reminder that feelings lag behind what is already true in Christ.",
    "Reading this again today, I noticed how often the word 'remember' shows up.",
    "Man, I complain about way smaller inconveniences than what {entity} faced here.",
    "Glad I slowed down on verse {v1} instead of rushing through my reading plan.",
    "Weird detail, yet it shows God cares about mundane faithfulness, not just big moments.",
    "I struggle with this every single week — wanting God's blessing without His timing.",
    "Totally changes the tone once you notice who the audience actually is.",
    "It's comforting that honest lament still counts as real prayer.",
    "Honestly this exposes how quickly I drift back into keeping score.",
    "Such a vivid picture: pruning hurts, even when the gardener is gentle.",
    "Never realized {entity} was quoting an older psalm word for word right here.",
    "Makes me want to ask better questions instead of jumping straight to clichés.",
    "This passage is way sharper than how people usually quote it out of context.",
]
CASUAL_REFLECTIONS_VAL = [
    "Honestly this caught me off guard — I didn't expect {entity} to back down so fast.",
    "Man, reading verse {v1} alongside verse {v2} completely changed how I see this.",
    "Wait — why would {entity} hide when God already promised to go with him?",
    "I relate to this way more than I'd like to admit whenever life gets unpredictable.",
    "Wild that the author spends six whole verses unpacking one tiny phrase about {topic}.",
    "Super humbling to realize how quickly I demand proof before taking one step.",
    "Not gonna lie, I used to skip this chapter because it felt repetitive.",
    "Refreshing to see genuine doubt voiced out loud instead of fake positivity.",
    "Hits hard today: obedience in the dark matters more than loud promises.",
    "Never noticed how ironic {entity}'s speech sounds once you know the ending.",
    "Oof, my own impatience looks painfully close to the crowd grumbling in the desert.",
    "I love how tender God's response is even when {entity} is completely worn out.",
    "Makes total sense why the apostle pauses to address objections right here.",
    "Crazy how easy it is to mistake busyness for actual devotion.",
    "Honestly I needed to sit with this verse instead of checking off a reading box.",
    "Wait a minute — the blessing comes before any command is even given.",
]

CONTINUATION_TEMPLATES_TRAIN = [
    "This makes me think about how completely forgiven we are.",
    "It changes how we pray every morning.",
    "This is a good question to sit with all week.",
    "Tends to project onto others whenever pressure hits.",
    "Seems like he forgets what God just did one chapter ago.",
    "Makes me rethink how I respond to unexpected interruptions.",
    "And that completely flips our default assumptions about strength.",
    "Yet we still try to earn what has already been freely given.",
    "Which explains why the tone shifts so abruptly next.",
    "So obedience becomes gratitude rather than fearful striving.",
    "Huge warning for my own impatience when things move slowly.",
    "Especially relevant when leadership gets defensive.",
    "That's why the opening 'therefore' carries so much weight.",
    "It also exposes how easily we slip back into performance mode.",
    "Shows how deeply God cares about the motives behind our actions.",
    "Means we don't have to manufacture our own righteousness.",
    "Still wrestling with what this looks like in daily habits.",
    "Really convicts me on how fast I jump to worry.",
    "Because if God is for us, human approval loses its grip.",
    "Therefore we can walk in honesty instead of hiding.",
]
CONTINUATION_TEMPLATES_VAL = [
    "This hits close to home when plans fall apart unexpectedly.",
    "It reframes how I think about waiting on God.",
    "And that sheds light on why the crowd reacted so sharply.",
    "Seems like the exact same temptation we face today.",
    "Makes me want to slow down and re-read the whole chapter.",
    "Which is why rushing past this line misses the whole argument.",
]

XREF_CUES_BY_REL: List[Tuple[str, int]] = [
    ("which reminds me of", REL_ALLUDES),
    ("reminds me of", REL_ALLUDES),
    ("reminds me of when", REL_ALLUDES),
    ("which echoes", REL_ALLUDES),
    ("echoes", REL_ALLUDES),
    ("alludes to", REL_ALLUDES),
    ("same pattern as", REL_ALLUDES),
    ("just like", REL_PARALLEL),
    ("just like when", REL_PARALLEL),
    ("parallels", REL_PARALLEL),
    ("similar to", REL_PARALLEL),
    ("parallel:", REL_PARALLEL),
    ("directly quotes", REL_QUOTES),
    ("quoting", REL_QUOTES),
    ("as it is written,", REL_QUOTES),
    ("quotes", REL_QUOTES),
    ("fulfills", REL_FULFILLS),
    ("fulfillment of", REL_FULFILLS),
    ("fulfilling", REL_FULFILLS),
    ("contrasts with", REL_CONTRASTS),
    ("in contrast to", REL_CONTRASTS),
    ("unlike", REL_CONTRASTS),
    ("opposite of", REL_CONTRASTS),
    ("ct.", REL_CONTRASTS),
    ("cf.", REL_SEE),
    ("see also", REL_SEE),
    ("see", REL_SEE),
    ("compare", REL_SEE),
    ("->", REL_SEE),
    ("<->", REL_PARALLEL),
]

SPOKEN_PIVOTS = [
    "and also", "oh and", "on another note", "also remember", "also note", "by the way",
]

SPOKEN_NUMBERS = {
    1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven",
    8: "eight", 9: "nine", 10: "ten", 11: "eleven", 12: "twelve", 13: "thirteen",
    14: "fourteen", 15: "fifteen", 16: "sixteen", 20: "twenty", 23: "twenty three",
    28: "twenty eight", 31: "thirty one", 40: "forty", 53: "fifty three",
}

ARCHAIC_TO_MODERN = [
    (re.compile(r"\bthou\b", re.I), "you"),
    (re.compile(r"\bthee\b", re.I), "you"),
    (re.compile(r"\bthy\b", re.I), "your"),
    (re.compile(r"\bthine\b", re.I), "yours"),
    (re.compile(r"\bye\b", re.I), "you"),
    (re.compile(r"\bunto\b", re.I), "to"),
    (re.compile(r"\bhath\b", re.I), "has"),
    (re.compile(r"\bdoth\b", re.I), "does"),
    (re.compile(r"\bshalt\b", re.I), "will"),
    (re.compile(r"\bshall\b", re.I), "will"),
    (re.compile(r"\bsaith\b", re.I), "says"),
    (re.compile(r"\bcometh\b", re.I), "comes"),
    (re.compile(r"\bknoweth\b", re.I), "knows"),
    (re.compile(r"\bloveth\b", re.I), "loves"),
    (re.compile(r"\bwalketh\b", re.I), "walks"),
    (re.compile(r"\bmaketh\b", re.I), "makes"),
    (re.compile(r"\bgiveth\b", re.I), "gives"),
]

DIGIT_WORD_SWAPS = [
    ("three", "3"), ("two", "2"), ("five", "5"), ("seven", "7"), ("twelve", "12"),
    ("forty", "40"), ("ten", "10"), ("four", "4"), ("six", "6"), ("hundred", "100"),
]


def load_resources(corpus_path: Path, suggestions_path: Path, canon_cache_path: Path):
    corpus_raw = json.loads(corpus_path.read_text("utf-8"))
    verses: List[Tuple[str, str, str, List[str]]] = []
    for v in corpus_raw["verses"]:
        if isinstance(v, list):
            ref, bsb, kjv = v[0], v[1], (v[2] or v[1])
            ents = v[3] if len(v) > 3 and isinstance(v[3], list) else []
        else:
            ref = v["ref"]
            bsb = v["text"]["BSB"]
            kjv = v["text"].get("KJV") or bsb
            ents = v.get("entities", [])
        verses.append((ref, bsb, kjv, ents))

    sugg = json.loads(suggestions_path.read_text("utf-8"))
    canon = json.loads(canon_cache_path.read_text("utf-8"))

    syn_map: Dict[str, List[str]] = {}
    for group in canon.get("synonyms") or []:
        if not isinstance(group, list) or len(group) < 2:
            continue
        for w in group:
            lw = str(w).lower()
            alts = [str(x).lower() for x in group if str(x).lower() != lw and " " not in str(x)]
            if alts:
                syn_map[lw] = alts

    books = [b for b in canon["books"] if not b.get("catholicDc", False)]
    entities = [e[0].split(" (")[0] for e in sugg.get("entities", []) if isinstance(e, list) and e]
    topics = [t.lstrip("#") for t in sugg.get("canonicalTopics", []) if isinstance(t, str)]
    sections = []
    for _, sec_list in (sugg.get("sections") or {}).items():
        for item in sec_list:
            if isinstance(item, list) and len(item) >= 2:
                sections.append((item[0], item[1]))
    popular_refs = set((sugg.get("keyVerses") or {}).values()) | set((sugg.get("xrefs") or {}).keys())
    return verses, books, syn_map, entities, topics, sections, popular_refs


def load_optional_hf_augment(verses: Sequence[Tuple[str, str, str, List[str]]]) -> Tuple[List[str], List[str], List[str], List[str]]:
    """Optionally load real open-domain English sentences (NOISE) and real Bible commentary
    sentences (COMMENTARY) on Colab using `datasets` — gracefully returns empty lists offline.

    Red-team hygiene guards:
      - Excludes social/emotion datasets (go_emotions) to prevent casual-tone register bias.
      - Excludes `unfoldingword` translator meta-notes from commentary.
      - Builds a 5-gram index over all 31,086 BSB+KJV verses so unquoted verbatim Bible quotes
        inside historic commentaries never contaminate the COMMENTARY class.
      - Normalizes lowercase deduplication keys across train/val so no near-duplicate leaks.
    """
    tr_noise: List[str] = []
    va_noise: List[str] = []
    tr_comm: List[str] = []
    va_comm: List[str] = []
    try:
        from datasets import load_dataset  # type: ignore
    except Exception:
        return tr_noise, va_noise, tr_comm, va_comm

    # Build 5-gram Scripture quote guard to scrub unquoted verse lemmas out of commentaries
    verse_5grams = set()
    for _, bsb, kjv, _ in verses:
        for txt in (bsb, kjv):
            ws = re.findall(r"[a-z]+", txt.lower())
            for i in range(len(ws) - 4):
                verse_5grams.add(tuple(ws[i : i + 5]))

    def contains_verse_5gram(sent: str) -> bool:
        ws = re.findall(r"[a-z]+", sent.lower())
        for i in range(len(ws) - 4):
            if tuple(ws[i : i + 5]) in verse_5grams:
                return True
        return False

    # 1. Real everyday personal errands, reminders, shopping, calendar, banking & logistics (NOISE).
    biblical_guard = re.compile(
        r"\b(?:bible|scripture|gospel|christ|jesus|lord|yahweh|psalm|romans|genesis|apostle|covenant|sermon|sin|salvation|god|prophet|temple|pray|church|faith|grace|mercy)\b",
        re.I,
    )
    hf_noise_specs = (
        ("clinc/clinc_oos", "plus", "train", "text", 15000),
        ("PolyAI/banking77", None, "train", "text", 8000),
    )
    seen_noise = set()
    for ds_name, cfg, split, col, cap in hf_noise_specs:
        try:
            ds = load_dataset(ds_name, cfg, split=split) if cfg else load_dataset(ds_name, split=split)
            added = 0
            for row in ds:
                raw = str(row.get(col, "")).strip()
                sent = re.split(r"(?<=[.!?])\s+", raw)[0].strip()
                norm_k = re.sub(r"\s+", " ", sent.lower())
                wc = len(sent.split())
                if (
                    4 <= wc <= 20
                    and norm_k not in seen_noise
                    and not biblical_guard.search(sent)
                    and "http" not in norm_k
                    and "[name]" not in norm_k
                ):
                    seen_noise.add(norm_k)
                    if is_val_key(norm_k):
                        va_noise.append(sent)
                    else:
                        tr_noise.append(sent)
                    added += 1
                    if added >= cap:
                        break
            print(f"[hf-augment] loaded {added} everyday noise sentences from {ds_name}", flush=True)
        except Exception as exc:
            print(f"[hf-augment] skipped {ds_name}: {exc}", flush=True)

    # 2. Real human Bible study & commentary sentences from dpshade22/open-bible-commentaries
    ref_or_archaic_guard = re.compile(
        r"(?:\b\d+:\d+\b|\b(?:chap|ver|vv|v|ch|ps|rom|gen|mat|exod|deut|isa|jer|ezek|cor|gal|eph|heb|rev|viz|ibid)\.\s*\d*|\b(?:thou|thee|thy|thine|shalt|saith|hath|doth|ye)\b|\b(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii)\.\s*\d|\balternate translation\b|\byour language\b)",
        re.I,
    )
    seen_comm = set()
    try:
        from huggingface_hub import HfApi, hf_hub_download  # type: ignore

        api = HfApi()
        all_files = [
            f for f in api.list_repo_files("dpshade22/open-bible-commentaries", repo_type="dataset")
            if f.endswith(".leaf") and "unfoldingword" not in f.lower()
        ]
        preferred = [
            f for f in all_files
            if any(k in f.lower() for k in ("barnes", "henry", "calvin", "spurgeon", "jfb", "gill", "clarke", "wesley"))
        ]
        ordered = preferred + [f for f in all_files if f not in preferred]
        added_c = 0
        scrubbed_quotes = 0
        per_file_cap = 2000
        total_cap = 24000
        for fname in ordered[:40]:
            try:
                local = hf_hub_download("dpshade22/open-bible-commentaries", fname, repo_type="dataset")
            except Exception:
                continue
            file_added = 0
            with open(local, "r", encoding="utf-8", errors="ignore") as fh:
                for line in fh:
                    if not line.startswith("    "):
                        continue
                    body = line.strip()
                    if not body or body.startswith(("@", "note:", "mark ", "xref ", "by ", "v11n", "http")):
                        continue
                    for sent in re.split(r"(?<=[.!?])\s+", body):
                        sent = sent.strip()
                        norm_k = re.sub(r"\s+", " ", sent.lower())
                        wc = len(sent.split())
                        if (
                            5 <= wc <= 24
                            and norm_k not in seen_comm
                            and '"' not in sent
                            and "“" not in sent
                            and "'" not in sent.replace("'s", "").replace("n't", "")
                            and "*" not in sent
                            and not ref_or_archaic_guard.search(sent)
                        ):
                            if contains_verse_5gram(sent):
                                scrubbed_quotes += 1
                                continue
                            seen_comm.add(norm_k)
                            if is_val_key(norm_k):
                                va_comm.append(sent)
                            else:
                                tr_comm.append(sent)
                            added_c += 1
                            file_added += 1
                            if file_added >= per_file_cap or added_c >= total_cap:
                                break
                    if file_added >= per_file_cap or added_c >= total_cap:
                        break
            if added_c >= total_cap:
                break
        print(
            f"[hf-augment] loaded {added_c} clean commentary sentences (scrubbed {scrubbed_quotes} inline verse quotes)",
            flush=True,
        )
    except Exception as exc:
        print(f"[hf-augment] skipped open-bible-commentaries: {exc}", flush=True)

    return tr_noise, va_noise, tr_comm, va_comm


def sample_date_meta(rng: random.Random, is_val: bool) -> str:
    style = rng.randint(0, 7)
    mon_s, mon_l = rng.choice(MONTHS)
    day = rng.randint(1, 28)
    yr = rng.choice([2024, 2025, 2026])
    wd = rng.choice(WEEKDAYS)
    title = rng.choice(NOTEBOOK_TITLES_VAL if is_val else NOTEBOOK_TITLES_TRAIN)
    if style == 0:
        return f"{mon_s} {day}, {yr}"
    if style == 1:
        return f"{yr}-{rng.randint(1,12):02d}-{day:02d}"
    if style == 2:
        return f"{rng.randint(1,12)}/{day}/{yr if rng.random()<0.6 else yr%100}"
    if style == 3:
        return f"{wd}, {mon_l} {day}, {yr}"
    if style == 4:
        return f"{mon_s} {day}, {yr} — {title}"
    if style == 5:
        return f"Page {rng.randint(1, 48)}" if rng.random() < 0.6 else f"p. {rng.randint(1, 48)}"
    if style == 6:
        subj = rng.choice(SUBJECTS_VAL if is_val else SUBJECTS_TRAIN)
        return f"Subject: {subj}"
    return rng.choice([
        "---------- Forwarded message ---------",
        "Begin forwarded message:",
        f"From: {rng.choice(PEOPLE_NAMES_VAL if is_val else PEOPLE_NAMES_TRAIN)} <reader@example.com>",
        f"Date: {wd[:3]}, {day:02d} {mon_s} {yr} 08:15:00 -0500",
        f"Date: {mon_s} {day}, {yr}",
        f"Page {rng.randint(1, 30)} of {rng.randint(31, 80)}",
        title,
    ])


def sample_noise(rng: random.Random, is_val: bool, extra_open: Sequence[str], allow_vague_devotional: bool = False) -> str:
    if extra_open and rng.random() < 0.58:
        return rng.choice(extra_open)
    people = PEOPLE_NAMES_VAL if is_val else PEOPLE_NAMES_TRAIN
    person = rng.choice(people)
    day = rng.choice(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"])
    time_s = rng.choice(["9am", "noon", "3:30", "5pm", "10:30am", "morning"])
    when = rng.choice(["tonight", "tomorrow", "this weekend", "next week", "after work"])

    r = rng.random()
    if r < 0.36:
        act = rng.choice(ERRAND_ACTIONS_VAL if is_val else ERRAND_ACTIONS_TRAIN)
        item = rng.choice(ERRAND_ITEMS_VAL if is_val else ERRAND_ITEMS_TRAIN)
        tail = rng.choice(["", " after church", " on the way home", f" before {time_s}", f" {when}"])
        return f"{act} {item}{tail}".strip()
    if r < 0.72:
        tpl = rng.choice(WORK_TASKS_VAL if is_val else WORK_TASKS_TRAIN)
        return tpl.format(person=person, day=day, time=time_s, when=when)
    if r < (0.90 if allow_vague_devotional else 1.0):
        tpl = rng.choice(PRAYER_REQUESTS_VAL if is_val else PRAYER_REQUESTS_TRAIN)
        return tpl.format(person=person, day=day)
    return rng.choice(VAGUE_DEVOTIONAL_VAL if is_val else VAGUE_DEVOTIONAL_TRAIN)


def sample_commentary(
    rng: random.Random,
    is_val: bool,
    entities: Sequence[str],
    topics: Sequence[str],
    extra_comm: Sequence[str],
) -> str:
    ent = rng.choice(entities) if entities else "Paul"
    top = rng.choice(topics) if topics else "grace"
    v1 = rng.randint(1, 20)
    v2 = v1 + rng.randint(1, 5)
    roll = rng.random()
    # Balanced register mix: ~46% real formal commentaries, ~28% modern casual 1st-person
    # personal study reflections, ~26% structured modern study observations.
    if extra_comm and roll < 0.46:
        return rng.choice(extra_comm)
    if roll < 0.74:
        tpl = rng.choice(CASUAL_REFLECTIONS_VAL if is_val else CASUAL_REFLECTIONS_TRAIN)
        return tpl.format(entity=ent, topic=top, v1=v1, v2=v2)
    obs = rng.choice(STUDY_OBSERVATIONS_VAL if is_val else STUDY_OBSERVATIONS_TRAIN)
    body = obs.format(entity=ent, topic=top, v1=v1, v2=v2)
    opener = rng.choice(STUDY_OPENERS_VAL if is_val else STUDY_OPENERS_TRAIN)
    if opener and not body[0].isupper():
        return f"{opener} {body}"
    return body[0].upper() + body[1:]


def extract_clause_slice(text: str, rng: random.Random) -> str:
    s = text.strip()
    if len(s.split()) <= 18:
        return s
    parts = [p.strip(" \"'“”‘’") for p in re.split(r"[;:.?!]+", s) if len(p.strip().split()) >= 4]
    if parts:
        chosen = rng.choice(parts)
        words = chosen.split()
        if len(words) <= 18:
            return chosen
        start = rng.randint(0, max(0, len(words) - 14))
        return " ".join(words[start : start + rng.randint(7, 14)])
    words = s.split()
    start = rng.randint(0, max(0, len(words) - 12))
    return " ".join(words[start : start + rng.randint(6, 13)])


def perturb_paraphrase(text: str, syn_map: Dict[str, List[str]], rng: random.Random) -> str:
    s = extract_clause_slice(text, rng)
    if rng.random() < 0.45:
        for pat, rep in ARCHAIC_TO_MODERN:
            s = pat.sub(rep, s)
    if rng.random() < 0.50:
        words = s.split()
        swaps = 0
        for i, w in enumerate(words):
            clean = w.strip(".,;:!?\"'()").lower()
            if clean in syn_map and rng.random() < 0.35 and swaps < 2:
                alt = rng.choice(syn_map[clean])
                if w and w[0].isupper():
                    alt = alt.capitalize()
                lead = w[: len(w) - len(w.lstrip(".,;:!?\"'()"))]
                trail = w[len(w.rstrip(".,;:!?\"'()")) :]
                words[i] = f"{lead}{alt}{trail}"
                swaps += 1
        s = " ".join(words)
    if rng.random() < 0.35:
        for word, dig in DIGIT_WORD_SWAPS:
            if re.search(rf"\b{word}\b", s, re.I):
                s = re.sub(rf"\b{word}\b", dig, s, count=1, flags=re.I)
                break
    if rng.random() < 0.25:
        s = re.sub(r"^(?:And|For|But|Therefore|Now|Then|So|Behold),?\s+", "", s, flags=re.I)
    if rng.random() < 0.18:
        words = s.split()
        if len(words) >= 7:
            s = " ".join(w for idx, w in enumerate(words) if idx == 0 or w.lower() not in ("the", "a", "an") or rng.random() < 0.55)
    if rng.random() < 0.15:
        s = f'"{s.strip(chr(34))}"'
    return s.strip()


def format_random_ref(books: Sequence[dict], rng: random.Random, spoken: bool = False) -> str:
    b = rng.choice(books)
    ch = rng.randint(1, max(1, b["chapters"]))
    v1 = rng.randint(1, 25)
    v2 = v1 + rng.randint(1, 6)
    if spoken:
        name = b["name"]
        if name.startswith("1 "):
            name = rng.choice([name, "first " + name[2:]])
        elif name.startswith("2 "):
            name = rng.choice([name, "second " + name[2:]])
        elif name.startswith("3 "):
            name = rng.choice([name, "third " + name[2:]])
        ch_s = SPOKEN_NUMBERS.get(ch, str(ch)) if rng.random() < 0.5 else str(ch)
        v1_s = SPOKEN_NUMBERS.get(v1, str(v1)) if rng.random() < 0.5 else str(v1)
        style = rng.randint(0, 4)
        if style == 0:
            return f"{name} chapter {ch_s} verse {v1_s}"
        if style == 1:
            return f"{name} {ch_s}"
        if style == 2:
            return f"I just finished reading {name} {ch} and {min(ch + 1, max(1, b['chapters']))}"
        if style == 3:
            return f"in {name} {ch}:{v1}"
        return f"reading {name} chapter {ch_s}"
    label = rng.choice([b["name"], b["short"], b["code"], rng.choice(b["aliases"]).capitalize()])
    style = rng.randint(0, 6)
    if style == 0:
        return f"{label} {ch}:{v1}"
    if style == 1:
        return f"{label} {ch}:{v1}-{v2}"
    if style == 2:
        return f"{label} {ch}"
    if style == 3:
        return f"@{b['code']}.{ch}.{v1}"
    if style == 4:
        return f"({label} {ch}:{v1})"
    if style == 5:
        return f"v. {v1}" if rng.random() < 0.6 else f"vv. {v1}-{v2}"
    return f"[[{b['code']}.{ch}.{v1}]]"


def maybe_corrupt_surface(segments: List[Segment], rng: random.Random, strip_punct_prob: float, lower_prob: float) -> List[Segment]:
    do_strip = rng.random() < strip_punct_prob
    do_lower = rng.random() < lower_prob
    # Red-team fix #1: inject mid-sentence hard line wraps (`\n` with border=NONE) on ~12%
    # of docs (and only 1 long segment per doc) so `[NL]` never becomes a 100%-deterministic
    # shortcut while preserving crisp line-break borders on sermon bullets and emails!
    do_hard_wrap = rng.random() < 0.12
    wrapped_once = False
    out: List[Segment] = []
    for seg in segments:
        t = seg.text
        if do_strip and seg.role != ROLE_REF_CUE:
            t = re.sub(r"[.,;!?\"“”]+", "", t)
            t = re.sub(r"\s{2,}", " ", t).strip()
        if do_lower:
            t = t.lower()
        if do_hard_wrap and not wrapped_once and seg.role in (ROLE_COMMENTARY, ROLE_PARAPHRASE, ROLE_NOISE):
            ws = t.split(" ")
            if len(ws) >= 9:
                cut = rng.randint(4, len(ws) - 4)
                t = " ".join(ws[:cut]) + "\n" + " ".join(ws[cut:])
                wrapped_once = True
        if not t or not split_raw_words(t):
            t = seg.text
        out.append(Segment(t, seg.role, seg.border_after, seg.continues_prev, seg.rel, seg.joiner_after))
    return out


def compile_segments_to_example(segments: Sequence[Segment], family: str) -> dict | None:
    non_empty = [s for s in segments if s.text.strip() and split_raw_words(s.text.strip())]
    if not non_empty:
        return None
    parts: List[str] = []
    roles: List[int] = []
    borders: List[int] = []
    conts: List[int] = []
    rels: List[int] = []
    for idx, seg in enumerate(non_empty):
        txt = seg.text.strip()
        w_list = split_raw_words(txt)
        if not w_list:
            continue
        is_last = idx == len(non_empty) - 1
        for wi in range(len(w_list)):
            roles.append(seg.role)
            conts.append(seg.continues_prev)
            rels.append(seg.rel if seg.role in (ROLE_PARAPHRASE, ROLE_REF_CUE) else -100)
            borders.append(seg.border_after if (wi == len(w_list) - 1 and not is_last) else BORDER_NONE)
        parts.append(txt)
        if not is_last:
            parts.append(seg.joiner_after if seg.joiner_after else " ")
    full_text = "".join(parts)
    actual_words = split_raw_words(full_text)
    if len(actual_words) != len(roles) or len(actual_words) < 2 or len(actual_words) > 130:
        return None
    return {"text": full_text, "roles": roles, "borders": borders, "cont": conts, "rel": rels, "family": family}


def sample_paraphrase(verses, pop_verses, sections, syn_map, rng: random.Random) -> str:
    if rng.random() < 0.08 and sections:
        _, title = rng.choice(sections)
        prefix = rng.choice(["the story of ", "thinking about ", "the scene of ", ""])
        return (prefix + title).strip()
    pool = pop_verses if (pop_verses and rng.random() < 0.45) else verses
    _, bsb, kjv, _ = rng.choice(pool)
    return perturb_paraphrase(kjv if rng.random() < 0.30 else bsb, syn_map, rng)


def generate_example(
    rng: random.Random,
    verses,
    pop_verses,
    books,
    syn_map,
    entities,
    topics,
    sections,
    extra_noise: Sequence[str],
    extra_comm: Sequence[str],
    is_val: bool,
) -> dict | None:
    cont_pool = CONTINUATION_TEMPLATES_VAL if is_val else CONTINUATION_TEMPLATES_TRAIN
    sig_pool = EMAIL_SIGNATURES_VAL if is_val else EMAIL_SIGNATURES_TRAIN

    fam_roll = rng.random()

    # 1. Unmarked commentary + inline verse paraphrase (22%)
    if fam_roll < 0.22:
        c_txt = sample_commentary(rng, is_val, entities, topics, extra_comm)
        p_txt = sample_paraphrase(verses, pop_verses, sections, syn_map, rng)
        rel = rng.choice([REL_ALLUDES, REL_ALLUDES, REL_PARALLEL, REL_SEE, REL_CONTRASTS])
        reverse = rng.random() < 0.30
        use_dash = rng.random() < 0.35
        unpunct = rng.random() < 0.55

        segs: List[Segment] = []
        if rng.random() < 0.35:
            segs.append(Segment(format_random_ref(books, rng, spoken=rng.random() < 0.3), ROLE_REF_CUE, BORDER_THOUGHT, 0, REL_SEE, "\n" if rng.random() < 0.6 else " "))
        if not reverse:
            left = c_txt.rstrip(".!?")
            if use_dash and not unpunct:
                left = left + " —"
            elif not unpunct:
                left = left + rng.choice([",", ";", "."])
            segs.append(Segment(left, ROLE_COMMENTARY, BORDER_CLAUSE, 0, REL_SEE, " "))
            segs.append(Segment(p_txt, ROLE_PARAPHRASE, BORDER_NONE, 0, rel, " "))
        else:
            left = p_txt.rstrip(".!?") + ("" if unpunct else rng.choice([" —", ".", ","]))
            segs.append(Segment(left, ROLE_PARAPHRASE, BORDER_CLAUSE, 0, rel, " "))
            segs.append(Segment(c_txt, ROLE_COMMENTARY, BORDER_NONE, 1, REL_SEE, " "))

        if rng.random() < 0.25:
            segs[-1].border_after = BORDER_THOUGHT
            segs[-1].joiner_after = "\n" if rng.random() < 0.4 else " "
            segs.append(Segment(rng.choice(cont_pool), ROLE_COMMENTARY, BORDER_NONE, 1))

        segs = maybe_corrupt_surface(segs, rng, 0.55 if unpunct else 0.15, 0.45)
        return compile_segments_to_example(segs, "unmarked_inline_paraphrase")

    # 2. Explicit cue-phrase xref (all 6 rel types) (14%)
    if fam_roll < 0.36:
        cue, rel = rng.choice(XREF_CUES_BY_REL)
        target_is_ref = rng.random() < 0.45
        target_txt = format_random_ref(books, rng) if target_is_ref else sample_paraphrase(verses, pop_verses, sections, syn_map, rng)
        target_role = ROLE_REF_CUE if target_is_ref else ROLE_PARAPHRASE
        segs = []
        if rng.random() < 0.65:
            lead_is_para = rng.random() < 0.40
            lead_txt = sample_paraphrase(verses, pop_verses, sections, syn_map, rng) if lead_is_para else sample_commentary(rng, is_val, entities, topics, extra_comm)
            segs.append(Segment(
                lead_txt.rstrip(".!?") + ("," if rng.random() < 0.5 else ""),
                ROLE_PARAPHRASE if lead_is_para else ROLE_COMMENTARY,
                BORDER_CLAUSE,
                0,
                REL_QUOTES if lead_is_para else REL_SEE,
                "\n" if (cue in ("cf.", "ct.", "->", "<->") and rng.random() < 0.6) else " ",
            ))
        segs.append(Segment(f"{cue} {target_txt}", target_role, BORDER_NONE, 0, rel))
        segs = maybe_corrupt_surface(segs, rng, 0.25, 0.35)
        return compile_segments_to_example(segs, "cue_xref")

    # 3. Scoped sermon / notebook outline (18%)
    if fam_roll < 0.54:
        segs = []
        if rng.random() < 0.55:
            segs.append(Segment(sample_date_meta(rng, is_val), ROLE_DATE_META, BORDER_TOPIC, 0, REL_SEE, "\n"))
        tag = f" #{rng.choice(topics)}" if (topics and rng.random() < 0.45) else ""
        segs.append(Segment(format_random_ref(books, rng) + tag, ROLE_REF_CUE, BORDER_THOUGHT, 0, REL_SEE, "\n"))
        for _ in range(rng.randint(2, 5)):
            bullet = "- " if rng.random() < 0.75 else ""
            item_r = rng.random()
            if item_r < 0.45:
                segs.append(Segment(bullet + sample_commentary(rng, is_val, entities, topics, extra_comm), ROLE_COMMENTARY, BORDER_THOUGHT, 0, REL_SEE, "\n"))
                if rng.random() < 0.35:
                    segs.append(Segment(("- " if bullet else "") + rng.choice(cont_pool), ROLE_COMMENTARY, BORDER_THOUGHT, 1, REL_SEE, "\n"))
            elif item_r < 0.78:
                segs.append(Segment(bullet + sample_paraphrase(verses, pop_verses, sections, syn_map, rng), ROLE_PARAPHRASE, BORDER_THOUGHT, 0, rng.choice([REL_ALLUDES, REL_SEE, REL_PARALLEL]), "\n"))
            elif item_r < 0.90:
                cue, rel = rng.choice([("cf.", REL_SEE), ("ct.", REL_CONTRASTS), ("->", REL_SEE), ("see", REL_SEE)])
                segs.append(Segment(f"{bullet}{cue} {format_random_ref(books, rng)}", ROLE_REF_CUE, BORDER_THOUGHT, 0, rel, "\n"))
            else:
                segs[-1].border_after = BORDER_TOPIC
                segs.append(Segment(bullet + sample_noise(rng, is_val, extra_noise), ROLE_NOISE, BORDER_TOPIC, 0, REL_SEE, "\n"))
        segs = maybe_corrupt_surface(segs, rng, 0.30, 0.30)
        return compile_segments_to_example(segs, "sermon_outline")

    # 4. Unpunctuated voice dictation run-on (16%)
    if fam_roll < 0.70:
        segs = []
        if rng.random() < 0.45:
            segs.append(Segment(format_random_ref(books, rng, spoken=True), ROLE_REF_CUE, BORDER_THOUGHT, 0, REL_SEE, " "))
        for ti in range(rng.randint(2, 4)):
            use_pivot = ti > 0 and rng.random() < 0.45
            piv = (rng.choice(SPOKEN_PIVOTS) + " ") if use_pivot else ""
            if rng.random() < 0.55:
                segs.append(Segment(piv + sample_paraphrase(verses, pop_verses, sections, syn_map, rng), ROLE_PARAPHRASE, BORDER_TOPIC if use_pivot else BORDER_THOUGHT, 0, REL_ALLUDES, " "))
            else:
                segs.append(Segment(piv + sample_commentary(rng, is_val, entities, topics, extra_comm), ROLE_COMMENTARY, BORDER_THOUGHT, 1 if (ti > 0 and not use_pivot and rng.random() < 0.35) else 0, REL_SEE, " "))
        if rng.random() < 0.60:
            segs[-1].border_after = BORDER_TOPIC
            piv = rng.choice(["oh and ", "also ", "and also ", ""])
            segs.append(Segment(piv + sample_noise(rng, is_val, extra_noise), ROLE_NOISE))
        segs = maybe_corrupt_surface(segs, rng, 0.80, 0.75)
        return compile_segments_to_example(segs, "voice_runon")

    # 5. Inbound Email Capture (12%)
    if fam_roll < 0.82:
        segs = []
        if rng.random() < 0.70:
            segs.append(Segment(sample_date_meta(rng, is_val), ROLE_DATE_META, BORDER_TOPIC, 0, REL_SEE, "\n"))
        if rng.random() < 0.55:
            segs.append(Segment(format_random_ref(books, rng), ROLE_REF_CUE, BORDER_THOUGHT, 0, REL_SEE, "\n"))
        segs.append(Segment(sample_commentary(rng, is_val, entities, topics, extra_comm), ROLE_COMMENTARY, BORDER_CLAUSE if rng.random() < 0.5 else BORDER_THOUGHT, 0, REL_SEE, " " if rng.random() < 0.5 else "\n"))
        if rng.random() < 0.65:
            segs.append(Segment(sample_paraphrase(verses, pop_verses, sections, syn_map, rng), ROLE_PARAPHRASE, BORDER_TOPIC, 0, REL_ALLUDES, "\n\n"))
        if rng.random() < 0.50:
            segs[-1].border_after = BORDER_TOPIC
            segs.append(Segment(sample_noise(rng, is_val, extra_noise), ROLE_NOISE, BORDER_TOPIC, 0, REL_SEE, "\n\n"))
        segs[-1].border_after = BORDER_TOPIC
        segs.append(Segment(rng.choice(sig_pool), ROLE_NOISE))
        segs = maybe_corrupt_surface(segs, rng, 0.20, 0.20)
        return compile_segments_to_example(segs, "email_ingest")

    # 6. Hard-Negative Noise & Date Blocks (10%)
    if fam_roll < 0.90:
        segs = []
        if rng.random() < 0.35:
            segs.append(Segment(sample_date_meta(rng, is_val), ROLE_DATE_META, BORDER_TOPIC, 0, REL_SEE, "\n"))
        for _ in range(rng.randint(1, 4)):
            bullet = "- " if rng.random() < 0.45 else ""
            segs.append(Segment(bullet + sample_noise(rng, is_val, extra_noise, allow_vague_devotional=True), ROLE_NOISE, BORDER_THOUGHT, 0, REL_SEE, "\n" if rng.random() < 0.6 else " "))
        segs = maybe_corrupt_surface(segs, rng, 0.40, 0.45)
        return compile_segments_to_example(segs, "noise_trap")

    # 7. Standalone Commentary Paragraphs & Mid-Document Crops (5%)
    # Red-team fix #3: eliminates train/serving skew when `convert.rs` passes a scoped paragraph
    # after stripping its `@REF` header, or when sliding window #2+ starts mid-document!
    if fam_roll < 0.95:
        segs = []
        for si in range(rng.randint(1, 4)):
            is_cont = si > 0 and rng.random() < 0.45
            txt = rng.choice(cont_pool) if is_cont else sample_commentary(rng, is_val, entities, topics, extra_comm)
            segs.append(Segment(txt, ROLE_COMMENTARY, BORDER_THOUGHT, 1 if is_cont else 0, REL_SEE, " " if rng.random() < 0.65 else "\n"))
        if rng.random() < 0.35:
            segs[-1].border_after = BORDER_TOPIC
            segs[-1].joiner_after = "\n"
            segs.append(Segment(sample_noise(rng, is_val, extra_noise), ROLE_NOISE, BORDER_NONE, 0, REL_SEE))
        segs = maybe_corrupt_surface(segs, rng, 0.25, 0.25)
        return compile_segments_to_example(segs, "standalone_commentary")

    # 8. Ref-Prefixed Note + Bare Paraphrase Xref & Multi-Paraphrase Chains (5%)
    segs = []
    if rng.random() < 0.55:
        sep = rng.choice([" -", ":", " —"])
        segs.append(Segment(format_random_ref(books, rng) + sep, ROLE_REF_CUE, BORDER_CLAUSE, 0, REL_SEE, " "))
        segs.append(Segment(sample_commentary(rng, is_val, entities, topics, extra_comm), ROLE_COMMENTARY, BORDER_THOUGHT, 0, REL_SEE, "\n"))
        p_rel = rng.choice([REL_ALLUDES, REL_QUOTES, REL_PARALLEL, REL_FULFILLS, REL_CONTRASTS])
        segs.append(Segment(("- " if rng.random() < 0.6 else "") + sample_paraphrase(verses, pop_verses, sections, syn_map, rng), ROLE_PARAPHRASE, BORDER_NONE, 0, p_rel))
    else:
        for pi in range(rng.randint(2, 3)):
            lead = "and " if (pi > 0 and rng.random() < 0.40) else ""
            segs.append(Segment(lead + sample_paraphrase(verses, pop_verses, sections, syn_map, rng), ROLE_PARAPHRASE, BORDER_THOUGHT, 0, REL_ALLUDES if pi > 0 else REL_QUOTES, " " if rng.random() < 0.65 else "\n"))
    segs = maybe_corrupt_surface(segs, rng, 0.45, 0.40)
    return compile_segments_to_example(segs, "paraphrase_chain")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-count", type=int, default=90000)
    ap.add_argument("--val-count", type=int, default=6000)
    ap.add_argument("--seed", type=int, default=20261222)
    ap.add_argument("--hf-augment", action="store_true", help="Augment noise & commentary pools with real HF corpora")
    ap.add_argument("--corpus", type=Path, default=CORPUS_PATH)
    ap.add_argument("--suggestions", type=Path, default=SUGGESTIONS_PATH)
    ap.add_argument("--canon-cache", type=Path, default=CANON_CACHE_PATH)
    ap.add_argument("--out-dir", type=Path, default=ROOT / "scripts" / "ml" / ".cache" / "dataset")
    args = ap.parse_args()

    verses, books, syn_map, entities, topics, sections, popular_refs = load_resources(
        args.corpus, args.suggestions, args.canon_cache
    )
    tr_noise, va_noise, tr_comm, va_comm = load_optional_hf_augment(verses) if args.hf_augment else ([], [], [], [])

    train_verses = [v for v in verses if not is_val_verse(v[0])]
    val_verses = [v for v in verses if is_val_verse(v[0])]
    train_pop = [v for v in train_verses if v[0] in popular_refs]
    val_pop = [v for v in val_verses if v[0] in popular_refs]
    # Red-team fix #4: split section titles strictly by chapter holdout hash too!
    train_sections = [s for s in sections if not is_val_verse(s[0])]
    val_sections = [s for s in sections if is_val_verse(s[0])]

    args.out_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(args.seed)

    def build_split(count: int, v_pool, p_pool, sec_pool, x_noise, x_comm, is_val: bool, out_path: Path):
        written = 0
        fam_counts: Dict[str, int] = {}
        role_counts = [0] * 5
        border_counts = [0] * 4
        with gzip.open(out_path, "wt", encoding="utf-8", compresslevel=6) as f:
            while written < count:
                ex = generate_example(rng, v_pool, p_pool, books, syn_map, entities, topics, sec_pool, x_noise, x_comm, is_val)
                if ex is None:
                    continue
                f.write(json.dumps(ex, ensure_ascii=False) + "\n")
                written += 1
                fam_counts[ex["family"]] = fam_counts.get(ex["family"], 0) + 1
                for r in ex["roles"]:
                    role_counts[r] += 1
                for b in ex["borders"]:
                    border_counts[b] += 1
        return written, fam_counts, role_counts, border_counts

    tr_n, tr_fam, tr_roles, tr_borders = build_split(args.train_count, train_verses, train_pop, train_sections, tr_noise, tr_comm, False, args.out_dir / "train.jsonl.gz")
    va_n, va_fam, va_roles, va_borders = build_split(args.val_count, val_verses, val_pop, val_sections, va_noise, va_comm, True, args.out_dir / "val.jsonl.gz")

    bible_vocab_words = set()
    for _, bsb, kjv, _ in verses:
        for txt in (bsb, kjv):
            for w in re.findall(r"[A-Za-z]+", txt.lower()):
                bible_vocab_words.add(w)
    (args.out_dir / "bible_words.txt").write_text("\n".join(sorted(bible_vocab_words)) + "\n", "utf-8")

    summary = {
        "train": {"count": tr_n, "families": tr_fam, "roles": tr_roles, "borders": tr_borders},
        "val": {"count": va_n, "families": va_fam, "roles": va_roles, "borders": va_borders},
        "hf_augment": {"tr_noise": len(tr_noise), "va_noise": len(va_noise), "tr_comm": len(tr_comm), "va_comm": len(va_comm)},
        "bible_unique_words": len(bible_vocab_words),
    }
    (args.out_dir / "dataset_meta.json").write_text(json.dumps(summary, indent=2), "utf-8")
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":
    main()
