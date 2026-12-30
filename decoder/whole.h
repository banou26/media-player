/* SPDX-License-Identifier: LGPL-2.1-or-later */
#include <wasm_simd128.h>
#include "libavcodec/h264dec.h"

typedef struct AvcBlock {
    const uint8_t *y, *cb, *cr;
} AvcBlock;

/* A motion vector counts quarter luma samples. On a 4:2:0 grid
 * one whole chroma sample therefore takes eight units. */
static av_always_inline int block_at(const H264Context *h, const H264SliceContext *sl, int list, AvcBlock *b) {
    const int mx = sl->mv_cache[list][scan8[0]][0], my = sl->mv_cache[list][scan8[0]][1];
    if ((mx | my) & 7) return 0;
    const int x = sl->mb_x * 8 + (mx >> 3), y = sl->mb_y * 8 + (my >> 3);
    if ((unsigned)x > (h->mb_width - 1) * 8u || (unsigned)y > (h->mb_height - 1) * 8u) return 0;
    const int index = sl->ref_cache[list][scan8[0]];
    if ((unsigned)index >= 16) return 0;
    const H264Ref *r = &sl->ref_list[list][index];
    /* Delayed output can set an extra bit on a complete reference. */
    if ((r->reference & PICT_FRAME) != PICT_FRAME || !r->parent || !r->parent->f || !r->parent->f->buf[0] ||
        r->parent->f->buf[0]->buffer == h->cur_pic.f->buf[0]->buffer) return 0;
    if (r->linesize[0] != sl->mb_linesize || r->linesize[1] != sl->mb_uvlinesize || r->linesize[2] != sl->mb_uvlinesize)
        return 0;
    const ptrdiff_t uv = y * sl->mb_uvlinesize + x;
    b->y = r->data[0] + 2 * (y * sl->mb_linesize + x);
    b->cb = r->data[1] + uv;
    b->cr = r->data[2] + uv;
    return 1;
}

static av_always_inline void whole_plane(uint8_t *d, const uint8_t *a, const uint8_t *b, ptrdiff_t stride, int w) {
    _Pragma("clang loop unroll(full)")
    for (int y = 0; y < w; y++) {
        const ptrdiff_t off = y * stride;
        v128_t p = w == 16 ? wasm_v128_load(a + off) : wasm_v128_load64_zero(a + off);
        if (b) p = wasm_u8x16_avgr(p, w == 16 ? wasm_v128_load(b + off) : wasm_v128_load64_zero(b + off));
        if (w == 16) wasm_v128_store(d + off, p);
        else wasm_v128_store64_lane(d + off, p, 0);
    }
}

/* The implicit weights sum to 64. Put the smaller one on a - b.
 * Its range [-64, 32] fits a signed Q15 multiplier after division by
 * 64. The difference is at most 255, so the rounding cannot saturate. */
static av_always_inline void blend_plane(uint8_t *d, const uint8_t *a, const uint8_t *b, ptrdiff_t stride, int w, v128_t k) {
    for (int y = 0; y < w; y++) {
        _Pragma("clang loop unroll(full)")
        for (int x = 0; x < w; x += 8) {
            const ptrdiff_t at = y * stride + x;
            const v128_t p = wasm_u16x8_load8x8(a + at), q = wasm_u16x8_load8x8(b + at);
            const v128_t v = wasm_i16x8_add(q, wasm_i16x8_q15mulr_sat(wasm_i16x8_sub(p, q), k));
            wasm_v128_store64_lane(d + at, wasm_u8x16_narrow_i16x8(v, v), 0);
        }
    }
}

static av_noinline int whole_mb(const H264Context *h, const H264SliceContext *sl, int list0, int list1,
                                uint8_t *y, uint8_t *cb, uint8_t *cr) {
    AvcBlock a, b;
    if (!(list0 || list1) || sl->pwt.use_weight == 1 || MB_FIELD(sl) || h->ps.sps->chroma_format_idc != 1 ||
        h->mb_width < 1 || h->mb_height < 1 || !block_at(h, sl, !list0, &a)) return 0;
    if (list0 && list1) {
        if (!block_at(h, sl, 1, &b)) return 0;
        if (sl->pwt.use_weight == 2) {
            const int l = sl->ref_cache[0][scan8[0]], r = sl->ref_cache[1][scan8[0]];
            const int w = sl->pwt.implicit_weight[l][r][sl->mb_y & 1];
            if (w < -64 || w > 128) return 0;
            if (w != 32) {
                const AvcBlock *p = w < 32 ? &a : &b, *q = w < 32 ? &b : &a;
                const v128_t k = wasm_i16x8_splat((w < 32 ? w : 64 - w) * 512);
                blend_plane(y, p->y, q->y, sl->mb_linesize, 16, k);
                blend_plane(cb, p->cb, q->cb, sl->mb_uvlinesize, 8, k);
                blend_plane(cr, p->cr, q->cr, sl->mb_uvlinesize, 8, k);
                return 1;
            }
        }
        whole_plane(y, a.y, b.y, sl->mb_linesize, 16);
        whole_plane(cb, a.cb, b.cb, sl->mb_uvlinesize, 8);
        whole_plane(cr, a.cr, b.cr, sl->mb_uvlinesize, 8);
    } else {
        whole_plane(y, a.y, NULL, sl->mb_linesize, 16);
        whole_plane(cb, a.cb, NULL, sl->mb_uvlinesize, 8);
        whole_plane(cr, a.cr, NULL, sl->mb_uvlinesize, 8);
    }
    return 1;
}
