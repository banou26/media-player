/* SPDX-License-Identifier: LGPL-2.1-or-later */
#include <wasm_simd128.h>
#include "libavcodec/hevc/hevcdec.h"

/* Luma is -1. Chroma uses the component index in the slice's weight table. */
static av_always_inline int plain_pair(const SliceHeader *sh, const MvField *mv, int c, int weighted,
                                       intptr_t mx0, intptr_t my0, intptr_t mx1, intptr_t my1) {
    if ((mx0 | my0 | mx1 | my1) || c < -1 || c > 1) return 0;
    if (!weighted) return 1;
    const int a = mv->ref_idx[0], b = mv->ref_idx[1];
    const int denom = c < 0 ? sh->luma_log2_weight_denom : sh->chroma_log2_weight_denom;
    if ((unsigned)a >= 16 || (unsigned)b >= 16 || (unsigned)denom > 7) return 0;
    const int unit = 1 << denom;
    if (c < 0)
        return sh->luma_weight_l0[a] == unit && sh->luma_weight_l1[b] == unit &&
               sh->luma_offset_l0[a] + sh->luma_offset_l1[b] == 0;
    return sh->chroma_weight_l0[a][c] == unit && sh->chroma_weight_l1[b][c] == unit &&
           sh->chroma_offset_l0[a][c] + sh->chroma_offset_l1[b][c] == 0;
}

/* A whole sample shifted to 14 bits on each side gives the rounded-up
 * average. If a damaged ten-bit reference has higher bits set, repeat
 * with the original signed arithmetic. The sources must stay intact. */
static av_noinline int average_pair(uint8_t *dst, ptrdiff_t ds, const uint8_t *a, ptrdiff_t as,
                                    const uint8_t *b, ptrdiff_t bs, int w, int h, int bits) {
    if (w < 8 || w > 64 || (w & 7) || h < 1 || h > 64 || (bits != 8 && bits != 10)) return 0;
    const int bytes = w << (bits == 10);
    if (ds < bytes || as < bytes || bs < bytes) return 0;
    const uintptr_t end = (uintptr_t)dst + h * (uintptr_t)ds;
    if (((uintptr_t)a < end && (uintptr_t)dst < (uintptr_t)a + h * (uintptr_t)as) ||
        ((uintptr_t)b < end && (uintptr_t)dst < (uintptr_t)b + h * (uintptr_t)bs)) return 0;
    if (bits == 8) {
        for (int y = 0; y < h; y++) {
            int x = 0;
            for (; x + 16 <= w; x += 16)
                wasm_v128_store(dst + y * ds + x, wasm_u8x16_avgr(wasm_v128_load(a + y * as + x), wasm_v128_load(b + y * bs + x)));
            if (x < w) {
                const v128_t p = wasm_v128_load64_zero(a + y * as + x), q = wasm_v128_load64_zero(b + y * bs + x);
                wasm_v128_store64_lane(dst + y * ds + x, wasm_u8x16_avgr(p, q), 0);
            }
        }
        return 1;
    }
    v128_t seen = wasm_i32x4_const_splat(0);
    for (int y = 0; y < h; y++) {
        _Pragma("clang loop unroll_count(4)")
        for (int x = 0; x < bytes; x += 16) {
            const v128_t p = wasm_v128_load(a + y * as + x), q = wasm_v128_load(b + y * bs + x);
            seen = wasm_v128_or(seen, wasm_v128_or(p, q));
            wasm_v128_store(dst + y * ds + x, wasm_u16x8_avgr(p, q));
        }
    }
    return !wasm_v128_any_true(wasm_v128_and(seen, wasm_i16x8_splat(-1024)));
}
