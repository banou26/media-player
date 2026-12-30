/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Copyright (C) 2012 - 2013 Guillaume Martres
 * Copyright (C) 2013 Seppo Tomperi
 * Copyright (C) 2013 Wassim Hamidouche
 *
 * Adapted from FFmpeg's hevc/filter.c. Specialize intra edges and
 * one inter prediction covering the entire transform block. */
#include "libavcodec/hevc/hevcdec.h"
#define ff_hevc_deblocking_boundary_strengths plain_boundaries
static av_noinline void plain_boundaries(HEVCLocalContext *, const HEVCLayerContext *, const HEVCPPS *, int, int, int);
#include "libavcodec/hevc/filter.c"
#undef ff_hevc_deblocking_boundary_strengths
#undef CTB
#undef TC_CALC

static av_always_inline int outer_strength(const HEVCContext *s, const MvField *curr, const MvField *other, int coded) {
    if (other->pred_flag == PF_INTRA) return 2;
    if (coded) return 1;
    if (mvf_equal(curr, other)) return 0;
    return boundary_strength(s, curr, other, s->cur_frame->refPicList);
}

void ff_hevc_deblocking_boundary_strengths(HEVCLocalContext *lc, const HEVCLayerContext *l, const HEVCPPS *pps,
                                           int x0, int y0, int log2_size) {
    if (lc->boundary_flags || log2_size < 2 || log2_size > 6)
        return plain_boundaries(lc, l, pps, x0, y0, log2_size);
    const HEVCSPS *sps = pps->sps;
    const int x = x0 >> 2, y = y0 >> 2, n = 1 << (log2_size - 2), w = l->bs_width;
    uint8_t *hor = l->horizontal_bs + y * w + x, *ver = l->vertical_bs + y * w + x;
    if (lc->cu.pred_mode == MODE_INTRA) {
        if (y0 && !(y0 & 7)) memset(hor, 2, n);
        if (x0 && !(x0 & 7)) for (int i = 0; i < n; i++) ver[i * w] = 2;
        return;
    }
    if (log2_size < 4 || lc->cu.part_mode != PART_2Nx2N ||
        sps->log2_min_pu_size != 2 || sps->log2_min_tb_size != 2)
        return plain_boundaries(lc, l, pps, x0, y0, log2_size);

    const HEVCContext *s = lc->parent;
    const int p = sps->min_pu_width, t = sps->min_tb_width;
    const MvField *mv = s->cur_frame->tab_mvf + y * p + x;
    if (mv->pred_flag == PF_INTRA) return plain_boundaries(lc, l, pps, x0, y0, log2_size);
    const uint8_t *cb = l->cbf_luma + y * t + x;
    if (y0) for (int i = 0; i < n; i++)
        hor[i] = outer_strength(s, mv, mv + i - p, cb[i] | cb[i - t]);
    if (x0) for (int i = 0; i < n; i++)
        ver[i * w] = outer_strength(s, mv, mv + i * p - 1, cb[i * t] | cb[i * t - 1]);

    /* hls_prediction_unit writes one MvField throughout the prediction.
     * Every internal pair has identical motion. Clear exactly the same
     * entries as the reference, including on a repeated slice. */
    for (int j = 2; j < n; j += 2) {
        uint8_t *row = hor + j * w;
        if (n == 4) AV_WN32(row, 0);
        else if (n == 8) AV_WN64(row, 0);
        else { AV_WN64(row, 0); AV_WN64(row + 8, 0); }
    }
    for (int j = 0; j < n; j++)
        for (int i = 2; i < n; i += 2) ver[j * w + i] = 0;
}
