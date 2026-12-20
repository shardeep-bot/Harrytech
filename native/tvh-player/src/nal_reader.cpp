// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
#include "nal_reader.h"

namespace woc {

std::atomic<unsigned long long> g_paff_pairs(0), g_lone_fields(0), g_frames(0);
std::atomic<int> g_mbaff(0), g_frame_mbs_only(1), g_deint(0);

namespace {

/* Exp-Golomb reader over a NAL unit's payload that skips emulation
 * prevention bytes (a 03 after two zero bytes, H.264 7.4.1). */
struct Bits {
    const uint8_t *p, *end;
    int zeros = 0;      /* zero bytes just read */
    unsigned byte = 0;
    int left = 0;       /* unread bits of `byte` */

    Bits(const uint8_t *data, size_t len) : p(data), end(data + len) {}

    int bit()
    {
        if (left == 0) {
            if (p < end && zeros >= 2 && *p == 3) {
                p++;
                zeros = 0;
            }
            if (p >= end)
                return -1;
            byte = *p++;
            zeros = byte == 0 ? zeros + 1 : 0;
            left = 8;
        }
        return (byte >> --left) & 1;
    }

    bool u(int n, uint32_t *v)
    {
        uint32_t x = 0;
        for (int i = 0; i < n; i++) {
            int b = bit();
            if (b < 0)
                return false;
            x = x << 1 | (uint32_t)b;
        }
        *v = x;
        return true;
    }

    bool se(int32_t *v)
    {
        uint32_t k;
        if (!ue(&k))
            return false;
        *v = (k & 1) ? (int32_t)((k + 1) / 2) : -(int32_t)(k / 2);
        return true;
    }

    bool ue(uint32_t *v)
    {
        int n = 0, b;
        while ((b = bit()) == 0)
            if (++n > 31)
                return false;
        if (b < 0)
            return false;
        uint64_t x = 0;
        for (int i = 0; i < n; i++) {
            if ((b = bit()) < 0)
                return false;
            x = x << 1 | (unsigned)b;
        }
        *v = (uint32_t)((1ull << n) - 1 + x);
        return true;
    }
};

/* Whether a NAL unit begins a new access unit once the current one holds a
 * slice. Its first two bytes decide it: for a slice, first_mb_in_slice is 0
 * when the bit after the header is 1 (ue(v) 0 is the single bit 1); that
 * byte is never an emulation prevention byte, which follows two zero bytes. */
bool first_of_au(const uint8_t *nal, size_t len)
{
    unsigned type = nal[0] & 0x1f;
    if (type == 6 || type == 7 || type == 8 || type == 9 || (type >= 14 && type <= 18))
        return true;
    if (type == 1 || type == 2 || type == 5)
        return len > 1 && (nal[1] & 0x80);
    return false;
}

}  // namespace

void NalReader::push(const uint8_t *data, size_t len, bool end_of_au, const Sink &sink)
{
    buf_.insert(buf_.end(), data, data + len);
    size_t nal_start = 0;   /* buf_ starts at the NAL unit in progress */
    size_t i = scan_;
    while (i + 3 <= buf_.size()) {
        uint8_t c = buf_[i + 2];
        if (c == 1 && buf_[i] == 0 && buf_[i + 1] == 0) {
            if (in_nal_)
                end_nal(buf_.data() + nal_start, i - nal_start, sink);
            in_nal_ = true;
            nal_start = i + 3;
            i += 3;
        } else if (c != 0) {
            /* A start code at i, i+1 or i+2 needs buf_[i+2] to be 1, 0, 0. */
            i += 3;
        } else {
            i += 1;
        }
    }

    if (end_of_au) {
        if (in_nal_)
            end_nal(buf_.data() + nal_start, buf_.size() - nal_start, sink);
        buf_.clear();
        scan_ = 0;
        in_nal_ = false;
        if (au_vcl_)
            emit(sink);
        return;
    }

    /* The previous access unit is complete as soon as the NAL unit in
     * progress is known to start the next one. */
    if (in_nal_ && au_vcl_ && buf_.size() - nal_start >= 2 && first_of_au(buf_.data() + nal_start, 2)) {
        const unsigned t0 = buf_[nal_start] & 0x1f;
        if (frame_mbs_only_ || !(t0 == 1 || t0 == 2 || t0 == 5)) {
            emit(sink);
        } else if (buf_.size() - nal_start >= 24) {
            /* an interlaced stream: the slice header (read from what has arrived) says whether this is a whole frame (the previous
             * access unit is complete now, as ever) or a field (decided when it is whole: a second field joins the access unit) */
            uint32_t f0, fn;
            int fld;
            if (slice_info(buf_.data() + nal_start, buf_.size() - nal_start, &f0, &fld, &fn) && fld == 0)
                emit(sink);
        }
    }

    /* Keep the NAL unit in progress; before the first start code only the
     * last two bytes, which may begin one. */
    size_t keep = in_nal_ ? nal_start : (buf_.size() > 2 ? buf_.size() - 2 : 0);
    buf_.erase(buf_.begin(), buf_.begin() + keep);
    scan_ = i - keep;
}

void NalReader::flush(const Sink &sink)
{
    if (in_nal_)
        end_nal(buf_.data(), buf_.size(), sink);
    if (au_vcl_)
        emit(sink);
    reset();
}

void NalReader::reset()
{
    buf_.clear();
    scan_ = 0;
    in_nal_ = false;
    au_.clear();
    au_vcl_ = au_sps_ = au_idr_ = au_b_ = false;
}

void NalReader::end_nal(const uint8_t *nal, size_t len, const Sink &sink)
{
    while (len > 0 && nal[len - 1] == 0)
        len--;
    if (len == 0)
        return;

    unsigned type = nal[0] & 0x1f;
    if (type == 7)
        parse_sps(nal, len);
    bool second_field = false;
    int sl_field = 0;
    uint32_t sl_first = 1, sl_fn = 0;
    const bool is_slice = type == 1 || type == 2 || type == 5;
    if (is_slice && !frame_mbs_only_ && slice_info(nal, len, &sl_first, &sl_field, &sl_fn) && sl_first == 0 && sl_field != 0 && au_vcl_ &&
        (au_field_ == 1 || au_field_ == 2) && sl_field != au_field_ && sl_fn == au_frame_num_)
        second_field = true;   /* the other field of the access unit's frame: it stays in it */
    if (first_of_au(nal, len) && au_vcl_ && !second_field)
        emit(sink);
    if (is_slice && !frame_mbs_only_ && sl_first == 0) {
        if (second_field) {
            au_field_ = 3;
            g_paff_pairs++;
        } else if (!au_vcl_) {
            au_field_ = sl_field;
            au_frame_num_ = sl_fn;
        }
    }
    bool b = false;
    if (type == 1 || type == 2 || type == 5) {
        /* The slice header starts with first_mb_in_slice and slice_type. */
        Bits bits(nal + 1, len - 1);
        uint32_t first_mb, slice_type;
        b = bits.ue(&first_mb) && bits.ue(&slice_type) && slice_type % 5 == 1;
    }

    static const uint8_t start_code[4] = {0, 0, 0, 1};
    au_.insert(au_.end(), start_code, start_code + 4);
    au_.insert(au_.end(), nal, nal + len);
    au_vcl_ = au_vcl_ || (type >= 1 && type <= 5);
    au_sps_ = au_sps_ || type == 7;
    au_idr_ = au_idr_ || type == 5;
    au_b_ = au_b_ || b;
}

/* The SPS fields that say how a slice header reads: log2_max_frame_num, frame_mbs_only, mb_adaptive_frame_field, separate colour planes. */
void NalReader::parse_sps(const uint8_t *nal, size_t len)
{
    Bits b(nal + 1, len - 1);
    uint32_t profile, tmp, chroma = 1;
    if (!b.u(8, &profile) || !b.u(8, &tmp) || !b.u(8, &tmp) || !b.ue(&tmp))
        return;
    bool sep = false;
    switch (profile) {
    case 100: case 110: case 122: case 244: case 44: case 83: case 86: case 118: case 128: case 138: case 139: case 134: case 135: {
        if (!b.ue(&chroma))
            return;
        if (chroma == 3) {
            uint32_t f;
            if (!b.u(1, &f))
                return;
            sep = f != 0;
        }
        uint32_t flag;
        if (!b.ue(&tmp) || !b.ue(&tmp) || !b.u(1, &flag) || !b.u(1, &flag))
            return;
        if (flag) {   /* scaling lists: read past them */
            const int n = chroma != 3 ? 8 : 12;
            for (int i = 0; i < n; i++) {
                uint32_t present;
                if (!b.u(1, &present))
                    return;
                if (!present)
                    continue;
                int32_t last = 8, next = 8;
                const int size = i < 6 ? 16 : 64;
                for (int j = 0; j < size; j++) {
                    if (next != 0) {
                        int32_t delta;
                        if (!b.se(&delta))
                            return;
                        next = (last + delta + 256) % 256;
                    }
                    last = next == 0 ? last : next;
                }
            }
        }
        break;
    }
    default:
        break;
    }
    uint32_t log2fn, poc_type;
    if (!b.ue(&log2fn) || !b.ue(&poc_type))
        return;
    if (poc_type == 0) {
        if (!b.ue(&tmp))
            return;
    } else if (poc_type == 1) {
        uint32_t f, n;
        int32_t sv;
        if (!b.u(1, &f) || !b.se(&sv) || !b.se(&sv) || !b.ue(&n) || n > 255)
            return;
        for (uint32_t i = 0; i < n; i++)
            if (!b.se(&sv))
                return;
    }
    uint32_t fmo, mbaff = 0, gaps;
    if (!b.ue(&tmp) || !b.u(1, &gaps) || !b.ue(&tmp) || !b.ue(&tmp) || !b.u(1, &fmo))
        return;
    if (!fmo && !b.u(1, &mbaff))
        return;
    log2_max_fn_ = log2fn + 4;
    frame_mbs_only_ = fmo != 0;
    sep_colour_ = sep;
    g_frame_mbs_only = frame_mbs_only_ ? 1 : 0;
    g_mbaff = mbaff ? 1 : 0;
}

bool NalReader::slice_info(const uint8_t *nal, size_t len, uint32_t *first_mb, int *field, uint32_t *frame_num)
{
    Bits b(nal + 1, len - 1);
    uint32_t tmp, fp = 0, bf = 0;
    if (!b.ue(first_mb) || !b.ue(&tmp) || !b.ue(&tmp))
        return false;
    if (sep_colour_ && !b.u(2, &tmp))
        return false;
    if (!b.u((int) log2_max_fn_, frame_num))
        return false;
    if (!frame_mbs_only_) {
        if (!b.u(1, &fp))
            return false;
        if (fp && !b.u(1, &bf))
            return false;
    }
    *field = fp ? (bf ? 2 : 1) : 0;
    return true;
}

void NalReader::emit(const Sink &sink)
{
    if (au_field_ == 1 || au_field_ == 2) g_lone_fields++; else if (au_field_ == 0) g_frames++;
    AccessUnit au = {au_.data(), au_.size(), au_sps_, au_idr_, au_b_};
    sink(au);
    au_field_ = 0;
    au_.clear();
    au_vcl_ = au_sps_ = au_idr_ = au_b_ = false;
}

}  // namespace woc
