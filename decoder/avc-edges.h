/* SPDX-License-Identifier: LGPL-2.1-or-later */
#include "libavcodec/h264dec.h"

/* In a 16 by 16 prediction without coded luma, FFmpeg tests only
 * the left and top edges. For unsplit neighbours each needs one
 * motion comparison, and the same reference index in the same
 * slice maps to the same picture. */
static av_always_inline int skip_avc_filter(const H264Context *h, const H264SliceContext *sl, int type, int end_x) {
    if (!IS_16X16(type) || sl->mb_x <= 0 || sl->mb_x + 1 >= end_x || sl->mb_y <= 0 ||
        FRAME_MBAFF(h) || MB_FIELD(sl) || FIELD_PICTURE(h)) return 0;
    const int i = sl->mb_xy, left = i - 1, top = i - h->mb_stride;
    if ((h->cbp_table[i] & 15) || (unsigned)sl->slice_num >= 0xffff ||
        h->slice_table[left] != sl->slice_num || h->slice_table[top] != sl->slice_num) return 0;

    /* The next inter block must refill every filter cache we would
     * write here. Preserve the exact final row state for decoding. */
    const int next = h->cur_pic.mb_type[i + 1];
    if (!IS_INTER(next) || IS_INTRA(next) || IS_INTERLACED(next) ||
        h->cur_pic.qscale_table[i + 1] <= sl->qp_thresh ||
        h->slice_table[i] != sl->slice_num || h->slice_table[top + 1] != sl->slice_num ||
        !h->cur_pic.mb_type[top + 1]) return 0;

    const int l = h->cur_pic.mb_type[left], t = h->cur_pic.mb_type[top], any = type | l | t;
    if (!IS_16X16(l & t) || IS_INTERLACED(any) || IS_INTRA(any) || IS_8x8DCT(any) ||
        (((type ^ l) | (type ^ t)) & MB_TYPE_L0L1) || sl->list_count - 1u > 1) return 0;

    const uint8_t (*nnz)[48] = h->non_zero_count;
    if (AV_RN64(nnz[i]) | AV_RN64(nnz[i] + 8) | AV_RN32(nnz[top] + 12) |
        nnz[left][3] | nnz[left][7] | nnz[left][11] | nnz[left][15]) return 0;

    const int base = 4 * sl->mb_x + 4 * sl->mb_y * h->b_stride;
    for (unsigned list = 0; list < sl->list_count; list++) {
        if (!USES_LIST(type, list)) continue;
        const int8_t *refs = h->cur_pic.ref_index[list];
        const int ref = refs[i * 4];
        if ((unsigned)ref >= 16 || ref != refs[left * 4 + 1] || ref != refs[top * 4 + 2]) return 0;
        const int16_t (*mv)[2] = h->cur_pic.motion_val[list];
        const uint32_t v = AV_RN32(mv[base]);
        if (v != AV_RN32(mv[base - 1]) || v != AV_RN32(mv[base - h->b_stride])) return 0;
    }
    return 1;
}
