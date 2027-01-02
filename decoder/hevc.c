/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Vector code for FFmpeg's HEVC decoder in WebAssembly. Each function here takes the place of an FFmpeg
 * function and writes the same bytes for every stream that keeps to the standard. A damaged one can hold a luma offset
 * far outside its range, which FFmpeg does not check. Here it wraps at 16 bits, so the samples differ.
 *
 * `bits` is the depth of a sample, 8 or 10. It is always a constant, so a function compiles once for each depth. */
#include <string.h>
#include <wasm_simd128.h>

#include "libavcodec/hevc/dsp.h"
#include "libavcodec/hevc/hevcdec.h"
#include "libavutil/intreadwrite.h"

#define INLINE static inline __attribute__((always_inline))
typedef v128_t V;

#define SPLAT wasm_i16x8_splat
#define ADD wasm_i16x8_add
#define SUB wasm_i16x8_sub
#define ADDS wasm_i16x8_add_sat
#define MUL wasm_i16x8_mul
#define SHL wasm_i16x8_shl
#define SHR wasm_i16x8_shr
#define ADD32 wasm_i32x4_add
#define SHR32 wasm_i32x4_shr
#define DOT wasm_i32x4_dot_i16x8
#define NARROW wasm_i16x8_narrow_i32x4
#define LOW(a, b) wasm_i16x8_shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11)
#define HIGH(a, b) wasm_i16x8_shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15)
#define SIZE(bits) ((bits) > 8 ? 2 : 1)

/* Two factors for DOT. */
INLINE V pair(int a, int b) { return wasm_i32x4_splat((int)((a & 0xffffu) | (unsigned)b << 16)); }

/* Eight samples in 16-bit lanes. A narrower block ignores the lanes that it did not ask for. */
INLINE V samples(const uint8_t *p, int bits) { return bits == 8 ? wasm_u16x8_load8x8(p) : wasm_v128_load(p); }

/* Limits values to the range of a sample and writes the first 8, 4 or 2. */
INLINE void store(uint8_t *p, V v, int bits, int lanes) {
    if (bits == 8) {
        v = wasm_u8x16_narrow_i16x8(v, v);
        if (lanes == 8) wasm_v128_store64_lane(p, v, 0);
        else if (lanes == 4) wasm_v128_store32_lane(p, v, 0);
        else wasm_v128_store16_lane(p, v, 0);
    } else {
        v = wasm_i16x8_min(wasm_i16x8_max(v, SPLAT(0)), SPLAT((1 << bits) - 1));
        if (lanes == 8) wasm_v128_store(p, v);
        else if (lanes == 4) wasm_v128_store64_lane(p, v, 0);
        else wasm_v128_store32_lane(p, v, 0);
    }
}

/* Motion compensation.
 *
 * The filters give values of 14 bits. PUT keeps them for the second reference. UNI rounds them to samples, BI does so
 * after it adds the values kept from the first reference, and UNI_W and BI_W apply weights as well. */
enum { PUT, UNI, BI, UNI_W, BI_W };

typedef struct Output {
    uint8_t *dst;
    ptrdiff_t stride;
    const int16_t *other; /* The values of the first reference. Without one the output, since C moves no pointer from NULL. */
    V weights, offset;
} Output;

/* `bias` is what the filter left out of its value to keep it within 16 bits. The offset of a weighted output has it. */
INLINE void put(const Output *o, int kind, int bits, int lanes, int bias, uint8_t *d, const int16_t *other, V v) {
    if (kind == PUT) {
        wasm_v128_store(d, bias ? ADD(v, SPLAT(bias)) : v);
        return;
    }
    if (kind == UNI) {
        v = SHR(ADDS(v, SPLAT(bias + (1 << (13 - bits)))), 14 - bits);
    } else if (kind == BI) {
        v = SHR(ADDS(ADDS(v, wasm_v128_load(other)), SPLAT(bias + (1 << (14 - bits)))), 15 - bits);
    } else if (kind == UNI_W) {
        v = ADDS(wasm_i16x8_q15mulr_sat(v, o->weights), o->offset);
    } else {
        const V w = wasm_v128_load(other), a = SHR32(ADD32(DOT(LOW(v, w), o->weights), o->offset), 16);
        v = NARROW(a, lanes == 8 ? SHR32(ADD32(DOT(HIGH(v, w), o->weights), o->offset), 16) : a);
    }
    store(d, v, bits, lanes);
}

INLINE Output put_to(int16_t *dst) { return (Output){ (uint8_t *)dst, 2 * MAX_PB_SIZE, dst }; }

/* A weight is divided by a power of two, which depends on the stream. Moved up by this much, the division is by 1 << 15 for
 * UNI_W and by 1 << 16 for BI_W. */
#define MOVED(weight, denom, bits) ((weight) * (1 << (1 + (bits) - (denom))))
INLINE int fits(int weight, int denom, int bits) { return FFABS(MOVED(weight, denom, bits)) < 1 << 14; }

INLINE Output uni_to(uint8_t *dst, ptrdiff_t stride, int bits, int bias, int denom, int weight, int offset) {
    /* The division leaves no rest of a bias. */
    return (Output){ dst, stride, (const int16_t *)dst, SPLAT(MOVED(weight, denom, bits)),
                     SPLAT(offset * (1 << (bits - 8)) + (bias >> (denom + 14 - bits)) * weight) };
}

INLINE Output bi_to(uint8_t *dst, ptrdiff_t stride, const int16_t *other, int bits, int bias, int denom, int weight0, int weight1, int offset) {
    weight0 = MOVED(weight0, denom, bits), weight1 = MOVED(weight1, denom, bits);
    return (Output){ dst, stride, other, pair(weight1, weight0), wasm_i32x4_splat((offset * (1 << (bits - 8)) + 1) * (1 << 15) + bias * weight1) };
}

/* Runs COLUMN(8) for each 8 samples across a block, then COLUMN(4) and COLUMN(2) for what is left. In it `s`, `d` and
 * `p` are at the top of the column in the source, the output and the values of the first reference. */
#define COLUMNS                                                     \
    const int size = SIZE(bits), wide = kind == PUT ? 2 : size;     \
    int x = 0;                                                      \
    for (; x + 8 <= w; x += 8) START(8)                             \
    if (w & 4) { START(4) x += 4; }                                 \
    if (w & 2) START(2)
#define START(lanes) {                                              \
        const uint8_t *s = src + x * size;                          \
        const int16_t *p = o->other + x;                            \
        uint8_t *d = o->dst + x * wide;                             \
        COLUMN(lanes)                                               \
    }
#define ROWS for (int y = 0; y < h; y++, s += ss, d += o->stride, p += MAX_PB_SIZE)
#define TWO_ROWS for (int y = 0; y < h; y += 2, s += 2 * ss, d += 2 * o->stride, p += 2 * MAX_PB_SIZE)

INLINE void copy(uint8_t *, ptrdiff_t, const uint8_t *, ptrdiff_t, int, int);

INLINE void pixels(const Output *o, const uint8_t *src, ptrdiff_t ss, int w, int h, int bits, int kind) {
    /* The reference can be the current picture. If it could overlap the
     * output, keep the weighted predictor's order of reads and writes. */
    if (kind == UNI && ((uintptr_t)src >= (uintptr_t)o->dst + h * o->stride ||
                        (uintptr_t)o->dst >= (uintptr_t)src + h * ss)) {
        copy(o->dst, o->stride, src, ss, w * SIZE(bits), h);
        return;
    }
    const int bias = 0;
#define COLUMN(lanes) ROWS put(o, kind, bits, lanes, bias, d, p, SHL(samples(s, bits), 14 - bits));
    COLUMNS
#undef COLUMN
}

/* The 8-tap filters for one, two and three quarters of a sample. A sum of 10-bit samples needs 18 bits before it is
 * divided by 4, so the part of each factor that is a multiple of 4 skips the division. */
INLINE V luma(V a, V b, V c, V d, V e, V f, V g, V h, int fraction, int bits) {
    if (fraction == 2) { /* -1 4 -11 40 40 -11 4 -1 */
        a = ADD(a, h), b = ADD(b, g), c = ADD(c, f), d = ADD(d, e);
        if (bits == 8) return ADD(SUB(MUL(d, SPLAT(40)), MUL(c, SPLAT(11))), SUB(SHL(b, 2), a));
        return ADD(SUB(MUL(d, SPLAT(10)), MUL(c, SPLAT(3))), ADD(SHR(SUB(c, a), 2), b));
    }
    if (fraction == 3) {
        const V t = d, u = c, v = b;
        a = h, b = g, c = f, d = e, e = t, f = u, g = v;
    }
    /* -1 4 -10 58 17 -5 1 */
    if (bits == 8)
        return ADD(ADD(SUB(MUL(d, SPLAT(58)), MUL(c, SPLAT(10))), SUB(MUL(e, SPLAT(17)), MUL(f, SPLAT(5)))),
                   ADD(SHL(b, 2), SUB(g, a)));
    const V rest = ADD(ADD(SUB(g, a), SUB(e, f)), SHL(SUB(d, c), 1));
    return ADD(ADD(SHR(rest, 2), SUB(b, f)), SUB(SHL(ADD(e, SHL(d, 2)), 2), SHL(ADD(c, d), 1)));
}

#define ACROSS(s) samples((s) - 3 * size, bits), samples((s) - 2 * size, bits), samples((s) - size, bits), samples(s, bits), \
    samples((s) + size, bits), samples((s) + 2 * size, bits), samples((s) + 3 * size, bits), samples((s) + 4 * size, bits)

INLINE void luma_h(const Output *o, const uint8_t *src, ptrdiff_t ss, int w, int h, int fraction, int bits, int kind) {
    const int bias = 0;
#define COLUMN(lanes) ROWS put(o, kind, bits, lanes, bias, d, p, luma(ACROSS(s), fraction, bits));
    COLUMNS
#undef COLUMN
}

INLINE void luma_v(const Output *o, const uint8_t *src, ptrdiff_t ss, int w, int h, int fraction, int bits, int kind) {
    const int bias = 0;
#define COLUMN(lanes)                                               \
    V r0 = samples(s - 3 * ss, bits), r1 = samples(s - 2 * ss, bits), r2 = samples(s - ss, bits), r3 = samples(s, bits), \
      r4 = samples(s + ss, bits), r5 = samples(s + 2 * ss, bits), r6 = samples(s + 3 * ss, bits); \
    s += 4 * ss;                                                    \
    TWO_ROWS {                                                      \
        const V r7 = samples(s, bits), r8 = samples(s + ss, bits);  \
        put(o, kind, bits, lanes, bias, d, p, luma(r0, r1, r2, r3, r4, r5, r6, r7, fraction, bits)); \
        put(o, kind, bits, lanes, bias, d + o->stride, p + MAX_PB_SIZE, luma(r1, r2, r3, r4, r5, r6, r7, r8, fraction, bits)); \
        r0 = r2, r1 = r3, r2 = r4, r3 = r5, r4 = r6, r5 = r7, r6 = r8; \
    }
    COLUMNS
#undef COLUMN
}

/* The second filter of luma can need 17 bits, but not once 8192 is taken off what goes in. Its factors add up to 64 and
 * it divides by 64, so exactly 8192 is missing from what comes out. */
#define LUMA_BIAS 8192
typedef struct Pair { V low, high; } Pair;

/* Filters 8 samples in each row and pairs each row with the one below it. */
INLINE void across(Pair *t, const uint8_t *s, ptrdiff_t ss, int rows, int fraction, int bits) {
    const int size = SIZE(bits);
    V above = SUB(luma(ACROSS(s), fraction, bits), SPLAT(LUMA_BIAS));
    for (int y = 1; y < rows; y++) {
        s += ss;
        const V v = SUB(luma(ACROSS(s), fraction, bits), SPLAT(LUMA_BIAS));
        *t++ = (Pair){ LOW(above, v), HIGH(above, v) };
        above = v;
    }
}

#define ACROSS_FOR(bits)                                            \
static void across_ ## bits(Pair *t, const uint8_t *s, ptrdiff_t ss, int rows, int fraction) { \
    if (fraction == 1) across(t, s, ss, rows, 1, bits);             \
    else if (fraction == 2) across(t, s, ss, rows, 2, bits);        \
    else across(t, s, ss, rows, 3, bits);                           \
}
ACROSS_FOR(8)
ACROSS_FOR(10)

INLINE void luma_hv(const Output *o, const uint8_t *src, ptrdiff_t ss, int w, int h, int mx, int my, int bits, int kind) {
    const int bias = LUMA_BIAS;
    const int8_t *f = ff_hevc_qpel_filters[my];
    const V f0 = pair(f[0], f[1]), f1 = pair(f[2], f[3]), f2 = pair(f[4], f[5]), f3 = pair(f[6], f[7]);
    Pair rows[MAX_PB_SIZE + QPEL_EXTRA];
#define SUM(half) SHR32(ADD32(ADD32(DOT(t[0].half, f0), DOT(t[2].half, f1)), ADD32(DOT(t[4].half, f2), DOT(t[6].half, f3))), 6)
#define COLUMN(lanes)                                               \
    const Pair *t = rows;                                           \
    (bits == 8 ? across_8 : across_10)(rows, s - QPEL_EXTRA_BEFORE * ss, ss, h + QPEL_EXTRA, mx); \
    ROWS {                                                          \
        const V a = SUM(low);                                       \
        put(o, kind, bits, lanes, bias, d, p, NARROW(a, lanes == 8 ? SUM(high) : a)); \
        t++;                                                        \
    }
    COLUMNS
#undef COLUMN
#undef SUM
}

/* The 4-tap filters. All factors are even, and half the sum of 10-bit samples spans 16 bits, though not around zero. */
#define CHROMA_BIAS(bits) ((bits) == 8 ? 0 : 4096)
typedef struct Taps { V a, b, c, d; } Taps;

INLINE Taps taps(int fraction, int bits) {
    const int8_t *f = ff_hevc_epel_filters[fraction];
    const int half = bits > 8;
    return (Taps){ SPLAT(f[0] >> half), SPLAT(f[1] >> half), SPLAT(f[2] >> half), SPLAT(f[3] >> half) };
}

INLINE V chroma(V a, V b, V c, V d, const Taps *f, int bits) {
    const V v = ADD(ADD(MUL(a, f->a), MUL(b, f->b)), ADD(MUL(c, f->c), MUL(d, f->d)));
    return bits == 8 ? v : SHR(SUB(v, SPLAT(2 * CHROMA_BIAS(bits))), 1);
}

#define ACROSS_CHROMA(s) samples((s) - size, bits), samples(s, bits), samples((s) + size, bits), samples((s) + 2 * size, bits)

INLINE void chroma_h(const Output *o, const uint8_t *src, ptrdiff_t ss, int w, int h, int fraction, int bits, int kind) {
    const int bias = CHROMA_BIAS(bits);
    const Taps f = taps(fraction, bits);
#define COLUMN(lanes) ROWS put(o, kind, bits, lanes, bias, d, p, chroma(ACROSS_CHROMA(s), &f, bits));
    COLUMNS
#undef COLUMN
}

INLINE void chroma_v(const Output *o, const uint8_t *src, ptrdiff_t ss, int w, int h, int fraction, int bits, int kind) {
    const int bias = CHROMA_BIAS(bits);
    const Taps f = taps(fraction, bits);
#define COLUMN(lanes)                                               \
    V r0 = samples(s - ss, bits), r1 = samples(s, bits), r2 = samples(s + ss, bits); \
    s += 2 * ss;                                                    \
    TWO_ROWS {                                                      \
        const V r3 = samples(s, bits), r4 = samples(s + ss, bits);  \
        put(o, kind, bits, lanes, bias, d, p, chroma(r0, r1, r2, r3, &f, bits)); \
        put(o, kind, bits, lanes, bias, d + o->stride, p + MAX_PB_SIZE, chroma(r1, r2, r3, r4, &f, bits)); \
        r0 = r2, r1 = r3, r2 = r4;                                  \
    }
    COLUMNS
#undef COLUMN
}

INLINE void chroma_hv(const Output *o, const uint8_t *src, ptrdiff_t ss, int w, int h, int mx, int my, int bits, int kind) {
    const int bias = CHROMA_BIAS(bits);
    const Taps f = taps(mx, bits);
    const int8_t *g = ff_hevc_epel_filters[my];
    const V g0 = pair(g[0], g[1]), g1 = pair(g[2], g[3]);
#define SUM(half) SHR32(ADD32(DOT(t0.half, g0), DOT(t2.half, g1)), 6)
#define COLUMN(lanes)                                               \
    const V r0 = chroma(ACROSS_CHROMA(s - ss), &f, bits), r1 = chroma(ACROSS_CHROMA(s), &f, bits); \
    V r2 = chroma(ACROSS_CHROMA(s + ss), &f, bits);                 \
    Pair t0 = { LOW(r0, r1), HIGH(r0, r1) }, t1 = { LOW(r1, r2), HIGH(r1, r2) }; \
    s += 2 * ss;                                                    \
    ROWS {                                                          \
        const V r3 = chroma(ACROSS_CHROMA(s), &f, bits);            \
        const Pair t2 = { LOW(r2, r3), HIGH(r2, r3) };              \
        const V a = SUM(low);                                       \
        put(o, kind, bits, lanes, bias, d, p, NARROW(a, lanes == 8 ? SUM(high) : a)); \
        t0 = t1, t1 = t2, r2 = r3;                                  \
    }
    COLUMNS
#undef COLUMN
#undef SUM
}

/* FFmpeg's own functions, for 8 and for 10 bits. Weights that are too large for the vector code, which encoders hardly write,
 * go there. */
static HEVCDSPContext plain_functions[2];

/* A weighted slice may keep the default weights for a block. With no
 * offset, each weight equal to its divisor gives the ordinary prediction. */
/* FFmpeg's five signatures for one filter. `RUN(kind)` runs it on `src`, `ss`, `w`, `h`, `mx`, `my` and `o`. */
#define OUTPUTS(name, taps, bits, bias, RUN)                                                                            \
static void name ## _ ## bits(int16_t *dst, const uint8_t *src, ptrdiff_t ss, int h, intptr_t mx, intptr_t my, int w) \
{ const Output to = put_to(dst), *o = &to; RUN(bits, PUT) }                                                             \
static void name ## _uni_ ## bits(uint8_t *dst, ptrdiff_t ds, const uint8_t *src, ptrdiff_t ss, int h, intptr_t mx, intptr_t my, int w) \
{ const Output to = { dst, ds, (const int16_t *)dst }, *o = &to; RUN(bits, UNI) }                                       \
static void name ## _uni_w_ ## bits(uint8_t *dst, ptrdiff_t ds, const uint8_t *src, ptrdiff_t ss, int h, int denom, int weight, \
                                    int offset, intptr_t mx, intptr_t my, int w) {                                      \
    if (!offset && weight == (1 << denom)) {                                                                            \
        name ## _uni_ ## bits(dst, ds, src, ss, h, mx, my, w);                                                          \
        return;                                                                                                         \
    }                                                                                                                   \
    if (!fits(weight, denom, bits)) {                                                                                   \
        plain_functions[bits > 8].put_hevc_ ## taps ## _uni_w[1][!!my][!!mx](dst, ds, src, ss, h, denom, weight, offset, mx, my, w); \
        return;                                                                                                         \
    }                                                                                                                   \
    const Output to = uni_to(dst, ds, bits, bias, denom, weight, offset), *o = &to;                                           \
    RUN(bits, UNI_W)                                                                                                    \
}                                                                                                                       \
static void name ## _bi_ ## bits(uint8_t *dst, ptrdiff_t ds, const uint8_t *src, ptrdiff_t ss, const int16_t *other, int h, \
                                 intptr_t mx, intptr_t my, int w)                                                       \
{ const Output to = { dst, ds, other }, *o = &to; RUN(bits, BI) }                                                       \
static void name ## _bi_w_ ## bits(uint8_t *dst, ptrdiff_t ds, const uint8_t *src, ptrdiff_t ss, const int16_t *other, int h, \
                                   int denom, int weight0, int weight1, int offset, intptr_t mx, intptr_t my, int w) {  \
    if (!offset && weight0 == (1 << denom) && weight1 == weight0) {                                                     \
        name ## _bi_ ## bits(dst, ds, src, ss, other, h, mx, my, w);                                                    \
        return;                                                                                                         \
    }                                                                                                                   \
    if (!fits(weight0, denom, bits) || !fits(weight1, denom, bits)) {                                                   \
        plain_functions[bits > 8].put_hevc_ ## taps ## _bi_w[1][!!my][!!mx](dst, ds, src, ss, other, h, denom, weight0, weight1, offset, mx, my, w); \
        return;                                                                                                         \
    }                                                                                                                   \
    const Output to = bi_to(dst, ds, other, bits, bias, denom, weight0, weight1, offset), *o = &to;                     \
    RUN(bits, BI_W)                                                                                                     \
}

#define BY_QUARTER(filter, fraction, bits, kind)                    \
    if (fraction == 1) filter(o, src, ss, w, h, 1, bits, kind);     \
    else if (fraction == 2) filter(o, src, ss, w, h, 2, bits, kind); \
    else filter(o, src, ss, w, h, 3, bits, kind);
#define PIXELS(bits, kind) pixels(o, src, ss, w, h, bits, kind);
#define LUMA_H(bits, kind) BY_QUARTER(luma_h, mx, bits, kind)
#define LUMA_V(bits, kind) BY_QUARTER(luma_v, my, bits, kind)
#define LUMA_HV(bits, kind) luma_hv(o, src, ss, w, h, mx, my, bits, kind);
#define CHROMA_H(bits, kind) chroma_h(o, src, ss, w, h, mx, bits, kind);
#define CHROMA_V(bits, kind) chroma_v(o, src, ss, w, h, my, bits, kind);
#define CHROMA_HV(bits, kind) chroma_hv(o, src, ss, w, h, mx, my, bits, kind);

#define MOTION(bits)                                                \
    OUTPUTS(pixels, qpel, bits, 0, PIXELS)                                \
    OUTPUTS(luma_h, qpel, bits, 0, LUMA_H)                                \
    OUTPUTS(luma_v, qpel, bits, 0, LUMA_V)                                \
    OUTPUTS(luma_hv, qpel, bits, LUMA_BIAS, LUMA_HV)                      \
    OUTPUTS(chroma_h, epel, bits, CHROMA_BIAS(bits), CHROMA_H)            \
    OUTPUTS(chroma_v, epel, bits, CHROMA_BIAS(bits), CHROMA_V)            \
    OUTPUTS(chroma_hv, epel, bits, CHROMA_BIAS(bits), CHROMA_HV)
MOTION(8)
MOTION(10)

/* A whole sample needs no filter at all. */
INLINE void copy(uint8_t *dst, ptrdiff_t ds, const uint8_t *src, ptrdiff_t ss, int bytes, int h) {
    for (int y = 0; y < h; y++, dst += ds, src += ss) {
        int x = 0;
        for (; x + 16 <= bytes; x += 16) wasm_v128_store(dst + x, wasm_v128_load(src + x));
        if (bytes & 8) memcpy(dst + x, src + x, 8), x += 8;
        if (bytes & 4) memcpy(dst + x, src + x, 4), x += 4;
        if (bytes & 2) memcpy(dst + x, src + x, 2);
    }
}
static void copy_8(uint8_t *dst, ptrdiff_t ds, const uint8_t *src, ptrdiff_t ss, int h, intptr_t mx, intptr_t my, int w) {
    copy(dst, ds, src, ss, w, h);
}
static void copy_10(uint8_t *dst, ptrdiff_t ds, const uint8_t *src, ptrdiff_t ss, int h, intptr_t mx, intptr_t my, int w) {
    copy(dst, ds, src, ss, 2 * w, h);
}

/* Inverse transforms.
 *
 * Each pass works on 8 columns and writes its result turned by 90 degrees, so both passes are the same. They differ in what
 * they divide by, and that is in the factors: moved up, the division is always by 1 << DIVISION. Most blocks have coefficients
 * in a corner only. So a pass is compiled for several numbers of rows that can hold any. */
#define DIVISION 12
typedef struct Factors { int32_t of4[2][4], of8[2][4], of16[4][8], of32[8][16], sine[2][4]; } Factors;
/* For the first pass, then for the second one with 10 and with 8 bits. */
enum { FIRST_PASS, SECOND_10, SECOND_8 };
static Factors factors[3];

/* The standard's factor for the cosine of n / 64 of a half turn. */
static int cosine(int n) {
    static const int8_t quarter[33] = { 64, 90, 90, 90, 89, 88, 87, 85, 83, 82, 80, 78, 75, 73, 70, 67, 64,
                                        61, 57, 54, 50, 46, 43, 38, 36, 31, 25, 22, 18, 13, 9, 4, 0 };
    n &= 127;
    if (n > 64) n = 128 - n;
    return n > 32 ? -quarter[64 - n] : quarter[n];
}

static int32_t two(int a, int b) { return (int32_t)((a & 0xffffu) | (unsigned)b << 16); }

/* Row `a` and row `b` of the matrix for a transform of 32 / `step` points, as a pair for DOT. */
static int32_t factor(int step, int a, int b, int k, int scale) {
    return two(scale * cosine(a * (2 * k + 1) * step), scale * cosine(b * (2 * k + 1) * step));
}

static __attribute__((constructor)) void fill_factors(void) {
    static const int8_t sine[4][4] = { { 29, 55, 74, 84 }, { 74, 74, 0, -74 }, { 84, -29, -74, 55 }, { 55, -84, 74, -29 } };
    static const uint8_t shifts[] = { 7, 20 - 10, 20 - 8 };
    for (int pass = 0; pass < 3; pass++) for (int k = 0; k < 16; k++) for (int n = 0; n < 8; n++) {
        Factors *const f = &factors[pass];
        const int a = 4 * n + 1, b = 4 * n + 3, scale = 1 << (DIVISION - shifts[pass]);
        f->of32[n][k] = factor(1, a, b, k, scale);
        if (k < 8 && n < 4) f->of16[n][k] = factor(2, a, b, k, scale);
        if (k < 4 && n < 2) {
            f->of8[n][k] = factor(4, a, b, k, scale);
            f->of4[n][k] = factor(8, 2 * n, 2 * n + 1, k, scale);
            f->sine[n][k] = two(scale * sine[2 * n][k], scale * sine[2 * n + 1][k]);
        }
    }
}

#define UNROLL _Pragma("clang loop unroll(full)")

INLINE void transpose(V *r) {
    UNROLL for (int n = 0; n < 3; n++) {
        V t[8];
        UNROLL for (int i = 0; i < 4; i++) t[2 * i] = LOW(r[i], r[i + 4]), t[2 * i + 1] = HIGH(r[i], r[i + 4]);
        UNROLL for (int i = 0; i < 8; i++) r[i] = t[i];
    }
}

/* One pass over 8 columns of a transform of `n` points. Rows from `rows` on are zero. `lanes` is 4 when the last 4
 * columns are zero too. Then their part of the output keeps what it had. */
INLINE void pass(int16_t *dst, const int16_t *src, const Factors *f, int n, int rows, int lanes) {
    V r[32], out[2][32], z[8];
    UNROLL for (int i = 0; i < 32; i++) r[i] = i < rows ? wasm_v128_load(src + i * n) : SPLAT(0);
    UNROLL for (int half = 0; half < lanes / 4; half++) {
        V *e = out[half];
#define ZIP(a, b) (half ? HIGH(r[a], r[b]) : LOW(r[a], r[b]))
#define SUM(factors, count) ({                                      \
        V v = DOT(z[0], wasm_v128_load32_splat(&f->factors[0][k]));    \
        UNROLL for (int i = 1; i < (count); i++) v = ADD32(v, DOT(z[i], wasm_v128_load32_splat(&f->factors[i][k]))); \
        v; })
        const int step = n / 4;
        z[0] = ZIP(0, step), z[1] = ZIP(2 * step, 3 * step);
        UNROLL for (int k = 0; k < 4; k++)
            e[k] = ADD32(SUM(of4, rows > 2 * step ? 2 : 1), wasm_i32x4_splat(1 << (DIVISION - 1)));
        /* The odd rows of twice as many points tell the first half of the output from the mirrored second half. */
#define ODD(points, factors) if (n >= points) {                     \
        const int gap = n / points, count = (rows + 4 * gap - 1) / (4 * gap); \
        UNROLL for (int i = 0; i < count; i++) z[i] = ZIP((4 * i + 1) * gap, (4 * i + 3) * gap); \
        UNROLL for (int k = 0; k < points / 2; k++) {               \
            const V o = SUM(factors, count), v = e[k];              \
            e[k] = ADD32(v, o), e[points - 1 - k] = wasm_i32x4_sub(v, o); \
        }                                                           \
    }
        ODD(8, of8)
        ODD(16, of16)
        ODD(32, of32)
#undef ODD
#undef SUM
#undef ZIP
    }
    UNROLL for (int k = 0; k < n; k += 8) {
        V t[8];
        UNROLL for (int i = 0; i < 8; i++)
            t[i] = NARROW(SHR32(out[0][k + i], DIVISION), SHR32(out[lanes / 8][k + i], DIVISION));
        transpose(t);
        UNROLL for (int i = 0; i < lanes; i++) wasm_v128_store(dst + i * n + k, t[i]);
    }
}

#define PASS(n, rows, lanes)                                        \
static void pass_ ## n ## _ ## rows ## _ ## lanes(int16_t *dst, const int16_t *src, const Factors *f) { pass(dst, src, f, n, rows, lanes); }
PASS(8, 4, 4) PASS(8, 4, 8) PASS(8, 8, 8)
PASS(16, 4, 8) PASS(16, 8, 8) PASS(16, 12, 8) PASS(16, 16, 8)
PASS(32, 8, 8) PASS(32, 16, 8) PASS(32, 24, 8) PASS(32, 32, 8)

typedef void (*Pass)(int16_t *dst, const int16_t *src, const Factors *f);

/* The number of rows, in fours, down to the last one that holds anything in these 8 columns. */
INLINE int filled(const int16_t *src, int n, int rows) {
    while (rows > 4) {
        const int16_t *r = src + (rows - 4) * n;
        if (wasm_v128_any_true(wasm_v128_or(wasm_v128_or(wasm_v128_load(r), wasm_v128_load(r + n)),
                                            wasm_v128_or(wasm_v128_load(r + 2 * n), wasm_v128_load(r + 3 * n))))) break;
        rows -= 4;
    }
    return rows;
}

/* Coefficients lie in the first `limit` columns and, in columns x and on, in the first limit + 4 - x rows. */
INLINE void inverse(int16_t *c, int limit, int n, const Pass *passes, const Factors *second) {
    _Alignas(16) int16_t t[32 * 32];
    const int columns = limit < n ? limit : n, unit = n == 32 ? 8 : 4;
    if (n == 8 && limit == 4) pass_8_4_4(t, c, factors);
    else for (int x = 0; x < columns; x += 8) {
        const int most = limit + 4 - x;
        passes[(filled(c + x, n, most < n ? most & ~3 : n) - 1) / unit](t + x * n, c + x, factors);
    }
    for (int y = 0; y < n; y += 8) passes[(columns - 1) / unit](c + y * n, t + y, second);
}
static void inverse_8(int16_t *c, int limit, const Factors *second) {
    static const Pass passes[] = { pass_8_4_8, pass_8_8_8 };
    inverse(c, limit, 8, passes, second);
}
static void inverse_16(int16_t *c, int limit, const Factors *second) {
    static const Pass passes[] = { pass_16_4_8, pass_16_8_8, pass_16_12_8, pass_16_16_8 };
    inverse(c, limit, 16, passes, second);
}
static void inverse_32(int16_t *c, int limit, const Factors *second) {
    static const Pass passes[] = { pass_32_8_8, pass_32_16_8, pass_32_24_8, pass_32_32_8 };
    inverse(c, limit, 32, passes, second);
}

/* 4 by 4 samples: two rows in one vector, before each pass and after. */
INLINE void four(int16_t *c, const int32_t first[2][4], const int32_t second[2][4]) {
    V a = wasm_v128_load(c), b = wasm_v128_load(c + 8);
    UNROLL for (int n = 0; n < 2; n++) {
        const int32_t (*const f)[4] = n ? second : first;
        const V x = LOW(a, wasm_i64x2_shuffle(a, a, 1, 0)), y = LOW(b, wasm_i64x2_shuffle(b, b, 1, 0));
        V o[4];
        UNROLL for (int k = 0; k < 4; k++)
            o[k] = SHR32(ADD32(ADD32(DOT(x, wasm_v128_load32_splat(&f[0][k])), DOT(y, wasm_v128_load32_splat(&f[1][k]))),
                               wasm_i32x4_splat(1 << (DIVISION - 1))), DIVISION);
        const V u = NARROW(o[0], o[1]), v = NARROW(o[2], o[3]), low = LOW(u, v), high = HIGH(u, v);
        a = LOW(low, high), b = HIGH(low, high);
    }
    wasm_v128_store(c, a);
    wasm_v128_store(c + 8, b);
}

#define INVERSE(bits)                                               \
static void idct_4_ ## bits(int16_t *c, int limit) { four(c, factors[FIRST_PASS].of4, factors[SECOND_ ## bits].of4); } \
static void idct_8_ ## bits(int16_t *c, int limit) { inverse_8(c, limit, &factors[SECOND_ ## bits]); } \
static void idct_16_ ## bits(int16_t *c, int limit) { inverse_16(c, limit, &factors[SECOND_ ## bits]); } \
static void idct_32_ ## bits(int16_t *c, int limit) { inverse_32(c, limit, &factors[SECOND_ ## bits]); } \
static void dst_4_ ## bits(int16_t *c) { four(c, factors[FIRST_PASS].sine, factors[SECOND_ ## bits].sine); }
INVERSE(8)
INVERSE(10)

INLINE void add_residual(uint8_t *dst, const int16_t *r, ptrdiff_t stride, int n, int bits) {
    if (n == 4) {
        V pairs[2];
        UNROLL for (int i = 0; i < 2; i++) {
            const uint8_t *row = dst + 2 * i * stride;
            const V v = bits == 8
                ? wasm_u16x8_extend_low_u8x16(wasm_v128_load32_lane(row + stride, wasm_v128_load32_zero(row), 1))
                : wasm_v128_load64_lane(row + stride, wasm_v128_load64_zero(row), 1);
            pairs[i] = ADDS(v, wasm_v128_load(r + 8 * i));
        }
        if (bits == 8) {
            const V bytes = wasm_u8x16_narrow_i16x8(pairs[0], pairs[1]);
            wasm_v128_store32_lane(dst, bytes, 0);
            wasm_v128_store32_lane(dst + stride, bytes, 1);
            wasm_v128_store32_lane(dst + 2 * stride, bytes, 2);
            wasm_v128_store32_lane(dst + 3 * stride, bytes, 3);
        } else {
            UNROLL for (int i = 0; i < 2; i++) {
                const V v = wasm_i16x8_min(wasm_i16x8_max(pairs[i], SPLAT(0)), SPLAT((1 << bits) - 1));
                wasm_v128_store64_lane(dst + 2 * i * stride, v, 0);
                wasm_v128_store64_lane(dst + (2 * i + 1) * stride, v, 1);
            }
        }
        return;
    }
    for (int y = 0; y < n; y++, dst += stride, r += n)
        UNROLL for (int x = 0; x < n; x += 8)
            store(dst + x * SIZE(bits), ADDS(samples(dst + x * SIZE(bits), bits), wasm_v128_load(r + x)), bits, 8);
}
#define RESIDUAL(n, bits) static void add_ ## n ## _ ## bits(uint8_t *dst, const int16_t *r, ptrdiff_t stride) { add_residual(dst, r, stride, n, bits); }
#define RESIDUALS(bits) RESIDUAL(4, bits) RESIDUAL(8, bits) RESIDUAL(16, bits) RESIDUAL(32, bits)
RESIDUALS(8)
RESIDUALS(10)

/* Deblocking and sample offsets. */

INLINE V limit(V v, V most) { return wasm_i16x8_max(wasm_i16x8_min(v, most), wasm_i16x8_neg(most)); }
INLINE V distance(V a, V b) { return wasm_i16x8_abs(SUB(a, b)); }
#define SELECT wasm_v128_bitselect
#define GREATER wasm_i16x8_gt
#define ANY wasm_v128_any_true
/* The first and the last line of each half, in all lines of that half. */
#define FIRST(v) wasm_i16x8_shuffle(v, v, 0, 0, 0, 0, 4, 4, 4, 4)
#define LAST(v) wasm_i16x8_shuffle(v, v, 3, 3, 3, 3, 7, 7, 7, 7)

/* Eight lines across an edge between blocks. Each half of them has its own limit `tc` and makes its own choice between no
 * filter, a weak and a strong one. */
INLINE void deblock(uint8_t *pix, ptrdiff_t stride, int beta, const int32_t *tcs, int bits, int upright) {
    /* A zero threshold rules out both filters. With both limits zero
     * neither half can change a sample. Avoid fetching the block. */
    if (!beta || !(tcs[0] | tcs[1])) return;
    V r[8];
    uint8_t *const at = pix - 4 * (upright ? SIZE(bits) : stride);
    UNROLL for (int i = 0; i < 8; i++) r[i] = samples(at + i * stride, bits);
    if (upright) transpose(r);
    const V p3 = r[0], p2 = r[1], p1 = r[2], p0 = r[3], q0 = r[4], q1 = r[5], q2 = r[6], q3 = r[7];
    beta <<= bits - 8;

    const V dp = distance(ADD(p2, p0), SHL(p1, 1)), dq = distance(ADD(q2, q0), SHL(q1, 1)), d = ADD(dp, dq);
    const V on = GREATER(SPLAT(beta), ADD(FIRST(d), LAST(d)));
    if (!ANY(on)) return;
    const V tc = SHL(wasm_i16x8_make(tcs[0], tcs[0], tcs[0], tcs[0], tcs[1], tcs[1], tcs[1], tcs[1]), bits - 8), tc2 = SHL(tc, 1);
    const V flat = wasm_v128_and(wasm_v128_and(GREATER(SPLAT(beta >> 3), ADD(distance(p3, p0), distance(q3, q0))),
                                               GREATER(SPLAT(beta >> 2), SHL(d, 1))),
                                 GREATER(SHR(ADD(ADD(SHL(tc, 2), tc), SPLAT(1)), 1), distance(p0, q0)));
    const V strong = wasm_v128_and(on, wasm_v128_and(FIRST(flat), LAST(flat))), weak = wasm_v128_andnot(on, strong);

    if (ANY(weak)) {
        const V step = SHR(ADD(SUB(MUL(SUB(q0, p0), SPLAT(9)), MUL(SUB(q1, p1), SPLAT(3))), SPLAT(8)), 4);
        const V now = wasm_v128_and(weak, GREATER(MUL(tc, SPLAT(10)), wasm_i16x8_abs(step))), side = SPLAT((beta + (beta >> 1)) >> 3);
        const V delta = wasm_v128_and(limit(step, tc), now), half = SHR(tc, 1);
        const V more_p = wasm_v128_and(now, GREATER(side, ADD(FIRST(dp), LAST(dp)))), more_q = wasm_v128_and(now, GREATER(side, ADD(FIRST(dq), LAST(dq))));
        r[3] = ADD(p0, delta), r[4] = SUB(q0, delta);
        r[2] = ADD(p1, wasm_v128_and(more_p, limit(SHR(ADD(SUB(wasm_u16x8_avgr(p2, p0), p1), delta), 1), half)));
        r[5] = ADD(q1, wasm_v128_and(more_q, limit(SHR(SUB(SUB(wasm_u16x8_avgr(q2, q0), q1), delta), 1), half)));
    }
    if (ANY(strong)) {
        const V pq = ADD(p0, q0), p = ADD(ADD(p2, p1), pq), q = ADD(ADD(q2, q1), pq);
#define STRONG(i, v, sum, shift) r[i] = SELECT(ADD(v, limit(SUB(SHR(ADD(sum, SPLAT(1 << (shift - 1))), shift), v), tc2)), r[i], strong)
        STRONG(1, p2, ADD(p, SHL(ADD(p3, p2), 1)), 3);
        STRONG(2, p1, p, 2);
        STRONG(3, p0, ADD(ADD(p, pq), ADD(p1, q1)), 3);
        STRONG(4, q0, ADD(ADD(q, pq), ADD(p1, q1)), 3);
        STRONG(5, q1, q, 2);
        STRONG(6, q2, ADD(q, SHL(ADD(q3, q2), 1)), 3);
#undef STRONG
    }
    if (upright) transpose(r);
    UNROLL for (int i = upright ? 0 : 1; i < (upright ? 8 : 7); i++) store(at + i * stride, r[i], bits, 8);
}

/* Adds to each sample the offset that `index` names. */
INLINE void offset(uint8_t *dst, V sample, V index, V offsets, int bits, int lanes) {
    store(dst, ADD(sample, SHR(SHL(wasm_i8x16_swizzle(offsets, index), 8), 8)), bits, lanes);
}
#define SAMPLES                                                     \
    for (int y = 0; y < h; y++, dst += ds, src += ss) {             \
        int x = 0;                                                  \
        for (; x + 8 <= w; x += 8) PART(8)                        \
        if (x < w) PART(4)                                        \
    }

INLINE void band(uint8_t *dst, const uint8_t *src, ptrdiff_t ds, ptrdiff_t ss, const int16_t *o, int first, int w, int h, int bits) {
    const V offsets = wasm_i8x16_make(o[1], o[2], o[3], o[4], 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
#define PART(lanes) {                                             \
        const V v = samples(src + x * SIZE(bits), bits);            \
        offset(dst + x * SIZE(bits), v, wasm_v128_and(SUB(SHR(v, bits - 5), SPLAT(first)), SPLAT(31)), offsets, bits, lanes); \
    }
    SAMPLES
#undef PART
}

INLINE void edge(uint8_t *dst, const uint8_t *src, ptrdiff_t ds, const int16_t *o, int direction, int w, int h, int bits) {
    const ptrdiff_t ss = 2 * MAX_PB_SIZE + AV_INPUT_BUFFER_PADDING_SIZE;
    const ptrdiff_t next = (direction == SAO_EO_HORIZ ? 0 : ss) + SIZE(bits) * (direction == SAO_EO_VERT ? 0 : direction == SAO_EO_45D ? -1 : 1);
    const V offsets = wasm_i8x16_make(o[1], o[2], o[0], o[3], o[4], 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
#define PART(lanes) {                                             \
        const uint8_t *s = src + x * SIZE(bits);                    \
        const V v = samples(s, bits), a = samples(s - next, bits), b = samples(s + next, bits); \
        const V sum = ADD(SUB(GREATER(a, v), GREATER(v, a)), SUB(GREATER(b, v), GREATER(v, b))); \
        offset(dst + x * SIZE(bits), v, ADD(sum, SPLAT(2)), offsets, bits, lanes); \
    }
    SAMPLES
#undef PART
}

#define IN_LOOP(bits)                                               \
static void deblock_v_ ## bits(uint8_t *p, ptrdiff_t stride, int beta, const int32_t *tc, const uint8_t *no_p, const uint8_t *no_q) { deblock(p, stride, beta, tc, bits, 1); } \
static void deblock_h_ ## bits(uint8_t *p, ptrdiff_t stride, int beta, const int32_t *tc, const uint8_t *no_p, const uint8_t *no_q) { deblock(p, stride, beta, tc, bits, 0); } \
static void band_ ## bits(uint8_t *dst, const uint8_t *src, ptrdiff_t ds, ptrdiff_t ss, const int16_t *o, int first, int w, int h) { band(dst, src, ds, ss, o, first, w, h, bits); } \
static void edge_ ## bits(uint8_t *dst, const uint8_t *src, ptrdiff_t ds, const int16_t *o, int direction, int w, int h) { edge(dst, src, ds, o, direction, w, h, bits); }
IN_LOOP(8)
IN_LOOP(10)

#define FILTERS(kind, bits)                                         \
    c->put_hevc_qpel ## kind[i][0][0] = c->put_hevc_epel ## kind[i][0][0] = pixels ## kind ## _ ## bits; \
    c->put_hevc_qpel ## kind[i][0][1] = luma_h ## kind ## _ ## bits; \
    c->put_hevc_qpel ## kind[i][1][0] = luma_v ## kind ## _ ## bits; \
    c->put_hevc_qpel ## kind[i][1][1] = luma_hv ## kind ## _ ## bits; \
    c->put_hevc_epel ## kind[i][0][1] = chroma_h ## kind ## _ ## bits; \
    c->put_hevc_epel ## kind[i][1][0] = chroma_v ## kind ## _ ## bits; \
    c->put_hevc_epel ## kind[i][1][1] = chroma_hv ## kind ## _ ## bits;
#define DEPTH(bits)                                                 \
    for (int i = 0; i < 10; i++) {                                  \
        FILTERS(, bits) FILTERS(_uni, bits) FILTERS(_uni_w, bits) FILTERS(_bi, bits) FILTERS(_bi_w, bits) \
        c->put_hevc_qpel_uni[i][0][0] = c->put_hevc_epel_uni[i][0][0] = copy_ ## bits; \
    }                                                               \
    c->idct[0] = idct_4_ ## bits, c->idct[1] = idct_8_ ## bits, c->idct[2] = idct_16_ ## bits, c->idct[3] = idct_32_ ## bits; \
    c->transform_4x4_luma = dst_4_ ## bits;                         \
    c->add_residual[0] = add_4_ ## bits, c->add_residual[1] = add_8_ ## bits; \
    c->add_residual[2] = add_16_ ## bits, c->add_residual[3] = add_32_ ## bits; \
    for (int i = 0; i < 5; i++) c->sao_band_filter[i] = band_ ## bits, c->sao_edge_filter[i] = edge_ ## bits; \
    /* FFmpeg calls the ones with _c in their name where some samples have to stay. */ \
    c->hevc_v_loop_filter_luma = deblock_v_ ## bits, c->hevc_h_loop_filter_luma = deblock_h_ ## bits;

/* The decoder compares the motion of two blocks with this, 11 bytes in most cases. The C library goes byte by byte. */
int memcmp(const void *a, const void *b, size_t n) {
    const uint8_t *p = a, *q = b;
    for (; n >= 8 && AV_RN64(p) == AV_RN64(q); n -= 8) p += 8, q += 8;
    for (; n && *p == *q; n--) p++, q++;
    return n ? *p - *q : 0;
}

/* FFmpeg calls this once it has filled the table with its C functions, whenever a stream sets its depth. The linker takes
 * it from here instead of from FFmpeg's archive. */
void ff_hevc_dsp_init_wasm(HEVCDSPContext *c, const int bits) {
    if (bits == 8 || bits == 10) plain_functions[bits > 8] = *c;
    if (bits == 8) {
        DEPTH(8)
    } else if (bits == 10) {
        DEPTH(10)
    }
}
