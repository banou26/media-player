/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Copyright (C) 2012 - 2013 Guillaume Martres
 * Copyright (C) 2012 - 2013 Gildas Cocherel
 *
 * The coefficients of a transform block, which take most of the time of a stream with a high bitrate. Derived from FFmpeg's
 * hevc/cabac.c, whose copyright holders these are. For any bits, damaged ones too, the result is the one of FFmpeg's function.
 *
 * This file contains all of FFmpeg's hevc/cabac.c, so the linker leaves that one in the archive. Only the function for
 * the coefficients is another. It keeps the state of the arithmetic decoder in local variables, with more bits read ahead,
 * and takes bins without a context many at a time. FFmpeg's own function stays for lossless blocks and for the range
 * extensions. */
#include "libavcodec/hevc/hevcdec.h"
#define ff_hevc_hls_residual_coding plain_residual_coding
static av_noinline void plain_residual_coding(HEVCLocalContext *lc, const HEVCPPS *pps, int x0, int y0, int log2_size, enum ScanType scan, int c_idx);
#include "libavcodec/hevc/cabac.c"
#undef ff_hevc_hls_residual_coding

#include <wasm_simd128.h>

#define INLINE static inline __attribute__((always_inline))

/* The state of the arithmetic decoder: FFmpeg's, moved up so that a range fills its 32 bits. `low` is less than it. Below
 * the 9 bits of a range `low` has 1 to 16 bits that were read ahead, then a 1 that marks their end. */
#define RANGE 23
#define SPARE (RANGE - CABAC_BITS - 1)
typedef struct Bins {
    uint32_t low, range;
    const uint8_t *at, *end;
} Bins;

/* For each state of a context, from the lowest bit on: the next state after the likely bin and after the unlikely one, a
 * byte each, then from bit RANGE on the range of the unlikely bin for the four quarters of the range. */
static uint64_t steps[128];
/* Where a coefficient of a group lies, for each scan and size of the block. */
static uint8_t places[3][4][16];

static __attribute__((constructor)) void fill_steps(void) {
    for (int i = 0; i < 128; i++) {
        steps[i] = ff_h264_mlps_state[128 + i] | ff_h264_mlps_state[127 - i] << 8;
        for (int n = 0; n < 4; n++) steps[i] |= (uint64_t)ff_h264_lps_range[128 * n + i] << (RANGE + 8 * n);
    }
    const uint8_t *x[] = { ff_hevc_diag_scan4x4_x, horiz_scan4x4_x, horiz_scan4x4_y }, *y[] = { ff_hevc_diag_scan4x4_y, horiz_scan4x4_y, horiz_scan4x4_x };
    for (int scan = 0; scan < 3; scan++) for (int size = 0; size < 4; size++) for (int n = 0; n < 16; n++)
        places[scan][size][n] = x[scan][n] + (y[scan][n] << (size + 2));
}

/* Takes a bin from a context. Always inlined, so that the state of the decoder stays in variables. */
INLINE int bin(Bins *b, uint8_t *state) {
    const int before = *state;
    const uint64_t step = steps[before];
    const uint32_t unlikely = step >> (b->range >> (RANGE + 3) & 24) & 0xffu << RANGE, likely = b->range - unlikely;
    const int32_t other = ((int64_t)likely - b->low) >> 63; /* all ones for the unlikely bin */
    const uint32_t range = b->low < likely ? likely : unlikely;
    const int shift = __builtin_clz(range);
    b->low = (b->low - (likely & other)) << shift;
    b->range = range << shift;
    *state = (uint32_t)step >> (other & 8);
    if (__builtin_expect(!(b->low & (CABAC_MASK << SPARE)), 0)) {
        b->low += ((AV_RB16(b->at) << 1) - (uint32_t)CABAC_MASK) << (__builtin_ctz(b->low) - CABAC_BITS);
        if (b->at < b->end) b->at += 2;
    }
    return (before ^ other) & 1;
}

/* FFmpeg reads two bytes at a time, and those at the end again and again. */
static av_noinline uint32_t last_bytes(const uint8_t *at, const uint8_t *end) {
    return (uint32_t)AV_RB16(at) << 16 | AV_RB16(at < end ? at + 2 : at);
}

/* The next 32 bins without a context are the digits of a quotient. `value` is `low` with the 32 bits that follow. */
INLINE uint32_t look(const Bins *b, uint64_t *value) {
    const uint32_t next = __builtin_expect(b->at + 4 <= b->end, 1) ? AV_RB32(b->at) : last_bytes(b->at, b->end);
    *value = ((uint64_t)(b->low & (b->low - 1)) << 32) + ((uint64_t)next << (__builtin_ctz(b->low) + 1));
    return (*value >> RANGE) / (b->range >> RANGE);
}

/* Removes the first `n` of them. */
INLINE void take(Bins *b, uint64_t value, uint32_t bins, int n) {
    const int marker = __builtin_ctz(b->low) - SPARE + n, now = (marker & (CABAC_BITS - 1)) + SPARE;
    const uint8_t *const at = b->at + (marker / CABAC_BITS) * (CABAC_BITS / 8);
    value = (value - (((uint64_t)bins >> (32 - n)) * (b->range >> RANGE) << (32 + RANGE - n))) << n;
    b->low = ((uint32_t)(value >> 32) & -(2u << now)) | 1u << now;
    if (__builtin_expect(at <= b->end, 1)) b->at = at;
    else if (b->at < b->end) b->at = b->end + ((at - b->end) & 1);
}

/* A level so long that 32 bins do not hold it. None in a valid stream is. */
static av_noinline int long_level(Bins *b, int rice) {
    int prefix = 0;
    uint64_t value;
    uint32_t bins;
    while (prefix < CABAC_MAX_BIN) {
        bins = look(b, &value);
        take(b, value, bins, 1);
        if (!(bins >> 31)) break;
        prefix++;
    }
    const int length = prefix - 3 + rice;
    if (prefix == CABAC_MAX_BIN || length > 16 + 6) return 0;
    bins = look(b, &value);
    take(b, value, bins, length);
    return (((1 << (prefix - 3)) + 3 - 1) << rice) + (int)((uint64_t)bins >> (32 - length));
}

/* The loops over bins are functions of their own: only in a small one does an engine keep all values in registers. */

/* The first part of the position of the last coefficient. */
static av_noinline int last_prefix(Bins *bins, uint8_t *states, int step, int most) {
    Bins b = *bins;
    int n = 0;
    while (n < most && bin(&b, states + (n >> step))) n++;
    *bins = b;
    return n;
}

/* A bit for each coefficient from `n` down to 0 that is not zero, below those already in `found`. If `any` is set, at least
 * one is. Keep a repeated context local until its last flag. Above 4 by 4
 * with both neighbours coded, flags 15 to 1 use context 2. With neither
 * coded in a diagonal scan, flags 15 to 6 use context 0 and 5 to 1 use 1.
 * The final flag can use a different context or be inferred. */
static av_noinline uint32_t significant(Bins *bins, uint32_t found, int n, uint8_t *states, const uint8_t *context,
                                        uint8_t *first, int any, int repeated) {
    Bins b = *bins;
    if (repeated) {
        if (repeated == 1 && n >= 6) {
            uint8_t s = states[0];
            do found = 2 * found + bin(&b, &s); while (--n >= 6);
            states[0] = s;
        }
        uint8_t s = states[repeated];
        for (; n > 0; n--) found = 2 * found + bin(&b, &s);
        states[repeated] = s;
    } else {
        for (; n > 0; n--) found = 2 * found + bin(&b, states + context[n]);
    }
    found = 2 * found + (any && !found ? 1 : bin(&b, first));
    *bins = b;
    return found;
}

/* A bit for each of the first `count` levels that is above 1, and bit 16 when the first of those is above 2. */
static av_noinline uint32_t above(Bins *bins, uint8_t *above1, uint8_t *above2, int count) {
    Bins b = *bins;
    int m = 0;
    while (m < count && !bin(&b, above1 + FFMIN(m + 1, 3))) m++;
    uint32_t levels = 0;
    if (m < count) {
        levels = 1u << m;
        while (++m < count) levels |= bin(&b, above1) << m;
        levels |= bin(&b, above2) << 16;
    }
    *bins = b;
    return levels;
}

/* The signs, that of the last level in the lowest bit, and what the levels named in `longer` have on top. None of this has
 * contexts. A hidden sign is the parity of the sum of all levels. */
static av_noinline uint32_t signs_and_rest(Bins *bins, int32_t *level, uint32_t longer, int first, int count, int hidden, int sum) {
    Bins b = *bins;
    uint64_t value;
    int used = count - hidden, rice = 0;
    uint32_t next = look(&b, &value), left = next << used;
    const uint32_t signs = (uint64_t)next >> (32 - used) << hidden;
    while (longer) {
        const int k = __builtin_ctz(longer);
        longer &= longer - 1;
        int prefix, length, rest;
        for (int again = 0; ; again++) {
            prefix = left == 0xffffffff ? 32 : __builtin_clz(~left);
            length = prefix > 3 ? prefix - 3 + rice : rice;
            if (used + prefix + 1 + length <= 32) {
                rest = (left << prefix << 1 >> 1 >> (31 - length)) + ((prefix > 3 ? (1 << (prefix - 3)) + 2 : prefix) << rice);
                left = left << prefix << 1 << length;
                used += prefix + 1 + length;
                break;
            }
            take(&b, value, next, used);
            used = 0;
            if (again) {
                *bins = b;
                rest = long_level(bins, rice);
                b = *bins;
            }
            next = left = look(&b, &value);
            if (again) break;
        }
        const int v = rest + (k >= 8 ? 1 : k == first ? 3 : 2);
        level[k] = v;
        sum += v - 1;
        if (v > 3 << rice) rice = FFMIN(rice + 1, 4);
    }
    take(&b, value, next, used);
    *bins = b;
    return signs | (hidden & sum);
}

/* Writes the levels of a group, from the one in the lowest bit of `found` on. */
static av_noinline void place_levels(int16_t *group, const uint8_t *place, uint32_t found, const int32_t *level, uint32_t signs, int64_t scale, int shift) {
    const int64_t round = 1ll << (shift - 1);
    for (; found; found &= found - 1, signs >>= 1, level--) {
        const int sign = -(signs & 1);
        group[place[__builtin_ctz(found)]] = av_clip64((((*level ^ sign) - sign) * scale + round) >> shift, -32768, 32767);
    }
}

/* The same with a weight for each place in the block. */
static av_noinline void place_weighted(int16_t *group, const uint8_t *place, uint32_t found, const int32_t *level, uint32_t signs, int64_t scale, int shift,
                                       const ScalingList *lists, int log2_size, int matrix, int x0, int y0) {
    for (; found; found &= found - 1, signs >>= 1, level--) {
        const int at = place[__builtin_ctz(found)], x = x0 + (at & ((1 << log2_size) - 1)), y = y0 + (at >> log2_size), half = FFMAX(log2_size - 3, 0);
        const int weight = log2_size > 3 && !(x | y) ? lists->sl_dc[log2_size - 4][matrix]
            : lists->sl[log2_size - 2][matrix][log2_size == 2 ? 4 * y + x : 8 * (y >> half) + (x >> half)];
        place_levels(group, place, found & -found, level, signs, scale * weight, shift);
    }
}

void ff_hevc_hls_residual_coding(HEVCLocalContext *lc, const HEVCPPS *pps, int x0, int y0, int log2_size, enum ScanType scan, int c_idx) {
    const HEVCContext *const s = lc->parent;
    const HEVCSPS *const sps = pps->sps;
    if (lc->cu.cu_transquant_bypass_flag || sps->range_extension || sps->chroma_format_idc != 1) {
        plain_residual_coding(lc, pps, x0, y0, log2_size, scan, c_idx);
        return;
    }

    const int chroma = c_idx > 0, size = 1 << log2_size;
    uint8_t *const states = lc->cabac_state;
    int16_t *const coeffs = (int16_t *)(chroma ? lc->edge_emu_buffer2 : lc->edge_emu_buffer);
    Bins b = { (uint32_t)lc->cc.low << SPARE, (uint32_t)lc->cc.range << RANGE, lc->cc.bytestream, lc->cc.bytestream_end };

    const int skip = pps->transform_skip_enabled_flag && log2_size <= pps->log2_max_transform_skip_block_size &&
                     bin(&b, states + TRANSFORM_SKIP_FLAG_OFFSET + chroma);

    int qp = lc->qp_y;
    if (chroma) {
        static const uint8_t table[] = { 29, 30, 31, 32, 33, 33, 34, 34, 35, 35, 36, 36, 37, 37 };
        qp += c_idx == 1 ? pps->cb_qp_offset + s->sh.slice_cb_qp_offset + lc->tu.cu_qp_offset_cb
                         : pps->cr_qp_offset + s->sh.slice_cr_qp_offset + lc->tu.cu_qp_offset_cr;
        qp = av_clip(qp, -sps->qp_bd_offset, 57);
        qp = qp < 30 ? qp : qp > 43 ? qp - 6 : table[qp - 30];
    }
    qp += sps->qp_bd_offset;
    static const uint8_t level_scale[] = { 40, 45, 51, 57, 64, 72 };
    const int shift = sps->bit_depth + log2_size - 5, matrix = 3 * (lc->cu.pred_mode != MODE_INTRA) + c_idx;
    const int64_t scale = level_scale[qp % 6] << (qp / 6);
    const ScalingList *const lists = !sps->scaling_list_enabled || (skip && log2_size > 2) ? NULL :
        pps->scaling_list_data_present_flag ? &pps->scaling_list : &sps->scaling_list;

    /* The last coefficient. */
    int last_x = 0, last_y = 0;
    {
        const int most = 2 * log2_size - 1, step = chroma ? log2_size - 2 : (log2_size + 1) >> 2;
        uint64_t value;
        uint8_t *const x = states + LAST_SIGNIFICANT_COEFF_X_PREFIX_OFFSET + (chroma ? 15 : 3 * (log2_size - 2) + ((log2_size - 1) >> 2));
        uint8_t *const y = x + LAST_SIGNIFICANT_COEFF_Y_PREFIX_OFFSET - LAST_SIGNIFICANT_COEFF_X_PREFIX_OFFSET;
        last_x = last_prefix(&b, x, step, most);
        last_y = last_prefix(&b, y, step, most);
        if (last_x > 3 || last_y > 3) {
            const int m = last_x > 3 ? (last_x >> 1) - 1 : 0, n = last_y > 3 ? (last_y >> 1) - 1 : 0;
            const uint32_t bins = look(&b, &value);
            if (m) last_x = ((2 + (last_x & 1)) << m) + (bins >> (32 - m));
            if (n) last_y = ((2 + (last_y & 1)) << n) + (bins << m >> (32 - n));
            take(&b, value, bins, m + n);
        }
        if (scan == SCAN_VERT) FFSWAP(int, last_x, last_y);
    }
    const uint8_t *group_x, *group_y;
    int last; /* its position in the scan of the whole block */
    if (scan == SCAN_DIAG) {
        const int x = last_x >> 2, y = last_y >> 2;
        last = diag_scan4x4_inv[last_y & 3][last_x & 3];
        if (log2_size == 2) group_x = scan_1x1, group_y = scan_1x1;
        else if (log2_size == 3) last += diag_scan2x2_inv[y][x] << 4, group_x = diag_scan2x2_x, group_y = diag_scan2x2_y;
        else if (log2_size == 4) last += diag_scan4x4_inv[y][x] << 4, group_x = ff_hevc_diag_scan4x4_x, group_y = ff_hevc_diag_scan4x4_y;
        else last += diag_scan8x8_inv[y][x] << 4, group_x = ff_hevc_diag_scan8x8_x, group_y = ff_hevc_diag_scan8x8_y;
    } else if (scan == SCAN_HORIZ) {
        last = horiz_scan8x8_inv[last_y][last_x], group_x = horiz_scan2x2_x, group_y = horiz_scan2x2_y;
    } else {
        last = horiz_scan8x8_inv[last_x][last_y], group_x = horiz_scan2x2_y, group_y = horiz_scan2x2_x;
    }

    const int most = FFMAX(last_x, last_y), only_dc = !most && !skip && (log2_size > 2 || chroma || lc->cu.pred_mode != MODE_INTRA);
    if (!only_dc) for (int i = 0; i < size * size; i += 8) wasm_v128_store(coeffs + i, wasm_i64x2_const_splat(0));

    const uint8_t *const place = places[scan][log2_size - 2];
    const int last_group = last >> 4;
    uint64_t coded = 0;   /* a bit for each group with coefficients, 8 in a row */
    int raised = 0;       /* whether the group before had a level above 1 */

    for (int i = last_group; i >= 0; i--) {
        const int gx = group_x[i], gy = group_y[i], g = 8 * gy + gx;
        const int near = (int)((coded & 0xfefefefefefefefe) >> g >> 1 & 1) | (int)(coded >> g >> 8 & 1) << 1;
        const int middle = i < last_group && i > 0;
        if (middle && !bin(&b, states + SIGNIFICANT_COEFF_GROUP_FLAG_OFFSET + 2 * chroma + !!near)) continue;
        coded |= 1ull << g;

        /* Which coefficients are not zero, from the last one on. */
        uint32_t found = i == last_group;
        const int n = found ? (last & 15) - 1 : 15;
        if (n >= 0) {
            static const uint8_t contexts[3][4 * 16] = {
                { 0, 2, 1, 6, 3, 4, 7, 6, 4, 5, 7, 8, 5, 8, 8, 8, /* blocks of 4 by 4 */
                  1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, /* others, by which neighbour groups have any */
                  2, 1, 2, 0, 1, 2, 0, 0, 1, 2, 0, 0, 1, 0, 0, 0,
                  2, 2, 1, 2, 1, 0, 2, 1, 0, 0, 1, 0, 0, 0, 0, 0 },
                { 0, 1, 4, 5, 2, 3, 4, 5, 6, 6, 8, 8, 7, 7, 8, 8,
                  1, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
                  2, 2, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0,
                  2, 1, 0, 0, 2, 1, 0, 0, 2, 1, 0, 0, 2, 1, 0, 0 },
                { 0, 2, 6, 7, 1, 3, 6, 7, 4, 4, 8, 8, 5, 5, 8, 8,
                  1, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
                  2, 1, 0, 0, 2, 1, 0, 0, 2, 1, 0, 0, 2, 1, 0, 0,
                  2, 2, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0 },
            };
            static const uint8_t all_two[16] = { 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2 };
            const uint8_t *context = near == 3 ? all_two : contexts[scan] + 16 * (near + 1);
            int first = chroma ? 27 : 0;
            if (log2_size == 2) context = contexts[scan];
            else if (chroma) first += log2_size == 3 ? 9 : 12;
            else first += (i > 0 ? 3 : 0) + (log2_size > 3 ? 21 : scan == SCAN_DIAG ? 9 : 15);
            uint8_t *const flags = states + SIGNIFICANT_COEFF_FLAG_OFFSET;
            const int repeated = log2_size == 2 ? 0 :
                                 !near && scan == SCAN_DIAG ? 1 : near == 3 ? 2 : 0;
            found = significant(&b, found, n, flags + first, context,
                                flags + (i ? first + 2 : chroma ? 27 : 0), middle, repeated);
        }
        if (!found) continue;
        const int count = __builtin_popcount(found), hidden = pps->sign_data_hiding_flag && (found & -found) << 4 <= found;

        /* Up to 8 levels have a flag for more than 1, and the first of those has one for more than 2. */
        const int set = (i && !chroma ? 2 : 0) + (i < last_group && raised);
        const uint32_t more = above(&b, states + COEFF_ABS_LEVEL_GREATER1_FLAG_OFFSET + 16 * chroma + 4 * set,
                                    states + COEFF_ABS_LEVEL_GREATER2_FLAG_OFFSET + 4 * chroma + set, FFMIN(count, 8));
        const int first = more ? __builtin_ctz(more) : 16;
        uint32_t longer = ((0xffffu << count ^ 0xffff) & 0xff00) | (more & 0xff);
        int32_t level[16];
        for (int j = 0; j < 16; j += 4) wasm_v128_store(level + j, wasm_i32x4_const_splat(1));
        raised = more != 0;
        if (raised && !(more >> 16)) level[first] = 2, longer &= longer - 1;

        uint32_t signs = signs_and_rest(&b, level, longer, first, count, hidden, count + (first < 16 && level[first] == 2));
        int16_t *const group = coeffs + (gy << (log2_size + 2)) + 4 * gx;
        if (lists) place_weighted(group, place, found, level + count - 1, signs, scale, shift, lists, log2_size, matrix, 4 * gx, 4 * gy);
        else place_levels(group, place, found, level + count - 1, signs, 16 * scale, shift);
    }
    lc->cc.low = b.low >> SPARE;
    lc->cc.range = b.range >> RANGE;
    lc->cc.bytestream = b.at;

    if (skip) s->hevcdsp.dequant(coeffs, log2_size);
    else if (only_dc) s->hevcdsp.idct_dc[log2_size - 2](coeffs);
    else if (log2_size == 2 && !chroma && lc->cu.pred_mode == MODE_INTRA) s->hevcdsp.transform_4x4_luma(coeffs);
    else {
        const int sum = last_x + last_y + 4;
        s->hevcdsp.idct[log2_size - 2](coeffs, most < 4 ? 4 : most < 8 ? 8 : most < 12 ? FFMIN(24, sum) : sum);
    }
    const ptrdiff_t stride = s->cur_frame->f->linesize[c_idx];
    s->hevcdsp.add_residual[log2_size - 2](s->cur_frame->f->data[c_idx] + (y0 >> chroma) * stride + ((x0 >> chroma) << sps->pixel_shift), coeffs, stride);
}
