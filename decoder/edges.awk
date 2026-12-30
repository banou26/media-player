# SPDX-License-Identifier: LGPL-2.1-or-later
BEGIN {
    print "/* Modified by Cadence on 2026-12-30 to skip AVC filtering when both edge strengths are zero. */"
    print "#line 1"
}
# Keep the border backup even when all filter strengths are zero.
/^#include "h264dec.h"$/ {
    print
    print "#include \"avc-edges.h\""
    headers++
    next
}
/^                if \(fill_filter_caches\(h, sl, mb_type\)\)/ {
    print "                if (skip_avc_filter(h, sl, mb_type, end_x)) continue;"
    calls++
}
{ print }
END { if (headers != 1 || calls != 1) exit 1 }
