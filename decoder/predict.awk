# SPDX-License-Identifier: LGPL-2.1-or-later
BEGIN {
    print "/* Modified by Cadence on 2026-12-30 to copy and average whole HEVC predictions. */"
    print "#line 1"
}
# The two reference blocks are together only here, after edge extension
# and before the first block is converted to an intermediate picture.
/^#include "hevcdec.h"$/ {
    print
    print "#include \"paired.h\""
    includes++
    next
}
/^    s->hevcdsp.put_hevc_qpel\[/ {
    print "    if (plain_pair(&s->sh, current_mv, -1, weight_flag, mx0, my0, mx1, my1) &&"
    print "        average_pair(dst, dststride, src0, src0stride, src1, src1stride, block_w, block_h, sps->bit_depth)) return;"
    luma++
}
/^    s->hevcdsp.put_hevc_epel\[/ {
    print "    if (plain_pair(&s->sh, current_mv, cidx, weight_flag, mx0, my0, mx1, my1) &&"
    print "        average_pair(dst0, s->cur_frame->f->linesize[cidx + 1], src1, src1stride, src2, src2stride,"
    print "                     block_w, block_h, sps->bit_depth)) return;"
    chroma++
}
# Wait for all references and store the motion field before predicting.
/^    if \(current_mv.pred_flag == PF_L0\) \{$/ {
    print "    if (nPbW == nPbH && (nPbW == 32 || nPbW == 64) &&"
    print "        whole_prediction(s, pps, sps, &current_mv, ref0, ref1, x0, y0, nPbW, dst0, dst1, dst2)) return;"
    blocks++
}
{ print }
END { if (blocks != 1 || includes != 1 || luma != 1 || chroma != 1) exit 1 }
