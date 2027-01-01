//! Size-minimal, `#![forbid(unsafe_code)]`, single-monomorphized stable sorting.
//!
//! Standard `slice::sort*` monomorphizes `drift::sort` + `ipnsort` + `smallsort` (~6–10 KB WASM)
//! per `(T, Closure)` pair. Routing sorting through one `#[inline(never)]` index merge-sort
//! over `&mut dyn FnMut(usize, usize) -> Ordering` eliminates ~240 KB of duplicate sort code
//! in `interleaf_wasm.wasm` while keeping zero `unsafe`, zero heap allocation for `n <= 32`,
//! strict `O(n log n)` worst-case runtime, and full stability.

use std::cmp::Ordering;

const SMALL_STACK: usize = 32;
const RUN: usize = 16;

/// Single compiled insertion sort on a slice of indices (0 alloc, 100% stable).
#[inline(never)]
fn sort_indices_small(perm: &mut [usize], cmp: &mut dyn FnMut(usize, usize) -> Ordering) {
    let n = perm.len();
    for (i, slot) in perm.iter_mut().enumerate() {
        *slot = i;
    }
    let mut i = 1;
    while i < n {
        let cur = perm[i];
        let mut j = i;
        while j > 0 && cmp(cur, perm[j - 1]) == Ordering::Less {
            perm[j] = perm[j - 1];
            j -= 1;
        }
        perm[j] = cur;
        i += 1;
    }
}

/// Single compiled O(n log n) bottom-up stable merge sort over `0..n` indices.
#[inline(never)]
fn sort_indices_large(n: usize, cmp: &mut dyn FnMut(usize, usize) -> Ordering) -> Vec<usize> {
    let mut src: Vec<usize> = (0..n).collect();
    let mut start = 0;
    while start < n {
        let end = (start + RUN).min(n);
        let mut i = start + 1;
        while i < end {
            let cur = src[i];
            let mut j = i;
            while j > start && cmp(cur, src[j - 1]) == Ordering::Less {
                src[j] = src[j - 1];
                j -= 1;
            }
            src[j] = cur;
            i += 1;
        }
        start = end;
    }

    let mut dst = vec![0usize; n];
    let mut width = RUN;
    while width < n {
        let mut left = 0;
        while left < n {
            let mid = (left + width).min(n);
            let right = (mid + width).min(n);
            let (mut i, mut j, mut k) = (left, mid, left);
            while i < mid && j < right {
                if cmp(src[i], src[j]) != Ordering::Greater {
                    dst[k] = src[i];
                    i += 1;
                } else {
                    dst[k] = src[j];
                    j += 1;
                }
                k += 1;
            }
            while i < mid {
                dst[k] = src[i];
                i += 1;
                k += 1;
            }
            while j < right {
                dst[k] = src[j];
                j += 1;
                k += 1;
            }
            left = right;
        }
        std::mem::swap(&mut src, &mut dst);
        width <<= 1;
    }
    src
}

/// Applies `perm` (where `output[i] = input[perm[i]]`) in-place via O(n) cycle swaps.
#[inline(never)]
fn apply_perm<T>(slice: &mut [T], perm: &mut [usize]) {
    let n = slice.len();
    for i in 0..n {
        if perm[i] == i {
            continue;
        }
        let mut cur = i;
        loop {
            let next = perm[cur];
            perm[cur] = cur;
            if next == i {
                break;
            }
            slice.swap(cur, next);
            cur = next;
        }
    }
}

/// Type-erased comparator entry point: monomorphized at most once per element type `T`.
#[inline(never)]
fn sort_by_dyn<T>(slice: &mut [T], cmp: &mut dyn FnMut(&T, &T) -> Ordering) {
    let n = slice.len();
    if n <= 1 {
        return;
    }
    if n <= SMALL_STACK {
        let mut perm = [0usize; SMALL_STACK];
        let p = &mut perm[..n];
        sort_indices_small(p, &mut |i, j| cmp(&slice[i], &slice[j]));
        apply_perm(slice, p);
    } else {
        let mut perm = sort_indices_large(n, &mut |i, j| cmp(&slice[i], &slice[j]));
        apply_perm(slice, &mut perm);
    }
}

/// Stable O(n log n) sort with custom comparator, zero per-closure monomorphization.
#[inline(always)]
pub fn sort_by<T, F: FnMut(&T, &T) -> Ordering>(slice: &mut [T], mut cmp: F) {
    sort_by_dyn(slice, &mut cmp);
}

/// Stable O(n log n) sort by key, zero per-closure monomorphization.
#[inline(always)]
pub fn sort_by_key<T, K: Ord, F: FnMut(&T) -> K>(slice: &mut [T], mut key: F) {
    sort_by_dyn(slice, &mut |a, b| key(a).cmp(&key(b)));
}

/// Stable O(n log n) sort by `Ord`, reusing the single shared merge-sort kernel.
#[inline(always)]
pub fn sort<T: Ord>(slice: &mut [T]) {
    sort_by_dyn(slice, &mut Ord::cmp);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorts_empty_singleton_small_and_large_stably() {
        let mut empty: Vec<i32> = vec![];
        sort(&mut empty);
        assert!(empty.is_empty());

        let mut single = vec![42];
        sort(&mut single);
        assert_eq!(single, vec![42]);

        // Stability check across both small (<=32) and large (>32) paths.
        for n in [2usize, 5, 16, 17, 32, 33, 64, 129, 513] {
            let mut items: Vec<(u32, usize)> = (0..n)
                .map(|i| (((i * 37 + 13) % 11) as u32, i))
                .collect();
            let mut expected = items.clone();
            expected.sort_by_key(|x| x.0);
            sort_by_key(&mut items, |x| x.0);
            assert_eq!(items, expected, "stability mismatch at n={n}");
        }
    }

    #[test]
    fn sorts_non_copy_strings_with_custom_cmp() {
        let mut v: Vec<String> = vec!["c", "a", "d", "b", "a"]
            .into_iter()
            .map(String::from)
            .collect();
        sort_by(&mut v, |a, b| b.cmp(a));
        assert_eq!(v, vec!["d", "c", "b", "a", "a"]);
    }
}
