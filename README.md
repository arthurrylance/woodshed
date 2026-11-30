# woodshed

A minimalist practice tool for guitarists. Drop in a song and get:

- **Stems**: vocals, guitar, bass, drums, keys and other, split with Demucs (`htdemucs_6s`), with a mixer (volume, mute, solo, download)
- **Key**, with alternatives and a manual override
- **Tempo** (BPM)
- **Tuning**: concert-pitch offset (A = 4xx Hz) and a suggested guitar tuning based on the lowest bass note (standard, half step down, drop D…)
- **Solo map**: the five minor pentatonic boxes on a fretboard, telling you where to start, with the tonic highlighted and an optional blue note
- **Chords**: a chord timeline synced to playback, the chords heard in the song, diatonic chords with diagrams, and progressions to jam on
- **Practice controls**: A/B loop, 50–125% speed without changing pitch, keyboard shortcuts (space, ← →)
- **Tuner**: uses your microphone, supports alternate tunings, and can match the song's pitch

Key, tempo, chords and tuning are all worked out in the browser (in a Web Worker); the audio isn't uploaded for analysis. The file is only uploaded when you ask for stems.

## How stem separation works

1. The browser uploads the file to **Vercel Blob** (client upload, up to 100 MB).
2. `POST /api/separate` starts a [Demucs](https://replicate.com/ryan5453/demucs) prediction on **Replicate** with the 6-stem model.
3. The UI polls `GET /api/separate/:id`. When the prediction finishes, the stems are copied into Blob, because Replicate's output links expire after about an hour.
4. Finished songs are kept in the browser's *Recent* list, so you can come back to the stems later.

## Setup

Environment variables:

| Variable | Purpose |
| --- | --- |
| `REPLICATE_API_TOKEN` | From https://replicate.com/account/api-tokens. Each separation costs a few cents. |
| `BLOB_READ_WRITE_TOKEN` | Added automatically when you connect a Vercel Blob store to the project. |

Without these variables, everything except stem separation still works.

```bash
npm install
npm run dev        # http://localhost:3000
npm run test:dsp   # checks the analyzer on synthesized songs
```

## Code map

- `lib/dsp.ts`: FFT, tuning estimation, chroma, key (Krumhansl–Kessler profiles plus a relative major/minor tie-break), HMM/Viterbi chord tracking, tempo, and the lowest bass note
- `lib/music.ts`: theory helpers: pentatonic boxes, diatonic chords, chord shapes, tunings
- `components/`: Player (synced multi-stem mixer), Fretboard, ChordDiagram, Tuner
- `app/api/`: Blob upload token, and starting and polling Replicate
