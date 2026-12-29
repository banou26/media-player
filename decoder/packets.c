#include <stdint.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavutil/log.h>
#include <libavutil/mem.h>

#define EXPORT(name) __attribute__((export_name(name)))

/* A worker instance owns one decoder, one compressed packet and one output. There is no demuxer,
 * file access, playback clock or audio in this module. Timestamps are presentation indices. */
static AVCodecContext *video;
static AVPacket *packet;
static AVFrame *frame;
static int separate_picture;
/* Keep a borrowed picture alive until the next receive. Only allocate
 * a packed copy when the consumer cannot read the decoder's layout. */
static AVFrame *shown;
static AVBufferPool *planes;
static uint8_t *image, *output;
static int width, height, bytes_per_sample, picture_bytes;

EXPORT("description")
uint8_t *description(int n, int hevc, int depth) {
    if (video || n < (hevc ? 23 : 7) || n > 65536) return NULL;
    if (depth != 8 && !(hevc && depth == 10)) return NULL;
    bytes_per_sample = depth == 10 ? 2 : 1;
    av_log_set_level(AV_LOG_QUIET);
    const AVCodec *codec = avcodec_find_decoder(hevc ? AV_CODEC_ID_HEVC : AV_CODEC_ID_H264);
    if (!codec) return NULL;
    video = avcodec_alloc_context3(codec);
    if (!video) return NULL;
    video->thread_count = 1;
    video->err_recognition = AV_EF_EXPLODE;
    /* A seek can require HEVC preroll with missing references. Let it reach
     * receive_frame, which checks the flags before handing out any picture. */
    if (hevc) video->flags |= AV_CODEC_FLAG_OUTPUT_CORRUPT;
    video->extradata_size = n;
    video->extradata = av_mallocz(n + AV_INPUT_BUFFER_PADDING_SIZE);
    return video->extradata;
}

/* The declared picture and the decoder's cropped frame must agree. FFmpeg
 * also checks the padded coding blocks and aligned frame allocations. */
EXPORT("dimensions")
int dimensions(int w, int h) {
    if (!video || width || w < 1 || h < 1 || w > 65535 || h > 65535) return -1;
    int64_t samples = (int64_t)w * h + 2LL * ((w + 1) / 2) * ((h + 1) / 2);
    int64_t bytes = samples * bytes_per_sample;
    if (bytes > 128 * 1024 * 1024) return -1;
    picture_bytes = bytes;
    width = w;
    height = h;
    video->max_pixels = (int64_t)((w + 127) & ~63) * ((h + 127) & ~63);
    return 0;
}

static int row(int plane) { return bytes_per_sample * (plane ? (width + 1) / 2 : width); }
static int rows(int plane) { return plane ? (height + 1) / 2 : height; }
static int pixels(void) { return bytes_per_sample == 2 ? AV_PIX_FMT_YUV420P10LE : AV_PIX_FMT_YUV420P; }

/* A picture that the decoder codes at the shown size gets planes laid out as in `image`. Some filters read a line past the
 * last plane. */
static int get_planes(AVCodecContext *context, AVFrame *f, int flags) {
    if (f->width != width || f->height != height || f->format != pixels()) return avcodec_default_get_buffer2(context, f, flags);
    if (!planes) planes = av_buffer_pool_init(picture_bytes + row(0) + AV_INPUT_BUFFER_PADDING_SIZE, NULL);
    f->buf[0] = planes ? av_buffer_pool_get(planes) : NULL;
    if (!f->buf[0]) return AVERROR(ENOMEM);
    uint8_t *at = f->buf[0]->data;
    for (int n = 0; n < 3; n++) {
        f->data[n] = at;
        f->linesize[n] = row(n);
        at += row(n) * rows(n);
    }
    f->extended_data = f->data;
    return 0;
}

EXPORT("start")
int start(void) {
    if (!video || !video->extradata || frame || packet) return -1;
    if (!width && dimensions(1920, 1080)) return -1;  /* Older hosts. */
    frame = av_frame_alloc();
    shown = av_frame_alloc();
    packet = av_packet_alloc();
    if (!frame || !shown || !packet) return -1;
    video->get_buffer2 = get_planes;
    return avcodec_open2(video, NULL, NULL);
}

EXPORT("input")
uint8_t *input(int n) {
    if (!packet || n < 1 || n > 16 * 1024 * 1024) return NULL;
    av_packet_unref(packet);
    return av_new_packet(packet, n) < 0 ? NULL : packet->data;
}

EXPORT("send")
int send_frame(int pts, int key) {
    if (pts < 0) return avcodec_send_packet(video, NULL);
    packet->pts = pts;
    if (key) packet->flags |= AV_PKT_FLAG_KEY;
    return avcodec_send_packet(video, packet);
}

/* A nonnegative result names the picture, -1 asks for more input, lower results reject the decode.
 * Only pictures at or after first are requested. A worker can read tight
 * planes separately. An omitted argument is zero in older JS callers. */
EXPORT("receive")
int receive_frame(int first, int separate) {
    separate_picture = 0;
    int r = avcodec_receive_frame(video, frame);
    if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) return -1;
    if (r < 0 || frame->decode_error_flags) return -2;
    if (frame->width != width || frame->height != height) return -6;
    if (frame->format != pixels() ||
        (frame->colorspace != AVCOL_SPC_BT709 && frame->colorspace != AVCOL_SPC_UNSPECIFIED &&
         frame->colorspace != AVCOL_SPC_BT470BG && frame->colorspace != AVCOL_SPC_SMPTE170M) ||
        (frame->color_primaries != AVCOL_PRI_BT709 && frame->color_primaries != AVCOL_PRI_UNSPECIFIED &&
         frame->color_primaries != AVCOL_PRI_BT470BG && frame->color_primaries != AVCOL_PRI_SMPTE170M) ||
        (frame->color_trc != AVCOL_TRC_BT709 && frame->color_trc != AVCOL_TRC_UNSPECIFIED &&
         frame->color_trc != AVCOL_TRC_GAMMA28 && frame->color_trc != AVCOL_TRC_SMPTE170M) ||
        (frame->color_range != AVCOL_RANGE_MPEG && frame->color_range != AVCOL_RANGE_UNSPECIFIED)) return -3;
    if (frame->pts < 0 || frame->pts > INT32_MAX) return -4;
    const int pts = (int)frame->pts;
    if ((frame->flags & AV_FRAME_FLAG_CORRUPT) && (video->codec_id != AV_CODEC_ID_HEVC || pts >= first)) return -2;
    if (pts < first) {
        av_frame_unref(shown);
        av_frame_unref(frame);
        output = NULL;
        return pts;
    }
    int gaps = 0, padded = 0;
    for (int n = 0; n < 3; n++) {
        if (!frame->data[n] || frame->linesize[n] < row(n)) return -5;
        padded |= frame->linesize[n] != row(n);
        gaps |= n && frame->data[n] != frame->data[n - 1] + row(n - 1) * rows(n - 1);
    }
    av_frame_unref(shown);
    if (!padded && !gaps) {
        av_frame_move_ref(shown, frame);
        output = shown->data[0];
        return pts;
    }
    if (!padded && separate) {
        /* avcodec_receive_frame releases this frame on the next call. */
        separate_picture = 1;
        output = NULL;
        return pts;
    }
    if (!image && !(image = av_malloc(picture_bytes))) return -7;
    uint8_t *to = output = image;
    for (int n = 0; n < 3; n++) for (int y = 0; y < rows(n); y++, to += row(n))
        memcpy(to, frame->data[n] + y * frame->linesize[n], row(n));
    return pts;
}

EXPORT("picture")
uint8_t *picture(void) {
    return output;
}

/* A null picture after a requested, successful separate receive
 * identifies three tight planes with space between them. */
EXPORT("plane")
uint8_t *plane(unsigned n) {
    return separate_picture && n < 3 ? frame->data[n] : NULL;
}

EXPORT("reset")
void reset(void) {
    separate_picture = 0;
    avcodec_flush_buffers(video);
    av_frame_unref(frame);
    av_packet_unref(packet);
    /* FFmpeg flushes HEVC references but leaves pictures already queued
     * for output. Discard them before reusing any frame numbers. */
    if (video->codec_id == AV_CODEC_ID_HEVC) {
        while (avcodec_receive_frame(video, frame) == 0)
            av_frame_unref(frame);
    }
}
