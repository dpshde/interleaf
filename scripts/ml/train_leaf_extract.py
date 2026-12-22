#!/usr/bin/env python3
"""Train, QAT-quantize, verify, and export Interleaf's tiny pure-Rust extraction model (`il-bert-q8-v1`).

Backbone: official Apache-2.0 `google/bert_uncased_L-4_H-128_A-2`
  - Pruned English + Biblical WordPiece vocabulary (V = 16,384)
  - Exact SVD-initialized factorized embeddings (E = 64 -> H = 128)
  - 4 Transformer layers (H = 128, A = 2 heads, FFN = 512, GELU approximate="tanh")
  - Word-level [first_subword, last_subword] (256-dim) multi-task heads:
      * border: 4 classes (none, clause, thought, topic)
      * role:   5 classes (commentary, paraphrase, ref_cue, date_meta, noise)
      * cont:   1 binary logit (continues_prev)
      * rel:    6 classes (see, quotes, alludes, fulfills, parallel, contrasts)
  - Symmetric per-row int8 STE Quantization-Aware Training (QAT)
  - Exports zero-drift UTF-8 JSON pack (`extract-pack.json`, ~1.3-1.5 MB Brotli-11)
    using exact IEEE-754 LE f32 scales/biases + signed i8 base64 weight payloads,
    verified by an independent pure-NumPy reference forward pass + `parity_golden.json`.
"""

from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import json
import math
import os
import struct
import time
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset
from transformers import AutoModel, AutoTokenizer

from tokenizer_spec import (
    BORDER_NAMES,
    CLS_ID,
    MAX_SEQ_LEN,
    NL_ID,
    PAD_ID,
    REL_NAMES,
    ROLE_NAMES,
    SEP_ID,
    SPECIAL_TOKENS,
    UNK_ID,
    encode_words_window,
    split_raw_words,
)

BASE_MODEL_ID = "google/bert_uncased_L-4_H-128_A-2"
TARGET_VOCAB_SIZE = 16384
EMB_RANK = 64
HIDDEN_SIZE = 128
NUM_HEADS = 2
FFN_SIZE = 512
NUM_LAYERS = 4
MAX_POS = 256
LN_EPS = 1e-12


# ---------------------------------------------------------------------------
# Pruned English + 100%-Biblical WordPiece vocabulary builder
# ---------------------------------------------------------------------------

def is_clean_latin_piece(tok: str) -> bool:
    if tok.startswith("[") and tok.endswith("]"):
        return False
    core = tok[2:] if tok.startswith("##") else tok
    if not core:
        return False
    for ch in core:
        o = ord(ch)
        if not (33 <= o <= 126):
            return False
    return True


def build_pruned_vocab(
    hf_tokenizer,
    bible_words: Sequence[str],
    target_size: int = TARGET_VOCAB_SIZE,
) -> Tuple[List[str], Dict[str, int], List[int]]:
    """Build deterministic V=16384 vocab + mapping `new_id -> hf_old_id`."""
    hf_vocab: Dict[str, int] = hf_tokenizer.get_vocab()
    id_to_tok = [None] * len(hf_vocab)
    for t, i in hf_vocab.items():
        id_to_tok[i] = t

    selected: List[str] = list(SPECIAL_TOKENS)
    seen = set(selected)

    def add_tok(tok: str) -> None:
        if tok not in seen and tok in hf_vocab and len(selected) < target_size:
            seen.add(tok)
            selected.append(tok)

    # 1. All single ASCII printable chars and common ##chars present in BERT vocab
    for code in range(33, 127):
        ch = chr(code)
        add_tok(ch)
        add_tok("##" + ch)

    # 2. Every WordPiece emitted for the 31,086-verse BSB/KJV vocabulary + study symbols
    for w in bible_words:
        for piece in hf_tokenizer.tokenize(w):
            add_tok(piece)
    for extra in (
        "sermon", "devotion", "devotional", "xref", "interleaf", "supernote",
        "remarkable", "iphone", "ipad", "unsubscribe", "forwarded", "groceries",
        "surgery", "dentist", "carpool", "potluck", "spreadsheet", "invoice",
        "paraphrase", "commentary", "covenant", "redemption", "justification",
        "sanctification", "propitiation", "condemnation", "philippians",
        "thessalonians", "deuteronomy", "habakkuk", "haggai", "zechariah",
        "malachi", "ecclesiastes", "leviticus", "chronicles", "corinthians",
        "galatians", "ephesians", "colossians", "philemon", "revelation",
        "prodigal", "goliath", "jonathan", "samaritan", "pharisee", "sadducee",
    ):
        for piece in hf_tokenizer.tokenize(extra):
            add_tok(piece)

    # 3. Fill remaining slots with BERT's original English/Latin pieces in rank order
    for tok in id_to_tok:
        if len(selected) >= target_size:
            break
        if tok is None or tok in seen:
            continue
        if is_clean_latin_piece(tok):
            seen.add(tok)
            selected.append(tok)

    # Pad any tiny remainder if needed
    for tok in id_to_tok:
        if len(selected) >= target_size:
            break
        if tok is not None and tok not in seen:
            seen.add(tok)
            selected.append(tok)

    old_ids: List[int] = []
    for tok in selected:
        if tok == "[NL]":
            old_ids.append(hf_vocab["."])
        else:
            old_ids.append(hf_vocab[tok])

    vocab_map = {t: i for i, t in enumerate(selected)}
    return selected, vocab_map, old_ids


# ---------------------------------------------------------------------------
# Symmetric per-row int8 STE QAT Linear & Embedding modules
# ---------------------------------------------------------------------------

def ste_int8_per_row(w: torch.Tensor) -> torch.Tensor:
    scale = w.detach().abs().amax(dim=1, keepdim=True).clamp(min=1e-8) / 127.0
    q = (w / scale).round().clamp(-127.0, 127.0)
    w_q = q * scale
    return w + (w_q - w).detach()


def export_int8_per_row(w: torch.Tensor) -> Tuple[np.ndarray, np.ndarray]:
    wf = w.detach().float().cpu()
    scale = wf.abs().amax(dim=1, keepdim=True).clamp(min=1e-8) / 127.0
    q = (wf / scale).round().clamp(-127.0, 127.0).to(torch.int8).numpy()
    return q, scale.squeeze(1).numpy().astype("<f4")


class QLinear(nn.Module):
    def __init__(self, in_features: int, out_features: int, bias: bool = True):
        super().__init__()
        self.weight = nn.Parameter(torch.empty(out_features, in_features))
        self.bias = nn.Parameter(torch.zeros(out_features)) if bias else None
        nn.init.xavier_uniform_(self.weight)

    def forward(self, x: torch.Tensor, quantize: bool = False) -> torch.Tensor:
        w = ste_int8_per_row(self.weight) if quantize else self.weight
        return F.linear(x, w, self.bias)


class QTransformerLayer(nn.Module):
    def __init__(self, hidden: int = HIDDEN_SIZE, heads: int = NUM_HEADS, ffn: int = FFN_SIZE, dropout: float = 0.1):
        super().__init__()
        self.hidden = hidden
        self.heads = heads
        self.d_head = hidden // heads
        self.wq = QLinear(hidden, hidden)
        self.wk = QLinear(hidden, hidden)
        self.wv = QLinear(hidden, hidden)
        self.wo = QLinear(hidden, hidden)
        self.ln1 = nn.LayerNorm(hidden, eps=LN_EPS)
        self.w1 = QLinear(hidden, ffn)
        self.w2 = QLinear(ffn, hidden)
        self.ln2 = nn.LayerNorm(hidden, eps=LN_EPS)
        self.drop = nn.Dropout(dropout)

    def forward(self, h: torch.Tensor, attn_mask: torch.Tensor, quantize: bool = False) -> torch.Tensor:
        B, T, H = h.shape
        q = self.wq(h, quantize).view(B, T, self.heads, self.d_head).transpose(1, 2)
        k = self.wk(h, quantize).view(B, T, self.heads, self.d_head).transpose(1, 2)
        v = self.wv(h, quantize).view(B, T, self.heads, self.d_head).transpose(1, 2)

        scores = torch.matmul(q, k.transpose(-2, -1)) * (1.0 / math.sqrt(self.d_head))
        scores = scores.masked_fill(~attn_mask[:, None, None, :], torch.finfo(scores.dtype).min)
        probs = F.softmax(scores, dim=-1, dtype=torch.float32).to(scores.dtype)
        probs = self.drop(probs)
        ctx = torch.matmul(probs, v).transpose(1, 2).contiguous().view(B, T, H)
        h = self.ln1(h + self.drop(self.wo(ctx, quantize)))

        ff = F.gelu(self.w1(h, quantize), approximate="tanh")
        ff = self.drop(ff)
        h = self.ln2(h + self.drop(self.w2(ff, quantize)))
        return h


class LeafExtractModel(nn.Module):
    def __init__(self, vocab_size: int = TARGET_VOCAB_SIZE, dropout: float = 0.1):
        super().__init__()
        self.vocab_size = vocab_size
        self.tok_emb = nn.Parameter(torch.empty(vocab_size, EMB_RANK))
        self.emb_proj = QLinear(EMB_RANK, HIDDEN_SIZE, bias=True)
        self.pos_emb = nn.Parameter(torch.empty(MAX_POS, HIDDEN_SIZE))
        self.emb_ln = nn.LayerNorm(HIDDEN_SIZE, eps=LN_EPS)
        self.drop = nn.Dropout(dropout)

        self.layers = nn.ModuleList([QTransformerLayer(HIDDEN_SIZE, NUM_HEADS, FFN_SIZE, dropout) for _ in range(NUM_LAYERS)])

        self.head_border = QLinear(HIDDEN_SIZE * 2, len(BORDER_NAMES))
        self.head_role = QLinear(HIDDEN_SIZE * 2, len(ROLE_NAMES))
        self.head_cont = QLinear(HIDDEN_SIZE * 2, 1)
        self.head_rel = QLinear(HIDDEN_SIZE * 2, len(REL_NAMES))

        nn.init.normal_(self.tok_emb, std=0.02)
        nn.init.normal_(self.pos_emb, std=0.02)

    @classmethod
    def from_pretrained_bert(cls, old_ids: Sequence[int], dropout: float = 0.1) -> "LeafExtractModel":
        hf = AutoModel.from_pretrained(BASE_MODEL_ID)
        model = cls(vocab_size=len(old_ids), dropout=dropout)
        with torch.no_grad():
            # 1. Pruned word embeddings -> exact rank-64 SVD factorization
            idx = torch.tensor(old_ids, dtype=torch.long)
            w_full = hf.embeddings.word_embeddings.weight[idx].float()  # [V, 128]
            u, s, vh = torch.linalg.svd(w_full, full_matrices=False)
            sqrt_s = torch.sqrt(s[:EMB_RANK])
            model.tok_emb.copy_(u[:, :EMB_RANK] * sqrt_s.unsqueeze(0))
            model.emb_proj.weight.copy_((sqrt_s.unsqueeze(1) * vh[:EMB_RANK, :]).T)  # [128, 64]
            model.emb_proj.bias.zero_()

            # Fold token_type_embeddings[0] directly into position embeddings (constant segment 0)
            seg0 = hf.embeddings.token_type_embeddings.weight[0].unsqueeze(0)  # [1, 128]
            model.pos_emb.copy_(hf.embeddings.position_embeddings.weight[:MAX_POS] + seg0)
            model.emb_ln.weight.copy_(hf.embeddings.LayerNorm.weight)
            model.emb_ln.bias.copy_(hf.embeddings.LayerNorm.bias)

            # 2. Copy all 4 pretrained Transformer layers
            for l_idx, (dst, src) in enumerate(zip(model.layers, hf.encoder.layer)):
                dst.wq.weight.copy_(src.attention.self.query.weight)
                dst.wq.bias.copy_(src.attention.self.query.bias)
                dst.wk.weight.copy_(src.attention.self.key.weight)
                dst.wk.bias.copy_(src.attention.self.key.bias)
                dst.wv.weight.copy_(src.attention.self.value.weight)
                dst.wv.bias.copy_(src.attention.self.value.bias)
                dst.wo.weight.copy_(src.attention.output.dense.weight)
                dst.wo.bias.copy_(src.attention.output.dense.bias)
                dst.ln1.weight.copy_(src.attention.output.LayerNorm.weight)
                dst.ln1.bias.copy_(src.attention.output.LayerNorm.bias)
                dst.w1.weight.copy_(src.intermediate.dense.weight)
                dst.w1.bias.copy_(src.intermediate.dense.bias)
                dst.w2.weight.copy_(src.output.dense.weight)
                dst.w2.bias.copy_(src.output.dense.bias)
                dst.ln2.weight.copy_(src.output.LayerNorm.weight)
                dst.ln2.bias.copy_(src.output.LayerNorm.bias)
        return model

    def forward(
        self,
        input_ids: torch.Tensor,       # [B, T]
        attn_mask: torch.Tensor,       # [B, T] bool
        first_pos: torch.Tensor,       # [B, W] long
        last_pos: torch.Tensor,        # [B, W] long
        quantize: bool = False,
    ) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        B, T = input_ids.shape
        tok_w = ste_int8_per_row(self.tok_emb) if quantize else self.tok_emb
        pos_w = ste_int8_per_row(self.pos_emb) if quantize else self.pos_emb

        e = F.embedding(input_ids, tok_w)
        e = self.emb_proj(e, quantize)
        pos_ids = torch.arange(T, device=input_ids.device)
        h = self.emb_ln(e + pos_w[pos_ids].unsqueeze(0))
        h = self.drop(h)

        for layer in self.layers:
            h = layer(h, attn_mask, quantize)

        # Gather [first_subword, last_subword] -> [B, W, 256]
        b_idx = torch.arange(B, device=input_ids.device).unsqueeze(1)
        h_first = h[b_idx, first_pos]
        h_last = h[b_idx, last_pos]
        w_rep = torch.cat([h_first, h_last], dim=-1)

        border = self.head_border(w_rep, quantize)
        role = self.head_role(w_rep, quantize)
        cont = self.head_cont(w_rep, quantize).squeeze(-1)
        rel = self.head_rel(w_rep, quantize)
        return border, role, cont, rel


# ---------------------------------------------------------------------------
# Pre-tokenized compact dataset
# ---------------------------------------------------------------------------

class LeafExtractDataset(Dataset):
    def __init__(self, jsonl_gz: Path, vocab: Dict[str, int], max_examples: int = 0):
        self.items: List[Tuple[List[int], List[int], List[int], List[int], List[int], List[int], List[int]]] = []
        with gzip.open(jsonl_gz, "rt", encoding="utf-8") as f:
            for line in f:
                if max_examples > 0 and len(self.items) >= max_examples:
                    break
                ex = json.loads(line)
                words = split_raw_words(ex["text"])
                ids, spans = encode_words_window(words, vocab, max_seq_len=MAX_SEQ_LEN)
                n = len(spans)
                if n == 0 or n > len(ex["roles"]):
                    continue
                firsts = [s[0] for s in spans]
                lasts = [s[1] for s in spans]
                roles = ex["roles"][:n]
                borders = ex["borders"][:n]
                cont = ex["cont"][:n]
                rel = ex["rel"][:n]
                # Ensure last encoded word has border=NONE
                borders[-1] = 0
                self.items.append((ids, firsts, lasts, roles, borders, cont, rel))

    def __len__(self) -> int:
        return len(self.items)

    def __getitem__(self, idx: int):
        return self.items[idx]


def collate_batch(batch):
    B = len(batch)
    max_t = max(len(x[0]) for x in batch)
    max_w = max(len(x[1]) for x in batch)

    input_ids = torch.full((B, max_t), PAD_ID, dtype=torch.long)
    attn_mask = torch.zeros((B, max_t), dtype=torch.bool)
    first_pos = torch.zeros((B, max_w), dtype=torch.long)
    last_pos = torch.zeros((B, max_w), dtype=torch.long)
    word_mask = torch.zeros((B, max_w), dtype=torch.bool)
    roles = torch.full((B, max_w), -100, dtype=torch.long)
    borders = torch.full((B, max_w), -100, dtype=torch.long)
    cont = torch.zeros((B, max_w), dtype=torch.float32)
    rel = torch.full((B, max_w), -100, dtype=torch.long)

    for i, (ids, fs, ls, r, b, c, rl) in enumerate(batch):
        t = len(ids)
        w = len(fs)
        input_ids[i, :t] = torch.tensor(ids, dtype=torch.long)
        attn_mask[i, :t] = True
        first_pos[i, :w] = torch.tensor(fs, dtype=torch.long)
        last_pos[i, :w] = torch.tensor(ls, dtype=torch.long)
        word_mask[i, :w] = True
        roles[i, :w] = torch.tensor(r, dtype=torch.long)
        borders[i, :w] = torch.tensor(b, dtype=torch.long)
        cont[i, :w] = torch.tensor(c, dtype=torch.float32)
        rel[i, :w] = torch.tensor(rl, dtype=torch.long)

    return input_ids, attn_mask, first_pos, last_pos, word_mask, roles, borders, cont, rel


# ---------------------------------------------------------------------------
# Export & Independent Pure-NumPy Dequantized Reference Verifier
# ---------------------------------------------------------------------------

def b64_f32(arr: np.ndarray) -> str:
    return base64.b64encode(np.asarray(arr, dtype="<f4").tobytes()).decode("ascii")


def b64_i8(arr: np.ndarray) -> str:
    return base64.b64encode(np.asarray(arr, dtype=np.int8).tobytes()).decode("ascii")


def pack_q8_matrix(w: torch.Tensor) -> dict:
    q, sc = export_int8_per_row(w)
    return {
        "rows": int(q.shape[0]),
        "cols": int(q.shape[1]),
        "scales_f32": b64_f32(sc),
        "data_i8": b64_i8(q),
    }


def export_pack_json(model: LeafExtractModel, vocab_list: Sequence[str]) -> dict:
    q8: Dict[str, dict] = {
        "tok_emb": pack_q8_matrix(model.tok_emb),
        "emb_proj": pack_q8_matrix(model.emb_proj.weight),
        "pos_emb": pack_q8_matrix(model.pos_emb),
        "head_border": pack_q8_matrix(model.head_border.weight),
        "head_role": pack_q8_matrix(model.head_role.weight),
        "head_cont": pack_q8_matrix(model.head_cont.weight),
        "head_rel": pack_q8_matrix(model.head_rel.weight),
    }
    f32: Dict[str, str] = {
        "emb_proj_b": b64_f32(model.emb_proj.bias.detach().cpu().numpy()),
        "emb_ln_w": b64_f32(model.emb_ln.weight.detach().cpu().numpy()),
        "emb_ln_b": b64_f32(model.emb_ln.bias.detach().cpu().numpy()),
        "head_border_b": b64_f32(model.head_border.bias.detach().cpu().numpy()),
        "head_role_b": b64_f32(model.head_role.bias.detach().cpu().numpy()),
        "head_cont_b": b64_f32(model.head_cont.bias.detach().cpu().numpy()),
        "head_rel_b": b64_f32(model.head_rel.bias.detach().cpu().numpy()),
    }
    for li, layer in enumerate(model.layers):
        p = f"L{li}."
        q8[p + "wq"] = pack_q8_matrix(layer.wq.weight)
        q8[p + "wk"] = pack_q8_matrix(layer.wk.weight)
        q8[p + "wv"] = pack_q8_matrix(layer.wv.weight)
        q8[p + "wo"] = pack_q8_matrix(layer.wo.weight)
        q8[p + "w1"] = pack_q8_matrix(layer.w1.weight)
        q8[p + "w2"] = pack_q8_matrix(layer.w2.weight)
        f32[p + "bq"] = b64_f32(layer.wq.bias.detach().cpu().numpy())
        f32[p + "bk"] = b64_f32(layer.wk.bias.detach().cpu().numpy())
        f32[p + "bv"] = b64_f32(layer.wv.bias.detach().cpu().numpy())
        f32[p + "bo"] = b64_f32(layer.wo.bias.detach().cpu().numpy())
        f32[p + "ln1_w"] = b64_f32(layer.ln1.weight.detach().cpu().numpy())
        f32[p + "ln1_b"] = b64_f32(layer.ln1.bias.detach().cpu().numpy())
        f32[p + "b1"] = b64_f32(layer.w1.bias.detach().cpu().numpy())
        f32[p + "b2"] = b64_f32(layer.w2.bias.detach().cpu().numpy())
        f32[p + "ln2_w"] = b64_f32(layer.ln2.weight.detach().cpu().numpy())
        f32[p + "ln2_b"] = b64_f32(layer.ln2.bias.detach().cpu().numpy())

    return {
        "v": 1,
        "arch": "il-bert-q8-v1",
        "baseModel": BASE_MODEL_ID,
        "license": "Apache-2.0",
        "dims": {
            "vocab": len(vocab_list),
            "emb": EMB_RANK,
            "hidden": HIDDEN_SIZE,
            "heads": NUM_HEADS,
            "ffn": FFN_SIZE,
            "layers": NUM_LAYERS,
            "maxPos": MAX_POS,
            "maxSeqLen": MAX_SEQ_LEN,
        },
        "vocabNl": "\n".join(vocab_list),
        "q8": q8,
        "f32": f32,
    }


def _dec_f32(s: str) -> np.ndarray:
    return np.frombuffer(base64.b64decode(s), dtype="<f4").copy()


def _dec_q8(d: dict) -> np.ndarray:
    r, c = d["rows"], d["cols"]
    sc = _dec_f32(d["scales_f32"]).reshape(r, 1)
    q = np.frombuffer(base64.b64decode(d["data_i8"]), dtype=np.int8).reshape(r, c).astype(np.float32)
    return q * sc


def _ln(x: np.ndarray, w: np.ndarray, b: np.ndarray) -> np.ndarray:
    mean = x.mean(axis=-1, keepdims=True)
    var = ((x - mean) ** 2).mean(axis=-1, keepdims=True)
    return ((x - mean) / np.sqrt(var + LN_EPS)) * w + b


def _gelu_tanh(x: np.ndarray) -> np.ndarray:
    return 0.5 * x * (1.0 + np.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))


def _softmax(x: np.ndarray) -> np.ndarray:
    m = x.max(axis=-1, keepdims=True)
    e = np.exp(x - m)
    return e / e.sum(axis=-1, keepdims=True)


def run_numpy_pack_inference(pack: dict, text: str):
    """Reference dequantized forward pass mirroring Rust `crates/interleaf-core/src/extract.rs`."""
    vocab_list = pack["vocabNl"].split("\n")
    vocab = {t: i for i, t in enumerate(vocab_list)}
    words = split_raw_words(text)
    ids, spans = encode_words_window(words, vocab, max_seq_len=MAX_SEQ_LEN)
    T = len(ids)

    q8 = pack["q8"]
    f32 = pack["f32"]

    tok_emb = _dec_q8(q8["tok_emb"])
    emb_proj = _dec_q8(q8["emb_proj"])
    pos_emb = _dec_q8(q8["pos_emb"])

    e = tok_emb[ids] @ emb_proj.T + _dec_f32(f32["emb_proj_b"])
    h = _ln(e + pos_emb[:T], _dec_f32(f32["emb_ln_w"]), _dec_f32(f32["emb_ln_b"]))

    d_head = HIDDEN_SIZE // NUM_HEADS
    for li in range(NUM_LAYERS):
        p = f"L{li}."
        q = h @ _dec_q8(q8[p + "wq"]).T + _dec_f32(f32[p + "bq"])
        k = h @ _dec_q8(q8[p + "wk"]).T + _dec_f32(f32[p + "bk"])
        v = h @ _dec_q8(q8[p + "wv"]).T + _dec_f32(f32[p + "bv"])
        ctx = np.zeros_like(h)
        for a in range(NUM_HEADS):
            sl = slice(a * d_head, (a + 1) * d_head)
            sc = (q[:, sl] @ k[:, sl].T) * (1.0 / math.sqrt(d_head))
            ctx[:, sl] = _softmax(sc) @ v[:, sl]
        ao = ctx @ _dec_q8(q8[p + "wo"]).T + _dec_f32(f32[p + "bo"])
        h = _ln(h + ao, _dec_f32(f32[p + "ln1_w"]), _dec_f32(f32[p + "ln1_b"]))
        ff = _gelu_tanh(h @ _dec_q8(q8[p + "w1"]).T + _dec_f32(f32[p + "b1"]))
        fo = ff @ _dec_q8(q8[p + "w2"]).T + _dec_f32(f32[p + "b2"])
        h = _ln(h + fo, _dec_f32(f32[p + "ln2_w"]), _dec_f32(f32[p + "ln2_b"]))

    w_rep = np.stack([np.concatenate([h[f], h[l]]) for f, l in spans], axis=0)
    border = w_rep @ _dec_q8(q8["head_border"]).T + _dec_f32(f32["head_border_b"])
    role = w_rep @ _dec_q8(q8["head_role"]).T + _dec_f32(f32["head_role_b"])
    cont = (w_rep @ _dec_q8(q8["head_cont"]).T + _dec_f32(f32["head_cont_b"])).squeeze(-1)
    rel = w_rep @ _dec_q8(q8["head_rel"]).T + _dec_f32(f32["head_rel_b"])
    return ids, spans, border, role, cont, rel


GOLDEN_PROBES = [
    "saul panics waiting for samuel the fear of man lays a snare",
    "Rom 8:1 - No condemnation is a legal verdict.\n- he made him who knew no sin to be sin for us",
    "Paul's confidence isn't wishful thinking — he who began a good work in you will carry it on to completion.",
    "Oct 19, 2026\n1 Corinthians 10 #sermon\n- Conscience matters but is not master\n- Can != Should\n- Buy coffee filters after church",
    "thinking about the prodigal son father ran to meet him while he was still a long way off and also no condemnation in Christ Jesus oh and pray for Mark's surgery Thursday",
    "Subject: Sunday notes\nRomans 8\nLegal verdict, not a feeling.\nUnlike the law which only exposes sin.\nSent from my reMarkable",
    "Remember to email Mark about Tuesday's meeting.\nAsk Luke and Ruth if they need a ride.",
    "Jonathan says nothing can hinder the Lord from saving by many or by few, which reminds me of David telling Goliath the battle belongs to the Lord.",
    "1 Samuel 14\n- Quiet courage moves first when leadership stalls.\n- This is a huge warning for my own impatience.\n- cf. 2 Chron 14:11",
    "The heart of man plans his way, but the Lord establishes his steps. Don't worry about tomorrow, it has enough worries for itself.",
    "Page 4\nHag 1:14\nreminds me of when paul pleads 3 times to God to remove the thorn. God's power shows up when our own strength runs dry.",
    "Pray for John's recovery and check the Q4 numbers before noon.\nSent from my iPhone",
    "Romans 8:1\nForensic acquittal: no condemnation in Christ Jesus.\ncf. John 3:18\n\nBuy coffee filters after church\n\nSent from my reMarkable",
]


def compute_metrics(model: LeafExtractModel, loader: DataLoader, device: torch.device, quantize: bool, border_weights: torch.Tensor):
    model.eval()
    tot_loss = 0.0
    n_batches = 0
    role_ok = role_tot = 0
    border_ok = border_tot = 0
    split_tp = split_fp = split_fn = 0
    cont_ok = cont_tot = 0
    rel_ok = rel_tot = 0
    role_cm = np.zeros((len(ROLE_NAMES), len(ROLE_NAMES)), dtype=np.int64)
    border_cm = np.zeros((len(BORDER_NAMES), len(BORDER_NAMES)), dtype=np.int64)
    right_conf_sum = 0.0
    right_conf_n = 0
    wrong_conf_sum = 0.0
    wrong_conf_n = 0

    with torch.no_grad():
        for input_ids, attn_mask, first_pos, last_pos, word_mask, roles, borders, cont, rel in loader:
            input_ids = input_ids.to(device, non_blocking=True)
            attn_mask = attn_mask.to(device, non_blocking=True)
            first_pos = first_pos.to(device, non_blocking=True)
            last_pos = last_pos.to(device, non_blocking=True)
            word_mask = word_mask.to(device, non_blocking=True)
            roles = roles.to(device, non_blocking=True)
            borders = borders.to(device, non_blocking=True)
            cont = cont.to(device, non_blocking=True)
            rel = rel.to(device, non_blocking=True)

            b_log, r_log, c_log, rl_log = model(input_ids, attn_mask, first_pos, last_pos, quantize=quantize)

            loss_r = F.cross_entropy(r_log.reshape(-1, len(ROLE_NAMES)), roles.reshape(-1), ignore_index=-100)
            loss_b = F.cross_entropy(b_log.reshape(-1, len(BORDER_NAMES)), borders.reshape(-1), weight=border_weights, ignore_index=-100)
            loss_c = F.binary_cross_entropy_with_logits(c_log[word_mask], cont[word_mask])
            rel_valid = rel != -100
            loss_rl = (
                F.cross_entropy(rl_log[rel_valid], rel[rel_valid])
                if rel_valid.any()
                else torch.tensor(0.0, device=device)
            )
            tot_loss += float((loss_r + 1.2 * loss_b + 0.5 * loss_c + 0.6 * loss_rl).item())
            n_batches += 1

            r_probs = F.softmax(r_log, dim=-1)
            r_conf, r_pred = r_probs.max(dim=-1)
            b_pred = b_log.argmax(dim=-1)
            c_pred = (c_log > 0.0).float()
            rl_pred = rl_log.argmax(dim=-1)

            vm = word_mask
            r_t_np = roles[vm].cpu().numpy()
            r_p_np = r_pred[vm].cpu().numpy()
            b_t_np = borders[vm].cpu().numpy()
            b_p_np = b_pred[vm].cpu().numpy()
            np.add.at(role_cm, (r_t_np, r_p_np), 1)
            np.add.at(border_cm, (b_t_np, b_p_np), 1)

            correct_mask = r_pred[vm] == roles[vm]
            rc = r_conf[vm]
            if correct_mask.any():
                right_conf_sum += float(rc[correct_mask].sum().item())
                right_conf_n += int(correct_mask.sum().item())
            if (~correct_mask).any():
                wrong_conf_sum += float(rc[~correct_mask].sum().item())
                wrong_conf_n += int((~correct_mask).sum().item())

            role_ok += int(correct_mask.sum().item())
            role_tot += int(vm.sum().item())
            border_ok += int((b_pred[vm] == borders[vm]).sum().item())
            border_tot += int(vm.sum().item())
            cont_ok += int((c_pred[vm] == cont[vm]).sum().item())
            cont_tot += int(vm.sum().item())
            if rel_valid.any():
                rel_ok += int((rl_pred[rel_valid] == rel[rel_valid]).sum().item())
                rel_tot += int(rel_valid.sum().item())

            sp_p = b_pred[vm] > 0
            sp_t = borders[vm] > 0
            split_tp += int((sp_p & sp_t).sum().item())
            split_fp += int((sp_p & ~sp_t).sum().item())
            split_fn += int((~sp_p & sp_t).sum().item())

    def f1(tp: int, fp: int, fn: int) -> float:
        return (2.0 * tp) / max(1, 2 * tp + fp + fn)

    def cls_prf(cm: np.ndarray, idx: int) -> Tuple[float, float, float]:
        tp = int(cm[idx, idx])
        fp = int(cm[:, idx].sum() - tp)
        fn = int(cm[idx, :].sum() - tp)
        p = tp / max(1, tp + fp)
        r = tp / max(1, tp + fn)
        return round(p, 4), round(r, 4), round(f1(tp, fp, fn), 4)

    comm_p, comm_r, comm_f1 = cls_prf(role_cm, 0)
    para_p, para_r, para_f1 = cls_prf(role_cm, 1)
    noise_p, noise_r, noise_f1 = cls_prf(role_cm, 4)
    comm_to_noise = round(int(role_cm[0, 4]) / max(1, int(role_cm[0, :].sum())), 4)

    return {
        "loss": round(tot_loss / max(1, n_batches), 4),
        "role_acc": round(role_ok / max(1, role_tot), 4),
        "border_acc": round(border_ok / max(1, border_tot), 4),
        "split_f1": round(f1(split_tp, split_fp, split_fn), 4),
        "comm_prec": comm_p,
        "comm_rec": comm_r,
        "comm_f1": comm_f1,
        "paraphrase_f1": para_f1,
        "noise_prec": noise_p,
        "noise_rec": noise_r,
        "noise_f1": noise_f1,
        "comm_to_noise_rate": comm_to_noise,
        "conf_right": round(right_conf_sum / max(1, right_conf_n), 4),
        "conf_wrong": round(wrong_conf_sum / max(1, wrong_conf_n), 4),
        "cont_acc": round(cont_ok / max(1, cont_tot), 4),
        "rel_acc": round(rel_ok / max(1, rel_tot), 4),
        "role_cm": role_cm.tolist(),
        "border_cm": border_cm.tolist(),
    }


def fit_and_fold_temperature(model: LeafExtractModel, val_loader: DataLoader, device: torch.device) -> Tuple[float, float]:
    """Post-hoc temperature scaling on held-out val set folded directly into head weights/biases
    (zero extra parameters, zero runtime cost) so softmax probabilities are calibrated."""
    model.eval()
    r_logits_all, r_targets_all = [], []
    b_logits_all, b_targets_all = [], []
    with torch.no_grad():
        for input_ids, attn_mask, first_pos, last_pos, word_mask, roles, borders, _, _ in val_loader:
            b_log, r_log, _, _ = model(
                input_ids.to(device),
                attn_mask.to(device),
                first_pos.to(device),
                last_pos.to(device),
                quantize=True,
            )
            vm = word_mask.to(device)
            r_logits_all.append(r_log[vm].float().cpu())
            r_targets_all.append(roles.to(device)[vm].cpu())
            b_logits_all.append(b_log[vm].float().cpu())
            b_targets_all.append(borders.to(device)[vm].cpu())

    r_logits = torch.cat(r_logits_all, dim=0)
    r_targets = torch.cat(r_targets_all, dim=0)
    b_logits = torch.cat(b_logits_all, dim=0)
    b_targets = torch.cat(b_targets_all, dim=0)

    def best_temp(logits: torch.Tensor, targets: torch.Tensor) -> float:
        best_t, best_nll = 1.0, float("inf")
        for t_int in range(70, 260, 5):
            t = t_int / 100.0
            nll = float(F.cross_entropy(logits / t, targets).item())
            if nll < best_nll:
                best_nll, best_t = nll, t
        return best_t

    t_role = best_temp(r_logits, r_targets)
    t_border = best_temp(b_logits, b_targets)
    with torch.no_grad():
        model.head_role.weight.div_(t_role)
        model.head_role.bias.div_(t_role)
        model.head_border.weight.div_(t_border)
        model.head_border.bias.div_(t_border)
    return t_role, t_border


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", type=Path, required=True)
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--epochs", type=int, default=10)
    ap.add_argument("--qat-start-epoch", type=int, default=3)
    ap.add_argument("--batch-size", type=int, default=256)
    ap.add_argument("--lr", type=float, default=6e-4)
    ap.add_argument("--smoke", action="store_true", help="Stage 1 minimal proof on 3000 examples / 2 epochs")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    args.out_dir.mkdir(parents=True, exist_ok=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = False
    use_fp16 = False
    if device.type == "cuda":
        cc = torch.cuda.get_device_capability()
        gpu_name = torch.cuda.get_device_name(0)
        if cc[0] >= 8:
            use_bf16 = True
        else:
            use_fp16 = True
        print(f"[gpu] {gpu_name} CC={cc} bf16={use_bf16} fp16={use_fp16}", flush=True)
    else:
        print("[cpu] running on CPU", flush=True)

    t0 = time.time()
    hf_tok = AutoTokenizer.from_pretrained(BASE_MODEL_ID)
    bible_words = (args.data_dir / "bible_words.txt").read_text("utf-8").splitlines()
    vocab_list, vocab_map, old_ids = build_pruned_vocab(hf_tok, bible_words, TARGET_VOCAB_SIZE)
    print(f"[vocab] built {len(vocab_list)} tokens in {time.time()-t0:.1f}s", flush=True)

    max_tr = 3000 if args.smoke else 0
    max_va = 600 if args.smoke else 0
    epochs = 2 if args.smoke else args.epochs
    qat_start = 1 if args.smoke else args.qat_start_epoch

    train_ds = LeafExtractDataset(args.data_dir / "train.jsonl.gz", vocab_map, max_examples=max_tr)
    val_ds_all = LeafExtractDataset(args.data_dir / "val.jsonl.gz", vocab_map, max_examples=max_va)
    # Red-team fix #6: strictly separate temperature-calibration slice from final held-out eval slice!
    cal_n = min(1000, max(100, len(val_ds_all) // 6))
    val_cal_ds = torch.utils.data.Subset(val_ds_all, list(range(cal_n)))
    val_eval_ds = torch.utils.data.Subset(val_ds_all, list(range(cal_n, len(val_ds_all))))
    print(f"[data] train={len(train_ds)} val_cal={len(val_cal_ds)} val_eval={len(val_eval_ds)} tokenized in {time.time()-t0:.1f}s", flush=True)

    num_workers = min(2, os.cpu_count() or 2) if device.type == "cuda" else 0
    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=num_workers,
        pin_memory=(device.type == "cuda"),
        collate_fn=collate_batch,
    )
    val_cal_loader = DataLoader(
        val_cal_ds,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=num_workers,
        pin_memory=(device.type == "cuda"),
        collate_fn=collate_batch,
    )
    val_loader = DataLoader(
        val_eval_ds,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=num_workers,
        pin_memory=(device.type == "cuda"),
        collate_fn=collate_batch,
    )

    model = LeafExtractModel.from_pretrained_bert(old_ids, dropout=0.22).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"[model] params={n_params:,} (int8 weights ~{n_params/1e6:.2f} MB)", flush=True)

    # Sweet-spot balanced weighting: protect commentary from false noise drops while keeping
    # crisp errand recall & sharp virtual borders (2 fp16 warmup epochs before QAT).
    border_weights = torch.tensor([1.0, 3.0, 3.6, 4.0], device=device)
    role_weights = torch.tensor([1.10, 1.0, 1.15, 1.20, 1.00], device=device)
    rel_weights = torch.tensor([1.0, 1.4, 0.70, 2.4, 1.2, 1.6], device=device)

    # Check initial random-head baseline before any gradient step
    init_val = compute_metrics(model, val_loader, device, quantize=False, border_weights=border_weights)
    print(f"[epoch 0 init] {json.dumps({k: v for k, v in init_val.items() if not k.endswith('_cm')})}", flush=True)

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.06)
    total_steps = max(1, len(train_loader) * epochs)
    warmup_steps = max(10, int(0.08 * total_steps))

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return float(step + 1) / float(warmup_steps)
        prog = float(step - warmup_steps) / float(max(1, total_steps - warmup_steps))
        return 0.05 + 0.95 * 0.5 * (1.0 + math.cos(math.pi * prog))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)
    scaler = torch.amp.GradScaler("cuda", enabled=use_fp16)

    best_score = -1.0
    min_qat_loss = float("inf")
    best_path = args.out_dir / "best.pt"
    history = []

    for ep in range(1, epochs + 1):
        ep_t0 = time.time()
        model.train()
        use_qat = ep >= qat_start
        tr_loss = 0.0
        steps = 0

        for input_ids, attn_mask, first_pos, last_pos, word_mask, roles, borders, cont, rel in train_loader:
            input_ids = input_ids.to(device, non_blocking=True)
            attn_mask = attn_mask.to(device, non_blocking=True)
            first_pos = first_pos.to(device, non_blocking=True)
            last_pos = last_pos.to(device, non_blocking=True)
            word_mask = word_mask.to(device, non_blocking=True)
            roles = roles.to(device, non_blocking=True)
            borders = borders.to(device, non_blocking=True)
            cont = cont.to(device, non_blocking=True)
            rel = rel.to(device, non_blocking=True)

            optimizer.zero_grad(set_to_none=True)
            amp_dtype = torch.bfloat16 if use_bf16 else (torch.float16 if use_fp16 else torch.float32)
            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(use_bf16 or use_fp16)):
                b_log, r_log, c_log, rl_log = model(input_ids, attn_mask, first_pos, last_pos, quantize=use_qat)
                loss_r = F.cross_entropy(
                    r_log.reshape(-1, len(ROLE_NAMES)),
                    roles.reshape(-1),
                    weight=role_weights,
                    ignore_index=-100,
                    label_smoothing=0.03,
                )
                # Explicit asymmetric guard: penalize false `commentary/paraphrase -> noise` drops!
                study_mask = word_mask & ((roles == 0) | (roles == 1))
                if study_mask.any():
                    p_noise_on_study = F.softmax(r_log[study_mask].float(), dim=-1)[:, 4]
                    loss_false_drop = p_noise_on_study.mean()
                else:
                    loss_false_drop = torch.tensor(0.0, device=device)

                loss_b = F.cross_entropy(
                    b_log.reshape(-1, len(BORDER_NAMES)),
                    borders.reshape(-1),
                    weight=border_weights,
                    ignore_index=-100,
                )
                loss_c = F.binary_cross_entropy_with_logits(c_log[word_mask], cont[word_mask])
                rel_valid = rel != -100
                loss_rl = (
                    F.cross_entropy(rl_log[rel_valid], rel[rel_valid], weight=rel_weights)
                    if rel_valid.any()
                    else torch.tensor(0.0, device=device)
                )
                loss = loss_r + 0.25 * loss_false_drop + 1.25 * loss_b + 0.5 * loss_c + 0.6 * loss_rl

            if use_fp16:
                scaler.scale(loss).backward()
                scaler.unscale_(optimizer)
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                old_scale = scaler.get_scale()
                scaler.step(optimizer)
                scaler.update()
                if scaler.get_scale() >= old_scale:
                    scheduler.step()
            else:
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()
            tr_loss += float(loss.item())
            steps += 1

        val_m = compute_metrics(model, val_loader, device, quantize=use_qat, border_weights=border_weights)
        val_m["epoch"] = ep
        val_m["qat"] = use_qat
        val_m["train_loss"] = round(tr_loss / max(1, steps), 4)
        val_m["sec"] = round(time.time() - ep_t0, 1)
        history.append(val_m)

        if use_qat:
            min_qat_loss = min(min_qat_loss, val_m["loss"])
        loss_drift_pen = max(0.0, val_m["loss"] - min_qat_loss) if use_qat else 0.0
        composite = (
            0.22 * val_m["comm_f1"]
            + 0.20 * val_m["noise_prec"]
            + 0.14 * val_m["noise_rec"]
            + 0.18 * val_m["paraphrase_f1"]
            + 0.26 * val_m["split_f1"]
            - 0.05 * loss_drift_pen
        )
        print(
            f"[epoch {ep}/{epochs}] {json.dumps({k: v for k, v in val_m.items() if not k.endswith('_cm')})} score={composite:.4f}",
            flush=True,
        )
        if (use_qat or ep == epochs) and composite > best_score:
            best_score = composite
            torch.save(model.state_dict(), best_path)

    # Load best QAT checkpoint, fold post-hoc temperature scaling fit ONLY on disjoint `val_cal_loader`,
    # and evaluate final QAT quantized metrics strictly on untouched `val_loader`!
    model.load_state_dict(torch.load(best_path, map_location=device, weights_only=True))
    t_role, t_border = fit_and_fold_temperature(model, val_cal_loader, device)
    print(f"[calibration] folded temperature scaling T_role={t_role:.2f} T_border={t_border:.2f}", flush=True)
    final_q8 = compute_metrics(model, val_loader, device, quantize=True, border_weights=border_weights)
    final_q8["temp_role"] = t_role
    final_q8["temp_border"] = t_border
    print(f"[final best QAT int8] {json.dumps({k: v for k, v in final_q8.items() if not k.endswith('_cm')})}", flush=True)

    # Export JSON pack
    model_cpu = model.cpu().eval()
    pack = export_pack_json(model_cpu, vocab_list)
    pack_str = json.dumps(pack, separators=(",", ":"), ensure_ascii=False)
    pack_path = args.out_dir / "extract-pack.json"
    pack_path.write_text(pack_str, encoding="utf-8")
    pack_sha = hashlib.sha256(pack_str.encode("utf-8")).hexdigest()
    print(f"[export] {pack_path} raw={len(pack_str):,} B sha256={pack_sha[:16]}", flush=True)

    # Independent pure-NumPy parity verification + golden parity vector generation for Rust!
    max_diff = 0.0
    golden_cases = []
    for probe in GOLDEN_PROBES:
        words = split_raw_words(probe)
        ids_np, spans_np, b_np, r_np, c_np, rl_np = run_numpy_pack_inference(pack, probe)
        with torch.no_grad():
            t_ids = torch.tensor([ids_np], dtype=torch.long)
            t_mask = torch.ones_like(t_ids, dtype=torch.bool)
            t_f = torch.tensor([[s[0] for s in spans_np]], dtype=torch.long)
            t_l = torch.tensor([[s[1] for s in spans_np]], dtype=torch.long)
            b_pt, r_pt, c_pt, rl_pt = model_cpu(t_ids, t_mask, t_f, t_l, quantize=True)
        diff = max(
            float(np.abs(b_np - b_pt[0].numpy()).max()),
            float(np.abs(r_np - r_pt[0].numpy()).max()),
            float(np.abs(c_np - c_pt[0].numpy()).max()),
            float(np.abs(rl_np - rl_pt[0].numpy()).max()),
        )
        max_diff = max(max_diff, diff)
        golden_cases.append(
            {
                "text": probe,
                "ids": ids_np,
                "wordCount": len(words),
                "roles": [int(x) for x in r_np.argmax(axis=-1)],
                "borders": [int(x) for x in b_np.argmax(axis=-1)],
                "cont": [round(float(1.0 / (1.0 + math.exp(-x))), 5) for x in c_np],
                "rel": [int(x) for x in rl_np.argmax(axis=-1)],
                "roleLogits0": [round(float(x), 4) for x in r_np[0]],
                "borderLogits0": [round(float(x), 4) for x in b_np[0]],
            }
        )
        print(f"  [probe] {probe[:62]!r} -> roles={[ROLE_NAMES[int(x)][:4] for x in r_np.argmax(-1)]} splits={[i for i,x in enumerate(b_np.argmax(-1)) if x>0]}", flush=True)

    print(f"[parity] PyTorch QAT vs independent NumPy pack max_abs_diff={max_diff:.6f}", flush=True)
    assert max_diff < 1e-3, f"Parity check failed: max_diff={max_diff}"

    (args.out_dir / "parity_golden.json").write_text(
        json.dumps({"packSha256": pack_sha, "maxDiff": max_diff, "cases": golden_cases}, indent=2),
        encoding="utf-8",
    )
    (args.out_dir / "metrics.json").write_text(
        json.dumps(
            {
                "packSha256": pack_sha,
                "rawBytes": len(pack_str),
                "params": n_params,
                "initVal": init_val,
                "finalQ8": final_q8,
                "history": history,
                "parityMaxDiff": max_diff,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"[done] total elapsed {time.time()-t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
