/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* H.264 prediction, weighting and deblocking as in FFmpeg.
 * Copyright (c) 2000, 2001 Fabrice Bellard
 * Copyright (c) 2002-2004 Michael Niedermayer
 * Copyright (c) 2003-2010 Michael Niedermayer
 *
 * Include the original initializers under local names. Keep their tables
 * intact except for the 8-bit entries replaced here. */
#include <wasm_simd128.h>

/* Eight-bit H.264 chroma interpolation for the two wider block sizes. */
#include "libavcodec/h264chroma.h"
#define ff_h264chroma_init scalar_chroma_init
static void scalar_chroma_init(H264ChromaContext *c, int depth);
#include "libavcodec/h264chroma.c"
#undef ff_h264chroma_init

static av_always_inline v128_t get_bytes(const uint8_t *p, int w) {
    return w == 8 ? wasm_v128_load64_zero(p) : wasm_v128_load32_zero(p);
}

/* At an integer position keep the original bytes and round just once
 * when averaging the second prediction. */
static av_always_inline void avc_copy(uint8_t *d, const uint8_t *s, ptrdiff_t stride, int h, int w, int avg) {
    for (int j = 0; j < h; j++, d += stride, s += stride) {
        v128_t v = w == 16 ? wasm_v128_load(s) : get_bytes(s, w);
        if (avg) v = wasm_u8x16_avgr(v, w == 16 ? wasm_v128_load(d) : get_bytes(d, w));
        if (w == 16) wasm_v128_store(d, v);
        else if (w == 8) wasm_v128_store64_lane(d, v, 0);
        else wasm_v128_store32_lane(d, v, 0);
    }
}

static av_always_inline v128_t horizontal(const uint8_t *s, int x, int w) {
    const v128_t a = wasm_u16x8_extend_low_u8x16(get_bytes(s, w));
    if (!x) return wasm_i16x8_shl(a, 3);
    const v128_t b = wasm_u16x8_extend_low_u8x16(get_bytes(s + 1, w));
    return wasm_i16x8_add(wasm_i16x8_mul(a, wasm_i16x8_splat(8 - x)), wasm_i16x8_mul(b, wasm_i16x8_splat(x)));
}

static av_always_inline void write_chroma(uint8_t *d, v128_t v, int w, int avg) {
    v = wasm_u8x16_narrow_i16x8(v, v);
    if (avg) v = wasm_u8x16_avgr(v, get_bytes(d, w));
    if (w == 8) wasm_v128_store64_lane(d, v, 0);
    else wasm_v128_store32_lane(d, v, 0);
}

static av_always_inline void interpolate(uint8_t *d, const uint8_t *s, ptrdiff_t stride, int h, int x, int y, int w, int avg) {
    if (!(x | y)) {
        avc_copy(d, s, stride, h, w, avg);
        return;
    }
    if (!y) {
        for (int i = 0; i < h; i++) {
            const v128_t t = wasm_i16x8_add(horizontal(s + i * stride, x, w), wasm_i16x8_splat(4));
            write_chroma(d + i * stride, wasm_u16x8_shr(t, 3), w, avg);
        }
    } else {
        /* Horizontal sums are at most 8 * 255. Keep all six fractional bits until rounding. */
        v128_t top = horizontal(s, x, w);
        for (int i = 0; i < h; i++) {
            const v128_t bottom = horizontal(s + (i + 1) * stride, x, w);
            const v128_t a = wasm_i16x8_mul(top, wasm_i16x8_splat(8 - y)), b = wasm_i16x8_mul(bottom, wasm_i16x8_splat(y));
            const v128_t t = wasm_i16x8_add(wasm_i16x8_add(a, b), wasm_i16x8_splat(32));
            write_chroma(d + i * stride, wasm_u16x8_shr(t, 6), w, avg);
            top = bottom;
        }
    }
}

#define CHROMA_FN(name, w, avg)                                                              \
    static void name(uint8_t *d, const uint8_t *s, ptrdiff_t stride, int h, int x, int y) { \
        interpolate(d, s, stride, h, x, y, w, avg);                                           \
    }
CHROMA_FN(put8, 8, 0)
CHROMA_FN(avg8, 8, 1)
CHROMA_FN(put4, 4, 0)
CHROMA_FN(avg4, 4, 1)
#undef CHROMA_FN

void ff_h264chroma_init(H264ChromaContext *c, int depth) {
    scalar_chroma_init(c, depth);
    if (depth != 8) return;
    c->put_h264_chroma_pixels_tab[0] = put8;
    c->put_h264_chroma_pixels_tab[1] = put4;
    c->avg_h264_chroma_pixels_tab[0] = avg8;
    c->avg_h264_chroma_pixels_tab[1] = avg4;
}

/* H.264 luma interpolation for 8 by 8 and 16 by 16 blocks at 8 bits. */
#include "libavcodec/h264qpel.h"
#define ff_h264qpel_init scalar_luma_init
static void scalar_luma_init(H264QpelContext *c, int depth);
#include "libavcodec/h264qpel.c"
#undef ff_h264qpel_init

/* The half-sample filter has taps 1 -5 20 20 -5 1. Its result
 * before division by 32 fits in a signed halfword (-2550..10710). */
static av_always_inline v128_t six_taps(const uint8_t *s, ptrdiff_t step) {
    const v128_t outer = wasm_i16x8_add(wasm_u16x8_load8x8(s - 2 * step), wasm_u16x8_load8x8(s + 3 * step));
    const v128_t inner = wasm_i16x8_add(wasm_u16x8_load8x8(s - step), wasm_u16x8_load8x8(s + 2 * step));
    const v128_t mid = wasm_i16x8_add(wasm_u16x8_load8x8(s), wasm_u16x8_load8x8(s + step));
    return wasm_i16x8_add(outer, wasm_i16x8_mul(wasm_i16x8_sub(wasm_i16x8_shl(mid, 2), inner), wasm_i16x8_splat(5)));
}

static av_always_inline v128_t half_sample(v128_t v) {
    v = wasm_i16x8_shr(wasm_i16x8_add(v, wasm_i16x8_splat(16)), 5);
    return wasm_u8x16_narrow_i16x8(v, v);
}

/* Filter the unrounded horizontal sums vertically. Pair sums still fit
 * in halfwords. The dot products and final rounding use 32 bits. */
static av_always_inline v128_t diagonal(const v128_t *s) {
    const v128_t outer = wasm_i16x8_add(s[0], s[5]), inner = wasm_i16x8_add(s[1], s[4]);
    const v128_t mid = wasm_i16x8_add(s[2], s[3]);
    const v128_t k = wasm_i16x8_const(1, -5, 1, -5, 1, -5, 1, -5);
    const v128_t lo = wasm_i16x8_shuffle(outer, inner, 0, 8, 1, 9, 2, 10, 3, 11);
    const v128_t hi = wasm_i16x8_shuffle(outer, inner, 4, 12, 5, 13, 6, 14, 7, 15);
#define VERTICAL(part, pair) wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_add(wasm_i32x4_dot_i16x8(pair, k), \
    wasm_i32x4_extmul_ ## part ## _i16x8(mid, wasm_i16x8_splat(20))), wasm_i32x4_splat(512)), 10)
    const v128_t result = wasm_i16x8_narrow_i32x4(VERTICAL(low, lo), VERTICAL(high, hi));
#undef VERTICAL
    return wasm_u8x16_narrow_i16x8(result, result);
}

/* Keep a single body for both widths and all fifteen fractions. The
 * diagonal needs both filters, a quarter position needs a second
 * sample, and the second reference is averaged only after clipping. */
static av_noinline void qpel_block(uint8_t *dst, const uint8_t *src, ptrdiff_t stride, int w, int x, int y, int avg) {
    const int both = x && y && (x == 2 || y == 2);
    for (int i = 0; i < w; i += 8) {
        v128_t sums[21];
        if (both) for (int j = 0; j < w + 5; j++) sums[j] = six_taps(src + (j - 2) * stride + i, 1);
        for (int j = 0; j < w; j++) {
            const uint8_t *s = src + j * stride + i;
            uint8_t *d = dst + j * stride + i;
            v128_t v;
            if (!x || !y) {
                const ptrdiff_t step = x ? 1 : stride;
                v = half_sample(six_taps(s, step));
                if ((x | y) & 1) v = wasm_u8x16_avgr(v, wasm_v128_load64_zero(s + ((x | y) >> 1) * step));
            } else if (both) {
                v = diagonal(sums + j);
                if (y != 2) v = wasm_u8x16_avgr(v, half_sample(sums[j + 2 + (y >> 1)]));
                if (x != 2) v = wasm_u8x16_avgr(v, half_sample(six_taps(s + (x >> 1), stride)));
            } else {
                v = wasm_u8x16_avgr(half_sample(six_taps(s + (y >> 1) * stride, 1)), half_sample(six_taps(s + (x >> 1), stride)));
            }
            if (avg) v = wasm_u8x16_avgr(v, wasm_v128_load64_zero(d));
            wasm_v128_store64_lane(d, v, 0);
        }
    }
}

#define FRACTIONS(F, w) \
             F(w, 1, 0) F(w, 2, 0) F(w, 3, 0) \
  F(w, 0, 1) F(w, 1, 1) F(w, 2, 1) F(w, 3, 1) \
  F(w, 0, 2) F(w, 1, 2) F(w, 2, 2) F(w, 3, 2) \
  F(w, 0, 3) F(w, 1, 3) F(w, 2, 3) F(w, 3, 3)
#define BLOCKS(w, x, y) \
    static void put_ ## w ## _ ## x ## y(uint8_t *d, const uint8_t *s, ptrdiff_t stride) { qpel_block(d, s, stride, w, x, y, 0); } \
    static void avg_ ## w ## _ ## x ## y(uint8_t *d, const uint8_t *s, ptrdiff_t stride) { qpel_block(d, s, stride, w, x, y, 1); }
#define WHOLE(w) \
    static void put_ ## w ## _00(uint8_t *d, const uint8_t *s, ptrdiff_t stride) { avc_copy(d, s, stride, w, w, 0); } \
    static void avg_ ## w ## _00(uint8_t *d, const uint8_t *s, ptrdiff_t stride) { avc_copy(d, s, stride, w, w, 1); }
WHOLE(8)
WHOLE(16)
#undef WHOLE
FRACTIONS(BLOCKS, 8)
FRACTIONS(BLOCKS, 16)
#undef BLOCKS

void ff_h264qpel_init(H264QpelContext *c, int depth) {
    scalar_luma_init(c, depth);
    if (depth != 8) return;
#define ASSIGN(w, x, y) \
    c->put_h264_qpel_pixels_tab[w == 8][4 * y + x] = put_ ## w ## _ ## x ## y; \
    c->avg_h264_qpel_pixels_tab[w == 8][4 * y + x] = avg_ ## w ## _ ## x ## y;
    ASSIGN(8, 0, 0)
    ASSIGN(16, 0, 0)
    FRACTIONS(ASSIGN, 8)
    FRACTIONS(ASSIGN, 16)
#undef ASSIGN
}
#undef FRACTIONS

/* H.264 inter edge filters and prediction weights at 8 bits. */
#include "libavcodec/h264dsp.h"
#define ff_h264dsp_init scalar_dsp_init
static void scalar_dsp_init(H264DSPContext *c, int depth, int chroma);
#include "libavcodec/h264dsp.c"
#undef ff_h264dsp_init

#define PLUS wasm_i16x8_add
#define MINUS wasm_i16x8_sub
#define CONST16 wasm_i16x8_splat
#define AND16 wasm_v128_and
#define SHIFT16 wasm_i16x8_shr
#define AVC_INLINE static av_always_inline
#define AVC_UNROLL _Pragma("clang loop unroll(full)")

AVC_INLINE v128_t clipped(v128_t v, v128_t cap) {
    return wasm_i16x8_max(wasm_i16x8_min(v, cap), wasm_i16x8_neg(cap));
}
AVC_INLINE v128_t near_value(v128_t a, v128_t b, int tolerance) {
    return wasm_i16x8_lt(wasm_i16x8_abs(MINUS(a, b)), CONST16(tolerance));
}

/* Four adjacent bytes from each of four rows, in display order. */
AVC_INLINE v128_t chroma_lines(const uint8_t *ptr, ptrdiff_t stride) {
    v128_t v = wasm_v128_load32_zero(ptr);
    v = wasm_v128_load32_lane(ptr + stride, v, 1);
    v = wasm_v128_load32_lane(ptr + 2 * stride, v, 2);
    v = wasm_v128_load32_lane(ptr + 3 * stride, v, 3);
    return v;
}

/* Round (2 * p1 + p0 + q1) / 4 once. The first shift truncates,
 * so its discarded bit cannot alter the final rounded average. */
AVC_INLINE v128_t intra_centre(v128_t p1, v128_t p0, v128_t q1, v128_t on) {
    const v128_t filtered = wasm_u16x8_avgr(p1, SHIFT16(PLUS(p0, q1), 1));
    return wasm_v128_bitselect(filtered, p0, on);
}

/* Four limits, two samples per limit. A zero limit leaves both
 * centre samples unchanged. The signed numerator fits in 16 bits. */
AVC_INLINE void chroma_edge(uint8_t *p, ptrdiff_t stride, int alpha, int beta, const int8_t *tc, int across, int intra) {
    if (!alpha || !beta) return;
    v128_t p1, p0, q0, q1;
    if (across) {
        const v128_t a = chroma_lines(p - 2, stride), b = chroma_lines(p - 2 + 4 * stride, stride);
#define STRIP(i) wasm_u16x8_extend_low_u8x16(wasm_i8x16_shuffle(a, b, \
        i, 4 + i, 8 + i, 12 + i, 16 + i, 20 + i, 24 + i, 28 + i, 0, 0, 0, 0, 0, 0, 0, 0))
        p1 = STRIP(0); p0 = STRIP(1); q0 = STRIP(2); q1 = STRIP(3);
#undef STRIP
    } else {
        p1 = wasm_u16x8_load8x8(p - 2 * stride);
        p0 = wasm_u16x8_load8x8(p - stride);
        q0 = wasm_u16x8_load8x8(p);
        q1 = wasm_u16x8_load8x8(p + stride);
    }
    const v128_t on = AND16(near_value(p0, q0, alpha), AND16(near_value(p1, p0, beta), near_value(q1, q0, beta)));
    v128_t out;
    if (intra) {
        out = wasm_u8x16_narrow_i16x8(intra_centre(p1, p0, q1, on), intra_centre(q1, q0, p1, on));
    } else {
        const v128_t limits = wasm_i16x8_extend_low_i8x16(wasm_v128_load32_zero(tc));
        const v128_t cap = wasm_i16x8_max(CONST16(0), wasm_i16x8_shuffle(limits, limits, 0, 0, 1, 1, 2, 2, 3, 3));
        const v128_t diff = PLUS(wasm_i16x8_shl(MINUS(q0, p0), 2), MINUS(p1, q1));
        const v128_t delta = clipped(SHIFT16(PLUS(diff, CONST16(4)), 3), AND16(cap, on));
        out = wasm_u8x16_narrow_i16x8(PLUS(p0, delta), MINUS(q0, delta));
    }
    if (across) {
        const v128_t pairs = wasm_i8x16_shuffle(out, out, 0, 8, 1, 9, 2, 10, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15);
        wasm_v128_store16_lane(p - 1, pairs, 0);
        wasm_v128_store16_lane(p - 1 + stride, pairs, 1);
        wasm_v128_store16_lane(p - 1 + 2 * stride, pairs, 2);
        wasm_v128_store16_lane(p - 1 + 3 * stride, pairs, 3);
        wasm_v128_store16_lane(p - 1 + 4 * stride, pairs, 4);
        wasm_v128_store16_lane(p - 1 + 5 * stride, pairs, 5);
        wasm_v128_store16_lane(p - 1 + 6 * stride, pairs, 6);
        wasm_v128_store16_lane(p - 1 + 7 * stride, pairs, 7);
    } else {
        wasm_v128_store64_lane(p - stride, out, 0);
        wasm_v128_store64_lane(p, out, 1);
    }
}

static void chroma_h8(uint8_t *p, ptrdiff_t s, int a, int b, int8_t *tc) { chroma_edge(p, s, a, b, tc, 1, 0); }
static void chroma_v8(uint8_t *p, ptrdiff_t s, int a, int b, int8_t *tc) { chroma_edge(p, s, a, b, tc, 0, 0); }

static void intra_chroma_h(uint8_t *p, ptrdiff_t s, int a, int b) { chroma_edge(p, s, a, b, NULL, 1, 1); }
static void intra_chroma_v(uint8_t *p, ptrdiff_t s, int a, int b) { chroma_edge(p, s, a, b, NULL, 0, 1); }

AVC_INLINE void turn_avc(v128_t *r) {
    AVC_UNROLL for (int i = 0; i < 3; i++) {
        v128_t t[8];
        AVC_UNROLL for (int j = 0; j < 4; j++) {
            t[2 * j] = wasm_i16x8_shuffle(r[j], r[j + 4], 0, 8, 1, 9, 2, 10, 3, 11);
            t[2 * j + 1] = wasm_i16x8_shuffle(r[j], r[j + 4], 4, 12, 5, 13, 6, 14, 7, 15);
        }
        AVC_UNROLL for (int j = 0; j < 8; j++) r[j] = t[j];
    }
}

/* Each side of an intra luma edge chooses its own strong filter.
 * The largest rounded numerator is 8 * 255 + 4. */
AVC_INLINE void intra_side(v128_t *out, int step, v128_t p3, v128_t p2, v128_t p1, v128_t p0, v128_t q1,
                           v128_t pair, v128_t centre, v128_t on, v128_t strong, int beta) {
    const v128_t wide = AND16(strong, near_value(p2, p0, beta));
    const v128_t sum = PLUS(PLUS(p2, p1), pair);
    const v128_t outer = PLUS(wasm_i16x8_shl(PLUS(p3, p2), 1), CONST16(4));
    out[0] = wasm_v128_bitselect(SHIFT16(PLUS(sum, centre), 3), intra_centre(p1, p0, q1, on), wide);
    out[step] = wasm_v128_bitselect(SHIFT16(PLUS(sum, CONST16(2)), 2), p1, wide);
    out[2 * step] = wasm_v128_bitselect(SHIFT16(PLUS(sum, outer), 3), p2, wide);
}

AVC_INLINE void luma_intra(uint8_t *pix, ptrdiff_t stride, int alpha, int beta, int across) {
    if (!alpha || !beta) return;
    for (int j = 0; j < 16; j += 8) {
        uint8_t *p = pix + j * (across ? stride : 1);
        v128_t r[8], out[8];
        AVC_UNROLL for (int k = 0; k < 8; k++)
            r[k] = wasm_u16x8_load8x8(across ? p + k * stride - 4 : p + (k - 4) * stride);
        if (across) turn_avc(r);
        const v128_t on = AND16(near_value(r[3], r[4], alpha), AND16(near_value(r[2], r[3], beta), near_value(r[5], r[4], beta)));
        if (!wasm_v128_any_true(on)) continue;
        const v128_t strong = AND16(on, near_value(r[3], r[4], (alpha >> 2) + 2));
        const v128_t pair = PLUS(r[3], r[4]), centre = PLUS(PLUS(pair, CONST16(4)), PLUS(r[2], r[5]));
        intra_side(out + 2, -1, r[0], r[1], r[2], r[3], r[5], pair, centre, on, strong, beta);
        intra_side(out + 3,  1, r[7], r[6], r[5], r[4], r[2], pair, centre, on, strong, beta);
        if (across) {
            out[6] = out[7] = CONST16(0);
            turn_avc(out);
            AVC_UNROLL for (int k = 0; k < 8; k++) {
                const v128_t bytes = wasm_u8x16_narrow_i16x8(out[k], out[k]);
                wasm_v128_store32_lane(p + k * stride - 3, bytes, 0);
                wasm_v128_store16_lane(p + k * stride + 1, bytes, 2);
            }
        } else {
            AVC_UNROLL for (int k = 0; k < 6; k++)
                wasm_v128_store64_lane(p + (k - 3) * stride, wasm_u8x16_narrow_i16x8(out[k], out[k]), 0);
        }
    }
}
static void intra_h(uint8_t *p, ptrdiff_t s, int a, int b) { luma_intra(p, s, a, b, 1); }
static void intra_v(uint8_t *p, ptrdiff_t s, int a, int b) { luma_intra(p, s, a, b, 0); }

/* Eight lines crossing the boundary. Two groups of four each have their own
 * limit, where -1 turns the filter off. Read the six inputs and write only
 * the four samples the filter is allowed to change. */
AVC_INLINE void avc_filter(uint8_t *pix, ptrdiff_t stride, int alpha, int beta, int8_t *tc, int across) {
    for (int j = 0; j < 4; j += 2) {
        const int a = tc[j], b = tc[j + 1];
        if (a < 0 && b < 0) continue;
        const v128_t original = wasm_i16x8_make(a, a, a, a, b, b, b, b);
        uint8_t *p = pix + 4 * j * (across ? stride : 1);
        v128_t r[8];
        if (across) {
            AVC_UNROLL for (int y = 0; y < 8; y++) {
                const uint8_t *s = p + y * stride - 3;
                r[y] = wasm_u16x8_extend_low_u8x16(wasm_v128_load16_lane(s + 4, wasm_v128_load32_zero(s), 2));
            }
            turn_avc(r);
        } else {
            AVC_UNROLL for (int y = 0; y < 6; y++) r[y] = wasm_u16x8_load8x8(p + (y - 3) * stride);
        }
        const v128_t p2 = r[0], p1 = r[1], p0 = r[2], q0 = r[3], q1 = r[4], q2 = r[5];
        const v128_t on = AND16(AND16(wasm_i16x8_ge(original, CONST16(0)), near_value(p0, q0, alpha)),
                                AND16(near_value(p1, p0, beta), near_value(q1, q0, beta)));
        if (!wasm_v128_any_true(on)) continue;
        const v128_t left = near_value(p0, p2, beta), right = near_value(q0, q2, beta);
        /* A true comparison adds one to the limit by subtracting its mask. */
        const v128_t cap = AND16(on, MINUS(MINUS(original, left), right)), mid = wasm_u16x8_avgr(p0, q0);
        const v128_t delta = clipped(SHIFT16(PLUS(PLUS(wasm_i16x8_shl(MINUS(q0, p0), 2), MINUS(p1, q1)), CONST16(4)), 3), cap);
        const v128_t limit1 = AND16(original, on);
        r[0] = PLUS(p1, clipped(MINUS(SHIFT16(PLUS(p2, mid), 1), p1), AND16(limit1, left)));
        r[1] = PLUS(p0, delta);
        r[2] = MINUS(q0, delta);
        r[3] = PLUS(q1, clipped(MINUS(SHIFT16(PLUS(q2, mid), 1), q1), AND16(limit1, right)));
        if (across) {
            AVC_UNROLL for (int y = 4; y < 8; y++) r[y] = CONST16(0);
            turn_avc(r);
            AVC_UNROLL for (int y = 0; y < 8; y++)
                wasm_v128_store32_lane(p + y * stride - 2, wasm_u8x16_narrow_i16x8(r[y], r[y]), 0);
        } else {
            AVC_UNROLL for (int y = 0; y < 4; y++)
                wasm_v128_store64_lane(p + (y - 2) * stride, wasm_u8x16_narrow_i16x8(r[y], r[y]), 0);
        }
    }
}

static void avc_h(uint8_t *p, ptrdiff_t s, int a, int b, int8_t *tc) { avc_filter(p, s, a, b, tc, 1); }
static void avc_v(uint8_t *p, ptrdiff_t s, int a, int b, int8_t *tc) { avc_filter(p, s, a, b, tc, 0); }

/* A product fits a signed halfword even at the implicit weight of 128. If
 * the sum saturates, shifting by at most seven already clips to 0 or 255. */
AVC_INLINE void avc_weight(uint8_t *p, ptrdiff_t stride, int h, int shift, int weight, int offset, int w) {
    if (weight == (1 << shift) && !offset) return;
    const v128_t mult = CONST16(weight), bias = CONST16(offset * (1 << shift) + ((1 << shift) >> 1));
    for (int j = 0; j < h; j++) {
        AVC_UNROLL for (int i = 0; i < w; i += 8) {
            uint8_t *const at = p + j * stride + i;
            v128_t v = wasm_i16x8_mul(wasm_u16x8_load8x8(at), mult);
            v = SHIFT16(wasm_i16x8_add_sat(v, bias), shift);
            wasm_v128_store64_lane(at, wasm_u8x16_narrow_i16x8(v, v), 0);
        }
    }
}
#define WEIGHT(w) static void avc_weight_ ## w(uint8_t *p, ptrdiff_t s, int h, int l, int a, int b) { avc_weight(p, s, h, l, a, b, w); }
WEIGHT(8)
WEIGHT(16)
#undef WEIGHT

/* Pair the two predictions for a signed dot product. The products,
 * combined offset and rounding stay in 32 bits through the final shift. */
AVC_INLINE void avc_biweight(uint8_t *d, uint8_t *s, ptrdiff_t stride, int h, int shift, int wd, int ws, int offset, int w) {
    const v128_t weights = wasm_i32x4_splat((wd & 65535u) | (uint32_t)ws << 16);
    const v128_t bias = wasm_i32x4_splat(((offset + 1) | 1) * (1 << shift));
    for (int j = 0; j < h; j++, d += stride, s += stride) {
        AVC_UNROLL for (int i = 0; i < w; i += 8) {
            const v128_t a = wasm_u16x8_load8x8(d + i), b = wasm_u16x8_load8x8(s + i);
            const v128_t lo = wasm_i16x8_shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11);
            const v128_t hi = wasm_i16x8_shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15);
            const v128_t x = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_dot_i16x8(lo, weights), bias), shift + 1);
            const v128_t y = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_dot_i16x8(hi, weights), bias), shift + 1);
            const v128_t pix = wasm_i16x8_narrow_i32x4(x, y);
            wasm_v128_store64_lane(d + i, wasm_u8x16_narrow_i16x8(pix, pix), 0);
        }
    }
}
#define BIWEIGHT(w) static void avc_biweight_ ## w(uint8_t *d, uint8_t *s, ptrdiff_t stride, int h, int l, int a, int b, int o) { \
    avc_biweight(d, s, stride, h, l, a, b, o, w); \
}
BIWEIGHT(8)
BIWEIGHT(16)
#undef BIWEIGHT

void ff_h264dsp_init(H264DSPContext *c, int depth, int chroma) {
    scalar_dsp_init(c, depth, chroma);
    if (depth != 8 || chroma != 1) return;
    c->h_loop_filter_chroma = chroma_h8;
    c->v_loop_filter_chroma = chroma_v8;
    c->h_loop_filter_chroma_intra = intra_chroma_h;
    c->v_loop_filter_chroma_intra = intra_chroma_v;
    c->v_loop_filter_luma = avc_v;
    c->h_loop_filter_luma = avc_h;
    c->h_loop_filter_luma_intra = intra_h;
    c->v_loop_filter_luma_intra = intra_v;
    c->biweight_pixels_tab[0] = avc_biweight_16;
    c->biweight_pixels_tab[1] = avc_biweight_8;
    c->weight_pixels_tab[0] = avc_weight_16;
    c->weight_pixels_tab[1] = avc_weight_8;
}

#undef PLUS
#undef MINUS
#undef CONST16
#undef AND16
#undef SHIFT16
#undef AVC_INLINE
#undef AVC_UNROLL
