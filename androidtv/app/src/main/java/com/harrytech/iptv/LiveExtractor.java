package com.harrytech.iptv;

import android.util.SparseArray;

import androidx.annotation.Nullable;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.TimestampAdjuster;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.extractor.Extractor;
import androidx.media3.extractor.ExtractorsFactory;
import androidx.media3.extractor.text.SubtitleParser;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.extractor.ts.PesReader;
import androidx.media3.extractor.ts.TsExtractor;
import androidx.media3.extractor.ts.TsPayloadReader;

/** Media3's reader of live channels (MPEG-TS), with our own for AAC sound: see AacReader */
@UnstableApi
final class LiveExtractor {
    private static final int AAC_ADTS = 0x0f;

    private LiveExtractor() { }

    static final ExtractorsFactory FACTORY = () -> new Extractor[] { new TsExtractor(TsExtractor.MODE_SINGLE_PMT, TsExtractor.FLAG_EMIT_RAW_SUBTITLE_DATA,
            SubtitleParser.Factory.UNSUPPORTED, new TimestampAdjuster(0), new Readers(), TsExtractor.DEFAULT_TIMESTAMP_SEARCH_BYTES) };

    private static final class Readers implements TsPayloadReader.Factory {
        private final DefaultTsPayloadReaderFactory usual = new DefaultTsPayloadReaderFactory(0);

        @Override
        public SparseArray<TsPayloadReader> createInitialPayloadReaders() { return usual.createInitialPayloadReaders(); }

        @Nullable
        @Override
        public TsPayloadReader createPayloadReader(int type, TsPayloadReader.EsInfo info) {
            return type == AAC_ADTS ? new PesReader(new AacReader(info.language, info.getRoleFlags(), MimeTypes.VIDEO_MP2T)) : usual.createPayloadReader(type, info);
        }
    }
}
