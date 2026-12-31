/* SPDX-License-Identifier: LGPL-2.1-or-later */
#include <string.h>
#include <wasm_simd128.h>
#include "libavcodec/hevc/hevcdec.h"

/* Repeated rows in HEVC's prediction grids are normally 1 to 16 bytes. */
static av_always_inline void set_prediction_row(void *dst, int value, size_t width) {
    switch (width) {
    case 1: *(uint8_t *)dst = value; break;
    case 2: memset(dst, value, 2); break;
    case 4: memset(dst, value, 4); break;
    case 8: memset(dst, value, 8); break;
    case 16: memset(dst, value, 16); break;
    default: memset(dst, value, width);
    }
}

/* Four 12-byte motion fields fit in three vectors. Leave narrow and
 * uneven partitions to the original loop. */
static av_always_inline int set_prediction_motion(MvField *dst, int stride, int width, int height, const MvField *mv) {
    _Static_assert(sizeof(MvField) == 12, "motion field size");
    if (width < 4 || (width & 3)) return 0;
    v128_t v = wasm_i32x4_const_splat(0);
    memcpy(&v, mv, sizeof(*mv));
    const v128_t a = wasm_i32x4_shuffle(v, v, 0, 1, 2, 0);
    const v128_t b = wasm_i32x4_shuffle(v, v, 1, 2, 0, 1);
    const v128_t c = wasm_i32x4_shuffle(v, v, 2, 0, 1, 2);
    for (int y = 0; y < height; y++)
        for (int x = 0; x < width; x += 4) {
            uint8_t *p = (uint8_t *)(dst + y * stride + x);
            wasm_v128_store(p, a);
            wasm_v128_store(p + 16, b);
            wasm_v128_store(p + 32, c);
        }
    return 1;
}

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

/* A single reference is a copy only with unit weight and zero
 * offset in all three components. */
static av_always_inline int neutral_list(const SliceHeader *sh, const MvField *mv, int list) {
    const int i = mv->ref_idx[list];
    const int d = sh->luma_log2_weight_denom, c = sh->chroma_log2_weight_denom;
    if ((unsigned)d > 7 || (unsigned)c > 7) return 0;
    if (!list)
        return sh->luma_weight_l0[i] == (1 << d) && !sh->luma_offset_l0[i] &&
               sh->chroma_weight_l0[i][0] == (1 << c) && !sh->chroma_offset_l0[i][0] &&
               sh->chroma_weight_l0[i][1] == (1 << c) && !sh->chroma_offset_l0[i][1];
    return sh->luma_weight_l1[i] == (1 << d) && !sh->luma_offset_l1[i] &&
           sh->chroma_weight_l1[i][0] == (1 << c) && !sh->chroma_offset_l1[i][0] &&
           sh->chroma_weight_l1[i][1] == (1 << c) && !sh->chroma_offset_l1[i][1];
}

typedef struct PlaneTriplet {
    const uint8_t *p[3];
} PlaneTriplet;

/* Only use the worker's tight 4:2:0 layout. The last visible sample
 * of all three planes must fit in the same reference. */
static av_always_inline int packed_picture(const AVFrame *f, const HEVCSPS *sps) {
    const int stride = sps->width << sps->pixel_shift;
    const uint64_t luma = (uint64_t)stride * sps->height;
    return f && f->buf[0] && !f->buf[1] && f->data[0] && f->data[0] == f->buf[0]->data &&
           f->width == sps->width && f->height == sps->height &&
           f->format == (sps->pixel_shift ? AV_PIX_FMT_YUV420P10LE : AV_PIX_FMT_YUV420P) &&
           f->linesize[0] == stride && f->linesize[1] == stride / 2 && f->linesize[2] == stride / 2 &&
           luma + luma / 2 <= f->buf[0]->size &&
           f->data[1] == f->data[0] + luma && f->data[2] == f->data[1] + luma / 4;
}

/* An integer luma displacement can still be fractional in chroma.
 * Require whole samples on both axes and no edge extension. */
static av_always_inline int reference_at(const AVFrame *f, const AVFrame *out, const Mv *motion,
                                         int x, int y, int n, const HEVCSPS *sps, PlaneTriplet *at) {
    if ((motion->x | motion->y) & 7) return 0;
    x += motion->x >> 2;
    y += motion->y >> 2;
    if (x < 0 || y < 0 || x > sps->width - n || y > sps->height - n ||
        !packed_picture(f, sps) || f->buf[0]->buffer == out->buf[0]->buffer) return 0;
    const uint64_t a = (uintptr_t)f->data[0], b = (uintptr_t)out->data[0];
    if (a < b + out->buf[0]->size && b < a + f->buf[0]->size) return 0;
    const ptrdiff_t uv = (y / 2) * f->linesize[1] + ((x / 2) << sps->pixel_shift);
    at->p[0] = f->data[0] + y * f->linesize[0] + (x << sps->pixel_shift);
    at->p[1] = f->data[1] + uv;
    at->p[2] = f->data[2] + uv;
    return 1;
}

/* All widths are whole vectors. For a damaged ten-bit reference, let
 * the normal calls overwrite all three results before use. */
static av_always_inline int triplet_plane(uint8_t *dst, const uint8_t *a, const uint8_t *b,
                                          ptrdiff_t stride, int bytes, int rows, int bits) {
    v128_t seen = wasm_i32x4_const_splat(0);
    for (int y = 0; y < rows; y++) {
        _Pragma("clang loop unroll(full)")
        for (int x = 0; x < bytes; x += 16) {
            const ptrdiff_t at = y * stride + x;
            v128_t p = wasm_v128_load(a + at);
            if (bits == 10) seen = wasm_v128_or(seen, p);
            if (b) {
                const v128_t q = wasm_v128_load(b + at);
                if (bits == 10) seen = wasm_v128_or(seen, q);
                p = bits == 8 ? wasm_u8x16_avgr(p, q) : wasm_u16x8_avgr(p, q);
            }
            wasm_v128_store(dst + at, p);
        }
    }
    return !wasm_v128_any_true(wasm_v128_and(seen, wasm_i16x8_splat(-1024)));
}

static av_always_inline int triplet_draw(const AVFrame *out, const PlaneTriplet *a, const PlaneTriplet *b,
                                         uint8_t *y, uint8_t *u, uint8_t *v, int n, int bits) {
    const int bytes = n << (bits == 10);
    return triplet_plane(y, a->p[0], b ? b->p[0] : NULL, out->linesize[0], bytes, n, bits) &&
           triplet_plane(u, a->p[1], b ? b->p[1] : NULL, out->linesize[1], bytes / 2, n / 2, bits) &&
           triplet_plane(v, a->p[2], b ? b->p[2] : NULL, out->linesize[2], bytes / 2, n / 2, bits);
}

static av_noinline int whole_prediction(const HEVCContext *s, const HEVCPPS *pps, const HEVCSPS *sps, const MvField *mv,
                                         const HEVCFrame *r0, const HEVCFrame *r1, int x, int y, int n,
                                         uint8_t *luma, uint8_t *cb, uint8_t *cr) {
    const AVFrame *out = s->cur_frame->f;
    const int bits = sps->bit_depth;
    if ((n != 32 && n != 64) || (bits != 8 && bits != 10) || sps->pixel_shift != (bits == 10) ||
        (unsigned)sps->width > 65535 || (unsigned)sps->height > 65535 || sps->bit_depth_chroma != bits ||
        sps->chroma_format_idc != 1 || sps->hshift[1] != 1 || sps->vshift[1] != 1 ||
        sps->hshift[2] != 1 || sps->vshift[2] != 1 || ((x | y | sps->width | sps->height) & 1) ||
        x < 0 || y < 0 || x > sps->width - n || y > sps->height - n || !packed_picture(out, sps) ||
        (!r0 && !r1) || mv->pred_flag != ((r0 ? PF_L0 : 0) | (r1 ? PF_L1 : 0))) return 0;
    if (s->sh.slice_type != HEVC_SLICE_B && (s->sh.slice_type != HEVC_SLICE_P || r1)) return 0;
    for (int k = 0; k < 2; k++) {
        if (!(mv->pred_flag & (k ? PF_L1 : PF_L0))) continue;
        const unsigned index = mv->ref_idx[k];
        if (index >= 16 || index >= s->sh.nb_refs[k] || (int)index >= s->cur_frame->refPicList[k].nb_refs) return 0;
    }
    const int weighted = (s->sh.slice_type == HEVC_SLICE_P && pps->weighted_pred_flag) ||
                         (s->sh.slice_type == HEVC_SLICE_B && pps->weighted_bipred_flag);
    PlaneTriplet a, b;
    if (r0 && !reference_at(r0->f, out, &mv->mv[0], x, y, n, sps, &a)) return 0;
    if (r1 && !reference_at(r1->f, out, &mv->mv[1], x, y, n, sps, &b)) return 0;
    if (r0 && r1) {
        if (weighted && (!plain_pair(&s->sh, mv, -1, 1, 0, 0, 0, 0) ||
                         !plain_pair(&s->sh, mv, 0, 1, 0, 0, 0, 0) ||
                         !plain_pair(&s->sh, mv, 1, 1, 0, 0, 0, 0))) return 0;
    } else if (weighted && !neutral_list(&s->sh, mv, !r0)) {
        return 0;
    }
    const PlaneTriplet *first = r0 ? &a : &b;
#define BLOCK(N, BITS) if (n == N && bits == BITS) { \
    if (r0 && r1) return triplet_draw(out, &a, &b, luma, cb, cr, N, BITS); \
    return triplet_draw(out, first, NULL, luma, cb, cr, N, BITS); \
}
    BLOCK(64, 10)
    BLOCK(32, 10)
    BLOCK(64, 8)
    BLOCK(32, 8)
#undef BLOCK
    return 0;
}
