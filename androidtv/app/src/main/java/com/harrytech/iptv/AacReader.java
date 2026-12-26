package com.harrytech.iptv;

import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.ParserException;
import androidx.media3.common.util.ParsableByteArray;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.extractor.AacUtil;
import androidx.media3.extractor.ExtractorOutput;
import androidx.media3.extractor.TrackOutput;
import androidx.media3.extractor.ts.ElementaryStreamReader;
import androidx.media3.extractor.ts.TsPayloadReader.TrackIdGenerator;

import java.util.Arrays;
import java.util.Collections;

/**
 * AAC sound of a live channel (ADTS). Media3's own reader takes the sound's format from the first frame and keeps to it; some
 * providers switch it while the channel runs (24 kHz HE-AAC to 48 kHz AAC and back), after which that reader plays noise
 * or nothing. This one looks at every frame and tells the player when the format changes.
 */
@UnstableApi
final class AacReader implements ElementaryStreamReader {
    private final @Nullable String language;
    private final int role;
    private final String container;
    private TrackOutput output;
    private String id;
    private byte[] data = new byte[0];                    // what is left of the packets so far: at most the start of one frame
    private int size;
    private long time = C.TIME_UNSET, next = C.TIME_UNSET; // the packet's time stamp until its first frame is out; the running time
    private int freshAt;                                  // where this packet's own bytes begin in data
    private int config = -1;                              // the format told to the player: rate and channels of the last frame
    private long lasts;

    AacReader(@Nullable String language, int role, String container) {
        this.language = language;
        this.role = role;
        this.container = container;
    }

    @Override
    public void seek() { size = 0; freshAt = 0; time = next = C.TIME_UNSET; }

    @Override
    public void createTracks(ExtractorOutput out, TrackIdGenerator ids) {
        ids.generateNewId();
        id = ids.getFormatId();
        output = out.track(ids.getTrackId(), C.TRACK_TYPE_AUDIO);
    }

    @Override
    public void packetStarted(long pesTimeUs, int flags) {
        frames();                                         // of a packet whose length was not given, so its end was not told
        time = pesTimeUs;
        freshAt = size;
    }

    @Override
    public void consume(ParsableByteArray in) {
        int n = in.bytesLeft();
        if (data.length < size + n) data = Arrays.copyOf(data, Math.max(size + n, data.length * 2));
        in.readBytes(data, size, n);
        size += n;
    }

    @Override
    public void packetFinished(boolean isEndOfInput) { frames(); }

    private static int u(byte b) { return b & 0xff; }

    /** the length of the frame at k, 0 when there is none, -1 when its header is not complete yet */
    private int frameAt(int k) {
        if (k + 7 > size) return -1;
        if (u(data[k]) != 0xff || (data[k + 1] & 0xf6) != 0xf0) return 0;
        int rate = (data[k + 2] >> 2) & 15, len = ((data[k + 3] & 3) << 11) | (u(data[k + 4]) << 3) | (u(data[k + 5]) >> 5);
        return rate < 13 && len > ((data[k + 1] & 1) == 0 ? 9 : 7) ? len : 0;
    }

    private void frames() {
        int k = 0;
        while (k < size) {
            int len = frameAt(k);
            if (len == 0) { k++; continue; }
            if (len < 0 || k + len > size) break;         // the rest comes with the next packet
            int after = frameAt(k + len);
            if (after == 0 && config < 0) { k++; continue; }      // not sure of the first one: a frame must follow it
            sample(k, len);
            k += len;
        }
        if (k > 0) {
            System.arraycopy(data, k, data, 0, size - k);
            size -= k;
            freshAt = Math.max(0, freshAt - k);
        }
        if (size > 8192) size = 0;                        // no frame is that long
    }

    private void sample(int k, int len) {
        int rate = (data[k + 2] >> 2) & 15, channels = ((data[k + 2] & 1) << 2) | (u(data[k + 3]) >> 6);
        if (channels == 0) channels = 2;                  // told inside the frame: nearly always stereo
        if (config != (rate << 4 | channels)) {
            config = rate << 4 | channels;
            byte[] asc = AacUtil.buildAudioSpecificConfig(2, rate, channels);      // as Media3 does: AAC-LC also stands for HE-AAC here
            AacUtil.Config c;
            try { c = AacUtil.parseAudioSpecificConfig(asc); } catch (ParserException e) { config = -1; return; }      // not a format it knows: skip the frame
            output.format(new Format.Builder().setId(id).setContainerMimeType(container).setSampleMimeType(MimeTypes.AUDIO_AAC)
                    .setCodecs(c.codecs).setChannelCount(c.channelCount).setSampleRate(c.sampleRateHz)
                    .setInitializationData(Collections.singletonList(asc)).setLanguage(language).setRoleFlags(role).build());
            lasts = C.MICROS_PER_SECOND * 1024 / c.sampleRateHz;
        }
        if (time != C.TIME_UNSET && k >= freshAt) { next = time; time = C.TIME_UNSET; }      // the first frame that begins in the packet has its time
        int head = (data[k + 1] & 1) == 0 ? 9 : 7;
        output.sampleData(new ParsableByteArray(Arrays.copyOfRange(data, k + head, k + len)), len - head);
        if (next == C.TIME_UNSET) next = 0;
        output.sampleMetadata(next, C.BUFFER_FLAG_KEY_FRAME, len - head, 0, null);
        next += lasts;
    }
}
